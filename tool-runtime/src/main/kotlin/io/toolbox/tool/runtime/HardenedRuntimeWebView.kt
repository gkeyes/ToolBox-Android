package io.toolbox.tool.runtime

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import android.os.Message
import android.os.Trace
import android.view.View
import android.webkit.CookieManager
import android.webkit.GeolocationPermissions
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.ServiceWorkerClient
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.ProfileStore
import androidx.webkit.ServiceWorkerClientCompat
import androidx.webkit.ServiceWorkerControllerCompat
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.net.URI
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel

data class RuntimeWebViewCallbacks(
    val onMainEntryLoaded: () -> Unit,
    val onMainEntryFailed: (String) -> Unit,
    val onRendererGone: () -> Unit,
)

sealed interface RuntimeWebViewCreationResult {
    data class Created(val webView: WebView) : RuntimeWebViewCreationResult
    data class Failed(val message: String) : RuntimeWebViewCreationResult
}

object HardenedRuntimeWebView {
    private val hardeningLock = Any()
    private var debuggingConfigured = false
    private var defaultServiceWorkersHardened = false
    private val hardenedProfiles = hashSetOf<String>()

    fun emitEvent(webView: WebView, name: String, payload: RpcValue): Boolean =
        RuntimeBridgeLifecycle.emitEvent(webView, name, payload)

    fun setRuntimeForeground(webView: WebView, foreground: Boolean) = RuntimeBridgeLifecycle.setForeground(webView, foreground)

    fun setPerformanceMode(webView: WebView, performanceMode: Boolean) = RuntimeBridgeLifecycle.setPerformanceMode(webView, performanceMode)

    fun setPerformanceTier(webView: WebView, performanceTier: String) = RuntimeBridgeLifecycle.setPerformanceTier(webView, performanceTier)

    fun setRendererPriority(webView: WebView, foreground: Boolean, aggressive: Boolean = false) {
        runCatching {
            val priority = when {
                foreground -> WebView.RENDERER_PRIORITY_IMPORTANT
                aggressive -> WebView.RENDERER_PRIORITY_WAIVED
                else -> WebView.RENDERER_PRIORITY_BOUND
            }
            webView.setRendererPriorityPolicy(priority, !foreground)
        }
    }

    fun trimMemory(webView: WebView, clearDiskFiles: Boolean = false) {
        runCatching { webView.clearCache(clearDiskFiles) }
    }

    suspend fun flushBeforeClose(webView: WebView, timeoutMillis: Long? = null): Boolean =
        RuntimeBridgeLifecycle.flushBeforeClose(webView, timeoutMillis)

    fun cancelClose(webView: WebView) = RuntimeBridgeLifecycle.cancelClose(webView)
    fun isClosing(webView: WebView): Boolean = RuntimeBridgeLifecycle.isClosing(webView)
    suspend fun awaitOpenForEvents(webView: WebView): Boolean = RuntimeBridgeLifecycle.awaitOpenForEvents(webView)

    internal fun forgetProfile(profileName: String) { synchronized(hardeningLock) { hardenedProfiles.remove(profileName) } }

    fun release(webView: WebView) {
        (webView.webViewClient as? RuntimeWebViewClient)?.let { client ->
            client.endFirstMainFrameTrace()
            client.releaseMediaRequests()
        }
        RuntimeWebViewLifecycle.destroyAndUnregister(webView)
    }

    /** A modal JS dialog can prevent onPageStarted itself; settle before host navigation. */
    fun loadEntry(webView: WebView, runtime: PreparedToolRuntime) {
        RuntimeJavaScriptDialogs.dismiss(webView)
        webView.loadUrl(runtime.entryUrl)
    }

    @SuppressLint("SetJavaScriptEnabled")
    fun create(
        context: Context,
        runtime: PreparedToolRuntime,
        creationPermit: RuntimeCreationPermit,
        callbacks: RuntimeWebViewCallbacks,
        bridgeProvider: RuntimeBridgeProvider,
        darkTheme: Boolean = RuntimeWebViewTheme.isSystemDark(context.resources.configuration),
    ): RuntimeWebViewCreationResult {
        Trace.beginSection("webView.create")
        return try {
            createTraced(RuntimeWebViewThemeContext(context, darkTheme), runtime, creationPermit, callbacks, bridgeProvider)
        } finally {
            Trace.endSection()
        }
    }

    private fun createTraced(
        context: Context,
        runtime: PreparedToolRuntime,
        creationPermit: RuntimeCreationPermit,
        callbacks: RuntimeWebViewCallbacks,
        bridgeProvider: RuntimeBridgeProvider,
    ): RuntimeWebViewCreationResult {
        var webView: WebView? = null
        var runtimeClient: RuntimeWebViewClient? = null
        var network: RuntimeNetworkHandler? = null
        var embeddedBrowser: RuntimeEmbeddedBrowserController? = null
        try {
            configureDebuggingOnce(context)
            val createdWebView = RuntimeWindowWebView(context)
            webView = createdWebView
            val serviceWorkerBasic = WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_BASIC_USAGE)
            val serviceWorkerIntercept = WebViewFeature.isFeatureSupported(
                WebViewFeature.SERVICE_WORKER_SHOULD_INTERCEPT_REQUEST,
            )
            check(!serviceWorkerBasic || serviceWorkerIntercept) {
                "ServiceWorker interception is unavailable"
            }
            if (creationPermit.isolationMode == RuntimeIsolationMode.DEDICATED_PROFILE) {
                WebViewCompat.setProfile(createdWebView, runtime.profileName)
            } else {
                val documentStartSupported = WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
                check(documentStartSupported) {
                    "Stateless WebView hardening is unavailable"
                }
                WebViewCompat.addDocumentStartJavaScript(
                    createdWebView,
                    STATELESS_API_HARDENING_SCRIPT,
                    setOf(runtime.origin.removeSuffix("/")),
                )
            }
            // Every tool WebView, both isolation modes: CSP and request interception never see WebRTC traffic.
            // "*" also reaches opaque-origin frames (sandboxed srcdoc/about:blank iframes), which an
            // origin rule never matches. The script carries no bridge, so running it anywhere is safe.
            check(WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
                "WebRTC hardening is unavailable"
            }
            // Known, accepted residual (SEC-X1, docs/runtime.md): a frame inserted through an uncommon DOM
            // API the lock does not wrap (table caption/tHead/tFoot setters, select.add, options.add,
            // select.options[i] =) is reachable through window[i] within the same task, before the
            // MutationObserver locks it; so are page callbacks that run synchronously inside an insertion
            // (custom-element reactions, an about:blank frame's synchronous load). Document-start scripts
            // have no frame-creation hook. Only a tool deliberately evading the lock reaches either.
            // RuntimeWebRtcFrameInstrumentationTest pins the callback case.
            WebViewCompat.addDocumentStartJavaScript(
                createdWebView,
                RuntimeHardeningScripts.webRtc(context),
                RuntimeHardeningScripts.WEBRTC_ORIGIN_RULES,
            )
            hardenSettings(createdWebView, creationPermit.isolationMode)
            if (creationPermit.isolationMode == RuntimeIsolationMode.DEDICATED_PROFILE) {
                val profile = requireNotNull(ProfileStore.getInstance().getProfile(runtime.profileName)) {
                    "The dedicated WebView profile is unavailable"
                }
                if (serviceWorkerBasic) hardenProfileServiceWorkers(runtime.profileName, profile.serviceWorkerController)
                disableCookies(createdWebView, profile.cookieManager)
            } else {
                hardenDefaultServiceWorkersOnce()
                val cookieManager = CookieManager.getInstance()
                disableCookies(createdWebView, cookieManager)
                check(cookieManager.getCookie(runtime.origin).isNullOrEmpty()) {
                    "The exact stateless origin already has cookies"
                }
            }
            val assetLoader = WebViewAssetLoader.Builder()
                .setDomain(RuntimeIdentity.originHost(runtime.toolId))
                .setHttpAllowed(false)
                .addPathHandler(
                    "/",
                    BundlePathHandler(runtime.privateFilesRoot, runtime.bundleRoot, runtime.securityProfile),
                )
                .build()
            val baseConfiguration = bridgeProvider.create(runtime)
            embeddedBrowser = RuntimeEmbeddedBrowserController(createdWebView, runtime.installedManifest.ui.allowFullscreen)
            val bridgeConfiguration = baseConfiguration.copy(
                systemHandlers = baseConfiguration.systemHandlers.copy(
                    browserEmbedded = embeddedBrowser,
                ),
            )
            network = bridgeConfiguration.serviceHandlers.network
            runtimeClient = RuntimeWebViewClient(
                runtime = runtime,
                assetLoader = assetLoader,
                callbacks = callbacks,
                requireStatelessSentinel = creationPermit.isolationMode == RuntimeIsolationMode.ORIGIN_ONLY_STATELESS,
                network = network,
            )
            createdWebView.webViewClient = runtimeClient
            createdWebView.webChromeClient = RuntimeWebChromeClient(
                runtime,
                RuntimeCustomViewFullscreen(createdWebView, runtime.installedManifest.ui.allowFullscreen),
            )
            createRuntimeBridgeSession(runtime, bridgeConfiguration).attach(createdWebView)
            creationPermit.attach(createdWebView)
            runtimeClient.beginFirstMainFrameTrace()
            loadEntry(createdWebView, runtime)
            return RuntimeWebViewCreationResult.Created(createdWebView)
        } catch (_: RuntimeException) {
            runtimeClient?.endFirstMainFrameTrace()
            creationPermit.close()
            webView?.let(RuntimeWebViewLifecycle::destroyAndUnregister)
            runCatching { network?.close() }
            embeddedBrowser?.release()
            return RuntimeWebViewCreationResult.Failed(
                "工具运行环境创建失败，请返回工具列表后重试。",
            )
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun hardenSettings(webView: WebView, isolationMode: RuntimeIsolationMode) = with(webView.settings) {
        javaScriptEnabled = true
        domStorageEnabled = isolationMode == RuntimeIsolationMode.DEDICATED_PROFILE
        databaseEnabled = isolationMode == RuntimeIsolationMode.DEDICATED_PROFILE
        allowFileAccess = false
        allowContentAccess = false
        allowFileAccessFromFileURLs = false
        allowUniversalAccessFromFileURLs = false
        mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        setSupportMultipleWindows(false)
        javaScriptCanOpenWindowsAutomatically = false
        mediaPlaybackRequiresUserGesture = true
        loadsImagesAutomatically = true
        builtInZoomControls = false
        displayZoomControls = false
        setGeolocationEnabled(false)
        saveFormData = false
        cacheMode = WebSettings.LOAD_NO_CACHE
        if (WebViewFeature.isFeatureSupported(WebViewFeature.SAFE_BROWSING_ENABLE)) {
            WebSettingsCompat.setSafeBrowsingEnabled(this, true)
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOWNLOAD_FAVICONS_ENABLED)) {
            WebSettingsCompat.setDownloadFaviconsEnabled(this, false)
        }
    }

    private fun disableCookies(webView: WebView, cookieManager: CookieManager) {
        cookieManager.setAcceptCookie(false)
        cookieManager.setAcceptThirdPartyCookies(webView, false)
    }

    private fun configureDebuggingOnce(context: Context) = synchronized(hardeningLock) {
        if (!debuggingConfigured) {
            RuntimeWebViewDebugging.applyBuildSetting(context)
            debuggingConfigured = true
        }
    }

    private fun hardenDefaultServiceWorkersOnce() = synchronized(hardeningLock) {
        if (defaultServiceWorkersHardened) return@synchronized
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_BASIC_USAGE)) {
            defaultServiceWorkersHardened = true
            return@synchronized
        }
        val controller = ServiceWorkerControllerCompat.getInstance()
        val settings = controller.serviceWorkerWebSettings
        if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_BLOCK_NETWORK_LOADS)) {
            settings.blockNetworkLoads = true
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_CONTENT_ACCESS)) {
            settings.allowContentAccess = false
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_FILE_ACCESS)) {
            settings.allowFileAccess = false
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_CACHE_MODE)) {
            settings.cacheMode = WebSettings.LOAD_NO_CACHE
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_SHOULD_INTERCEPT_REQUEST)) {
            controller.setServiceWorkerClient(
                object : ServiceWorkerClientCompat() {
                    override fun shouldInterceptRequest(request: WebResourceRequest): WebResourceResponse =
                        RuntimePolicy.blockedResponse()
                },
            )
        }
        defaultServiceWorkersHardened = true
    }

    private fun hardenProfileServiceWorkers(
        profileName: String,
        controller: android.webkit.ServiceWorkerController,
    ) = synchronized(hardeningLock) {
        if (profileName in hardenedProfiles) return@synchronized
        // MULTI_PROFILE supplies this profile's platform controller, not the default controller.
        controller.serviceWorkerWebSettings.apply {
            blockNetworkLoads = true
            allowContentAccess = false
            allowFileAccess = false
            cacheMode = WebSettings.LOAD_NO_CACHE
        }
        controller.setServiceWorkerClient(object : ServiceWorkerClient() {
            override fun shouldInterceptRequest(request: WebResourceRequest): WebResourceResponse = RuntimePolicy.blockedResponse()
        })
        hardenedProfiles.add(profileName)
    }

    private const val STATELESS_API_HARDENING_SCRIPT = """
        (() => {
          const unavailable = () => Promise.reject(new DOMException('Disabled by ToolBox', 'NotAllowedError'));
          const unavailableSync = () => { throw new DOMException('Disabled by ToolBox', 'NotAllowedError'); };
          const disabledCaches = Object.freeze({
            delete: unavailable,
            has: unavailable,
            keys: unavailable,
            match: unavailable,
            open: unavailable
          });
          const disabledStorage = Object.freeze({
            estimate: unavailable,
            getDirectory: unavailable,
            persist: unavailable,
            persisted: unavailable
          });
          const disabledBuckets = Object.freeze({
            delete: unavailable,
            keys: unavailable,
            open: unavailable
          });
          const harden = (target, name, value) => {
            let cursor = target;
            let ownLocked = false;
            while (cursor && cursor !== Object.prototype) {
              const descriptor = Object.getOwnPropertyDescriptor(cursor, name);
              if (descriptor) {
                Object.defineProperty(cursor, name, {
                  value,
                  writable: false,
                  enumerable: descriptor.enumerable,
                  configurable: false
                });
                if (cursor === target) ownLocked = true;
              }
              cursor = Object.getPrototypeOf(cursor);
            }
            if (!ownLocked) {
              Object.defineProperty(target, name, {
                value,
                writable: false,
                enumerable: false,
                configurable: false
              });
            }
          };
          try {
            harden(globalThis, 'caches', disabledCaches);
            harden(globalThis, 'indexedDB', undefined);
            harden(globalThis, 'localStorage', undefined);
            harden(globalThis, 'sessionStorage', undefined);
            harden(globalThis, 'storageBuckets', disabledBuckets);
            harden(globalThis, 'openDatabase', unavailableSync);
            harden(globalThis, 'requestFileSystem', unavailableSync);
            harden(globalThis, 'webkitRequestFileSystem', unavailableSync);
            harden(globalThis, 'resolveLocalFileSystemURL', unavailableSync);
            harden(globalThis, 'webkitResolveLocalFileSystemURL', unavailableSync);
            harden(navigator, 'serviceWorker', undefined);
            harden(navigator, 'storage', disabledStorage);
            harden(navigator, 'storageBuckets', disabledBuckets);
            Object.defineProperty(globalThis, '__toolboxStatelessHardened', {
              value: true,
              writable: false,
              enumerable: false,
              configurable: false
            });
          } catch (_) {
            try { Object.defineProperty(globalThis, '__toolboxStatelessHardened', { value: false }); } catch (_) {}
            try { window.stop(); } catch (_) {}
            try { document.documentElement?.replaceChildren(); } catch (_) {}
            try { location.replace('about:blank'); } catch (_) {}
          }
        })();
    """
}

private class RuntimeWebViewClient(
    private val runtime: PreparedToolRuntime,
    private val assetLoader: WebViewAssetLoader,
    private val callbacks: RuntimeWebViewCallbacks,
    private val requireStatelessSentinel: Boolean,
    private val network: RuntimeNetworkHandler?,
) : WebViewClient() {
    private val expectedOrigin = URI(runtime.origin)
    private var mainDocumentStarted = false
    private var mainFrameTerminal = false
    private var sentinelCheckPending = false
    private var rendererGone = false
    private var firstMainFrameTraceOpen = false
    private val firstMainFrameTraceCookie = System.identityHashCode(this)
    // Media requests waited on by WebView loader threads; cancelled when the WebView is released.
    private val mediaRequests = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    fun releaseMediaRequests() {
        mediaRequests.cancel()
    }

    fun beginFirstMainFrameTrace() {
        if (firstMainFrameTraceOpen) return
        firstMainFrameTraceOpen = true
        Trace.beginAsyncSection("webView.firstMainFrame", firstMainFrameTraceCookie)
    }

    fun endFirstMainFrameTrace() {
        if (!firstMainFrameTraceOpen) return
        firstMainFrameTraceOpen = false
        Trace.endAsyncSection("webView.firstMainFrame", firstMainFrameTraceCookie)
    }

    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
        // A main-frame load may still carry the fragment of an allowed navigation (help.html#faq).
        val local = if (request.isForMainFrame) {
            RuntimeIdentity.isLocalNavigationUrl(request.url.toString(), expectedOrigin)
        } else {
            RuntimeIdentity.isExactLocalUrl(request.url.toString(), expectedOrigin)
        }
        if (!local) return RuntimePolicy.blockedResponse()
        if (request.url.path?.startsWith(RuntimeNetworkMediaRoute.PREFIX) == true) {
            if (request.isForMainFrame) return RuntimePolicy.blockedResponse()
            return try {
                val response = awaitInterceptResult<RuntimeNetworkMediaResponse?>(mediaRequests, discard = { it?.body?.close() }) {
                    network?.interceptMedia(request.url.toString(), request.method, request.requestHeaders)
                } ?: return RuntimePolicy.blockedResponse(404, "Not Found")
                try {
                    val adapted = RuntimeMediaWebViewInputStream.prepare(request.method, request.requestHeaders,
                        response.status, response.headers, response.body)
                    WebResourceResponse(response.mimeType, null, response.status, response.reason,
                        adapted.headers + RuntimePolicy.responseHeaders(runtime.securityProfile), adapted.body)
                } catch (error: Exception) { response.body.close(); throw error }
            } catch (_: Exception) { RuntimePolicy.blockedResponse() }
        }
        return assetLoader.shouldInterceptRequest(request.url) ?: RuntimePolicy.blockedResponse(404, "Not Found")
    }

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
        !RuntimeIdentity.isLocalNavigationUrl(request.url.toString(), expectedOrigin)

    @Deprecated("WebView compatibility callback")
    override fun shouldOverrideUrlLoading(view: WebView, url: String): Boolean =
        !RuntimeIdentity.isLocalNavigationUrl(url, expectedOrigin)

    override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
        RuntimeJavaScriptDialogs.dismiss(view)
        if (mainDocumentStarted) RuntimeBridgeLifecycle.resetForNavigation(view)
        else if (RuntimeIdentity.isExactLocalUrl(url, expectedOrigin)) mainDocumentStarted = true
        if (url == runtime.entryUrl) {
            mainFrameTerminal = false
            sentinelCheckPending = false
        }
    }

    override fun onPageCommitVisible(view: WebView, url: String) {
        if (url == runtime.entryUrl) endFirstMainFrameTrace()
    }

    override fun onPageFinished(view: WebView, url: String) {
        if (!mainFrameTerminal && !sentinelCheckPending && url == runtime.entryUrl) {
            if (!requireStatelessSentinel) {
                mainFrameTerminal = true
                endFirstMainFrameTrace()
                callbacks.onMainEntryLoaded()
                return
            }
            sentinelCheckPending = true
            view.evaluateJavascript("globalThis.__toolboxStatelessHardened === true") { result ->
                if (mainFrameTerminal) return@evaluateJavascript
                mainFrameTerminal = true
                endFirstMainFrameTrace()
                if (result == "true") {
                    callbacks.onMainEntryLoaded()
                } else {
                    view.stopLoading()
                    view.evaluateJavascript("document.documentElement?.replaceChildren()", null)
                    callbacks.onMainEntryFailed("当前 WebView 无法建立无状态安全环境，请更新后重试。")
                }
            }
        }
    }

    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
        if (request.isForMainFrame && !mainFrameTerminal) {
            mainFrameTerminal = true
            endFirstMainFrameTrace()
            callbacks.onMainEntryFailed("工具入口加载失败，请重试。")
        }
    }

    override fun onReceivedHttpError(
        view: WebView,
        request: WebResourceRequest,
        errorResponse: WebResourceResponse,
    ) {
        if (request.isForMainFrame && !mainFrameTerminal) {
            mainFrameTerminal = true
            endFirstMainFrameTrace()
            callbacks.onMainEntryFailed("工具入口被安全策略拒绝，请重新导入。")
        }
    }

    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        endFirstMainFrameTrace()
        RuntimeWebViewLifecycle.destroyAndUnregister(view)
        if (!rendererGone) {
            rendererGone = true
            callbacks.onRendererGone()
        }
        return true
    }
}

private class RuntimeWebChromeClient(
    private val runtime: PreparedToolRuntime,
    private val fullscreen: RuntimeCustomViewFullscreen,
) : WebChromeClient() {
    override fun onShowCustomView(view: View, callback: CustomViewCallback) = fullscreen.show(view, callback)

    override fun onHideCustomView() = fullscreen.exit()

    override fun onShowFileChooser(
        webView: WebView,
        filePathCallback: ValueCallback<Array<Uri>>,
        fileChooserParams: FileChooserParams,
    ): Boolean {
        filePathCallback.onReceiveValue(null)
        return true
    }

    override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean = false

    override fun onPermissionRequest(request: PermissionRequest) = request.deny()

    override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) {
        callback.invoke(origin, false, false)
    }

    override fun onJsAlert(view: WebView, url: String, message: String, result: JsResult): Boolean =
        RuntimeJavaScriptDialogs.show(view, runtime, url, message, RuntimeJavaScriptDialogs.Kind.ALERT, result)

    override fun onJsConfirm(view: WebView, url: String, message: String, result: JsResult): Boolean =
        RuntimeJavaScriptDialogs.show(view, runtime, url, message, RuntimeJavaScriptDialogs.Kind.CONFIRM, result)

    override fun onJsPrompt(view: WebView, url: String, message: String, defaultValue: String, result: JsPromptResult): Boolean =
        RuntimeJavaScriptDialogs.show(view, runtime, url, message, RuntimeJavaScriptDialogs.Kind.PROMPT, result, defaultValue)
}

/** Document-start hardening shared by every tool WebView; the asset is read once per process. */
internal object RuntimeHardeningScripts {
    private const val WEBRTC_ASSET = "toolbox-runtime/webrtc-hardening.js"
    /** Every frame, including opaque-origin ones that no origin rule can name. */
    val WEBRTC_ORIGIN_RULES: Set<String> = setOf("*")
    @Volatile private var webRtcCached: String? = null

    fun webRtc(context: Context): String = webRtcCached ?: context.assets.open(WEBRTC_ASSET)
        .use { it.readBytes().toString(Charsets.UTF_8) }
        .also { webRtcCached = it }
}
