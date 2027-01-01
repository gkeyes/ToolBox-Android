package io.toolbox.host.browser

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.net.Uri
import android.net.http.SslError
import android.view.MotionEvent
import android.view.View
import android.webkit.ConsoleMessage
import android.webkit.CookieManager
import android.webkit.GeolocationPermissions
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.SafeBrowsingResponse
import android.webkit.SslErrorHandler
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.webkit.WebViewRenderProcess
import android.webkit.WebViewRenderProcessClient
import androidx.activity.ComponentActivity
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import androidx.webkit.UserAgentMetadata
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewFeature

/** Activity-side operations the WebView clients call back into. Every page callback first checks that it
 * belongs to the current page ([BrowserUiState.webView]); stale pages are ignored. */
internal interface BrowserPageHost {
    /** True once the Activity is finishing or destroyed. */
    val closing: Boolean
    fun prepareNavigation(page: WebView, url: String? = null)
    fun updateNavigation(page: WebView)
    fun applyMediaLayoutCompatibility(page: WebView)
    fun flushCookies()
    fun collectMediaDiagnostics(page: WebView, epoch: Int)
    fun hideFullScreen()
    fun destroyFailedPage(page: WebView)
    fun createPage()
    /** Runs [action] after the current frame, on the Activity window's decor view. */
    fun postToWindow(action: () -> Unit)
    fun setFullscreenSystemBars(hidden: Boolean)
    fun onPageTouch(page: WebView, event: MotionEvent)
    fun browserChromeTopThresholdPx(): Int
    /** One-shot fallback for a site that rejected the spoofed Chrome Mobile identity. */
    fun retryWithAndroidWebView(page: WebView, failedUrl: String): Boolean
}

internal fun validBrowserUrl(url: String): String? = BrowserWebUrl.valid(url)

/** Creates the ordinary-web WebView: settings, user agent, cookies, and the page/chrome/renderer clients. */
internal class BrowserWebViewFactory(
    private val activity: ComponentActivity,
    private val state: BrowserUiState,
    private val filters: BrowserFilterController,
    private val ssl: BrowserSslController,
    private val capabilities: BrowserCapabilityController,
    private val navigation: BrowserNavigationController,
    private val host: BrowserPageHost,
) {
    /** Bumped on every page start, so a mixed-content report from the previous document is dropped. */
    @Volatile private var documentGeneration = 0
    private var layoutRetry: Job? = null
    /** Last main-frame URL already retried once with Android WebView identity; prevents a retry loop. */
    private var userAgentFallbackAttemptUrl: String? = null

    /** A manual identity change or a fresh page may use the one-shot fallback again. */
    fun resetUserAgentFallback() {
        userAgentFallbackAttemptUrl = null
    }

    /** A navigation often reuses the WebView. View identity alone cannot reject its old callbacks. */
    fun invalidateDocument() {
        documentGeneration++
        layoutRetry?.cancel()
        layoutRetry = null
    }

    /** May throw [android.util.AndroidRuntimeException] when System WebView is missing or disabled. */
    fun create(): WebView = WebView(activity)

    private fun markMixedContent(view: WebView, generation: Int) {
        if (view === state.webView && generation == documentGeneration &&
            state.address.startsWith("https:", ignoreCase = true)
        ) {
            state.mixedContent = true
        }
    }

    /** The current document's main frame failed: its page stays on the pre-paint colour, never white. */
    private var mainFrameFailed = false

    /** The live page still shows the pre-paint colour (nothing drawn yet, or its load failed). */
    private var prePaintBase = false

    private fun prePaintColor() = activity.getColor(io.toolbox.host.R.color.toolbox_window_background)

    private fun showPrePaintBase(view: WebView) {
        view.setBackgroundColor(prePaintColor())
        prePaintBase = true
    }

    /**
     * White is the base colour pages without their own background expect, once a real page has drawn.
     * The error overlay also leaves only now: a retry keeps it up over WebView's own error page, whose
     * text may not suit the dark pre-paint base, until the new document has drawn.
     */
    private fun restorePageBase(view: WebView) {
        if (view !== state.webView || mainFrameFailed || host.closing) return
        view.setBackgroundColor(android.graphics.Color.WHITE)
        prePaintBase = false
        state.error = null
    }

    /** Night mode changed without recreating the page: a pre-paint base follows the new window colour. */
    fun onNightModeChanged(page: WebView) {
        if (page === state.webView && prePaintBase) page.setBackgroundColor(prePaintColor())
    }

    /** One shared transparent poster; WebView asks for it on every video element. */
    private val transparentVideoPoster: Bitmap by lazy { Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888) }

    @SuppressLint("SetJavaScriptEnabled")
    fun configure(page: WebView) {
        // Until the first document paints, WebView fills itself with its background colour (white by
        // default), which flashes in dark mode. Use the window colour until then; once the page has
        // drawn (or finished loading) white returns, the base colour pages without a background expect.
        mainFrameFailed = false
        showPrePaintBase(page)
        page.settings.apply {
            BrowserCompatibilityPolicy.apply(this)
            applyUserAgent(this)
        }
        BrowserCompatibilityPolicy.applyCompat(page.settings)
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(page, true)
        page.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                filters.intercept(view, request)?.let { return it }
                // Network thread. A plain-HTTP subresource that is actually requested marks an HTTPS page insecure.
                if (!request.isForMainFrame && request.url.scheme == "http") {
                    val generation = documentGeneration
                    view.post { markMixedContent(view, generation) }
                }
                return null
            }

            // Also sees the destination of a subresource redirect, which shouldInterceptRequest never does.
            override fun onLoadResource(view: WebView, url: String) {
                if (url.startsWith("http:", ignoreCase = true)) {
                    markMixedContent(view, documentGeneration)
                }
            }

            override fun onPageCommitVisible(view: WebView, url: String) {
                if (view !== state.webView || host.closing) return
                // The commit can draw before render-blocking CSS arrives, so white returns only once a
                // frame with the page's own content has been drawn.
                if (WebViewFeature.isFeatureSupported(WebViewFeature.VISUAL_STATE_CALLBACK)) {
                    val generation = documentGeneration
                    androidx.webkit.WebViewCompat.postVisualStateCallback(view, generation.toLong()) {
                        if (generation == documentGeneration) restorePageBase(view)
                    }
                }
                if (view === state.webView) filters.applyToPage()
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (view !== state.webView || host.closing) return true
                val handled = navigation.handle(view, request)
                val destination = request.url.toString()
                val current = view.url.orEmpty()
                val fragmentOnly = destination != current &&
                    destination.substringBefore('#') == current.substringBefore('#')
                if (!handled && request.isForMainFrame && !fragmentOnly) {
                    host.prepareNavigation(view, destination)
                }
                return handled
            }

            override fun onSafeBrowsingHit(
                view: WebView, request: WebResourceRequest, threatType: Int, callback: SafeBrowsingResponse,
            ) = navigation.safeBrowsing(view, request, callback)

            override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
                if (view !== state.webView || host.closing) return
                invalidateDocument()
                state.diagnostics.documentStarted()
                if (state.fullScreenView != null) host.hideFullScreen()
                mainFrameFailed = false
                capabilities.cancelPage(view)
                navigation.cancelPage(view)
                validBrowserUrl(url)?.let { state.address = it }
                state.finding = false
                filters.navigated(url)
                state.title = ""
                state.mixedContent = false
                // The error overlay is not cleared here: it stays until the new document draws (restorePageBase).
                state.loadProgress = 0
                state.interaction = state.interaction.pageStarted()
                state.chrome.show()
                host.updateNavigation(view)
            }

            override fun onPageFinished(view: WebView, url: String) {
                if (view !== state.webView || host.closing) return
                restorePageBase(view)
                state.interaction = state.interaction.pageFinished()
                state.loadProgress = 100
                host.updateNavigation(view)
                filters.applyToPage()
                host.applyMediaLayoutCompatibility(view)
                val generation = documentGeneration
                layoutRetry?.cancel()
                layoutRetry = activity.lifecycleScope.launch {
                    delay(MEDIA_LAYOUT_COMPAT_RETRY_MS)
                    if (!host.closing && view === state.webView && generation == documentGeneration) {
                        host.applyMediaLayoutCompatibility(view)
                    }
                }
                host.flushCookies()
                state.diagnostics.pageFinished(activity.lifecycleScope) { epoch ->
                    if (!host.closing && view === state.webView && generation == documentGeneration) {
                        host.collectMediaDiagnostics(view, epoch)
                    }
                }
            }

            override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
                if (view !== state.webView) return
                validBrowserUrl(url)?.let {
                    if (it != state.address) state.finding = false
                    state.address = it
                }
                filters.historyChanged(url)
                host.updateNavigation(view)
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, failure: WebResourceError) {
                if (view !== state.webView || host.closing) return
                val failedUrl = request.url.toString()
                if (!request.isForMainFrame) {
                    if (state.diagnostics.capturing) {
                        BrowserMediaDiagnostics.networkEvent(
                            label = "加载失败",
                            url = failedUrl,
                            detail = "code=${failure.errorCode} ${failure.description}",
                        )?.let(state.diagnostics::record)
                    }
                    return
                }
                // A newer navigation (redirect, script, external scheme) superseded this provisional
                // main-frame load; Chromium reports ERR_ABORTED and it must not show the error overlay.
                if (state.interaction.stoppedByUser || BrowserLoadError.isAborted(failure.description)) return
                if (state.userAgentMode == BrowserUserAgentMode.ChromeMobile &&
                    userAgentFallbackAttemptUrl != failedUrl &&
                    BrowserLoadError.canRetryWithWebViewUserAgent(failure.errorCode, failure.description)
                ) {
                    userAgentFallbackAttemptUrl = failedUrl
                    if (host.retryWithAndroidWebView(view, failedUrl)) {
                        if (state.diagnostics.capturing) {
                            BrowserMediaDiagnostics.networkEvent(
                                label = "已切换 Android WebView 重试",
                                url = failedUrl,
                                detail = "code=${failure.errorCode} ${failure.description}",
                            )?.let(state.diagnostics::record)
                        }
                        return
                    }
                }
                if (state.diagnostics.capturing) {
                    BrowserMediaDiagnostics.networkEvent(
                        label = "主页面加载失败",
                        url = failedUrl,
                        detail = "code=${failure.errorCode} ${failure.description}",
                    )?.let(state.diagnostics::record)
                }
                // The error overlay fades out over the page on retry: keep the pre-paint colour under it,
                // not white, until the next document draws.
                mainFrameFailed = true
                showPrePaintBase(view)
                state.error = BrowserLoadError.describe(failure.errorCode, failure.description, failedUrl)
                state.interaction = state.interaction.pageFinished()
                state.loadProgress = 100
            }

            override fun onReceivedHttpError(
                view: WebView,
                request: WebResourceRequest,
                errorResponse: WebResourceResponse,
            ) {
                if (view !== state.webView || !state.diagnostics.capturing || request.isForMainFrame) return
                BrowserMediaDiagnostics.networkEvent(
                    label = "HTTP ${errorResponse.statusCode}",
                    url = request.url.toString(),
                    detail = errorResponse.reasonPhrase.orEmpty(),
                    mimeType = errorResponse.mimeType,
                )?.let(state.diagnostics::record)
            }

            override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, failure: SslError) {
                ssl.handle(view, handler, failure)
                if (view === state.webView && state.diagnostics.capturing) {
                    BrowserMediaDiagnostics.networkEvent(
                        label = "TLS 已自动继续",
                        url = failure.url.orEmpty(),
                        detail = "primaryError=${failure.primaryError}",
                    )?.let(state.diagnostics::record)
                }
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                if (view !== state.webView) return true
                val restartRequested = state.interaction.restarting
                host.hideFullScreen()
                host.destroyFailedPage(view)
                state.unresponsiveRenderer = null
                state.interaction = BrowserInteractionState()
                state.loadProgress = 100
                state.canBack = false
                state.canForward = false
                if (restartRequested && !host.closing && !state.clearing) {
                    state.error = null
                    // Only an explicit recovery choice recreates a page; ordinary crashes never auto-reload.
                    host.postToWindow {
                        if (state.webView == null && !host.closing && !state.clearing) host.createPage()
                    }
                } else {
                    state.error = "网页进程已退出，点击重新加载可恢复浏览。"
                }
                return true
            }
        }
        page.webChromeClient = object : WebChromeClient() {
            // Websites may log form values or response bodies; never forward these to Logcat.
            override fun onConsoleMessage(message: ConsoleMessage): Boolean {
                if (page === state.webView && state.diagnostics.capturing) {
                    BrowserMediaDiagnostics.consoleEvent(
                        level = message.messageLevel().name,
                        message = message.message(),
                        source = message.sourceId(),
                        line = message.lineNumber(),
                    )?.let(state.diagnostics::record)
                }
                return true
            }
            override fun onProgressChanged(view: WebView, newProgress: Int) {
                if (view !== state.webView || state.interaction.stoppedByUser) return
                state.loadProgress = newProgress.coerceIn(0, 100)
                if (state.loadProgress == 100) state.interaction = state.interaction.pageFinished()
            }
            // WebView's stock poster is a grey square with a play circle that flashes before the site's own
            // poster or first frame; a transparent poster lets the page show through instead.
            override fun getDefaultVideoPoster(): Bitmap = transparentVideoPoster
            override fun onReceivedTitle(view: WebView, newTitle: String?) {
                if (view === state.webView) state.title = newTitle.orEmpty()
            }
            override fun onPermissionRequest(request: PermissionRequest) =
                capabilities.handleWebPermission(page, request)
            override fun onPermissionRequestCanceled(request: PermissionRequest) =
                capabilities.cancelWebPermission(request)
            override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) =
                capabilities.handleGeolocation(page, origin, callback)
            override fun onGeolocationPermissionsHidePrompt() = capabilities.cancelGeolocation(page)
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean =
                capabilities.showFileChooser(view, callback, params)
            override fun onShowCustomView(view: View, callback: CustomViewCallback) {
                if (host.closing || state.clearing || page !== state.webView || !page.isAttachedToWindow || state.fullScreenView != null) {
                    callback.onCustomViewHidden()
                    return
                }
                state.finding = false
                state.menu = false
                state.diagnostics.dismiss()
                state.fullScreenCallback = callback
                state.fullScreenView = view
                host.setFullscreenSystemBars(hidden = true)
            }
            override fun onHideCustomView() {
                if (page === state.webView) host.hideFullScreen()
            }
        }
        // minSdk is 33. Use the system callback, not polling or a script injected into every page.
        page.setWebViewRenderProcessClient(activity.mainExecutor, object : WebViewRenderProcessClient() {
            override fun onRenderProcessUnresponsive(view: WebView, renderer: WebViewRenderProcess?) {
                if (view !== state.webView || host.closing || state.clearing) return
                state.unresponsiveRenderer = renderer
                state.interaction = state.interaction.rendererUnresponsive()
            }
            override fun onRenderProcessResponsive(view: WebView, renderer: WebViewRenderProcess?) {
                if (view !== state.webView || state.interaction.restarting) return
                state.unresponsiveRenderer = null
                state.interaction = state.interaction.rendererResponsive()
            }
        })
        page.setOnTouchListener { view, event ->
            if (view === state.webView) host.onPageTouch(page, event)
            false
        }
        page.setOnScrollChangeListener { view, _, scrollY, _, _ ->
            if (view === state.webView && scrollY <= host.browserChromeTopThresholdPx()) {
                state.chrome.reachedTop()
            }
        }
        page.setDownloadListener { url, userAgent, disposition, mimeType, _ ->
            navigation.download(page, url, userAgent, disposition, mimeType)
        }
    }

    /** Applies the current [BrowserUiState.userAgentMode] to a live page; the caller reloads it. */
    fun applyUserAgent(page: WebView) {
        applyUserAgent(page.settings, resetMetadata = true)
    }

    private fun applyUserAgent(settings: WebSettings, resetMetadata: Boolean = false) {
        val profile = BrowserUserAgentPolicy.profile(
            mode = state.userAgentMode,
            defaultUserAgent = WebSettings.getDefaultUserAgent(activity),
        )
        settings.userAgentString = profile.userAgent

        if (!WebViewFeature.isFeatureSupported(WebViewFeature.USER_AGENT_METADATA)) return
        if (!profile.overrideMetadata) {
            // A page switched from an overriding mode drops its metadata; unset fields use the system default.
            if (resetMetadata) WebSettingsCompat.setUserAgentMetadata(settings, UserAgentMetadata.Builder().build())
            return
        }

        val metadata = UserAgentMetadata.Builder()
            .setMobile(profile.mobile)
            .setPlatform(profile.platform)

        profile.chromeVersion?.let { fullVersion ->
            val majorVersion = fullVersion.substringBefore('.').ifBlank { fullVersion }
            metadata
                .setFullVersion(fullVersion)
                .setBrandVersionList(
                    listOf(
                        UserAgentMetadata.BrandVersion.Builder()
                            .setBrand("Chromium")
                            .setMajorVersion(majorVersion)
                            .setFullVersion(fullVersion)
                            .build(),
                        UserAgentMetadata.BrandVersion.Builder()
                            .setBrand("Google Chrome")
                            .setMajorVersion(majorVersion)
                            .setFullVersion(fullVersion)
                            .build(),
                    ),
                )
        }

        WebSettingsCompat.setUserAgentMetadata(settings, metadata.build())
    }

    private companion object {
        const val MEDIA_LAYOUT_COMPAT_RETRY_MS = 1500L
    }
}
