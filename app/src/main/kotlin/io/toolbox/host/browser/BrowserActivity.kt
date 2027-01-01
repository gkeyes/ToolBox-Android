package io.toolbox.host.browser

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.res.Configuration
import android.os.Bundle
import android.util.Base64
import android.view.MotionEvent
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewRenderProcessClient
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.lifecycleScope
import androidx.webkit.WebStorageCompat
import androidx.webkit.WebViewFeature
import io.toolbox.core.ui.component.ToolBoxToastHost
import io.toolbox.core.ui.component.ToolBoxToasts
import io.toolbox.core.ui.theme.ToolBoxTheme
import io.toolbox.host.R
import io.toolbox.host.runtime.systemBrowserIntent
import io.toolbox.host.ui.applyHyperOsGestureNavigationImmersion
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/** Ordinary web content: no asset loader, tool profile, page-to-native bridge or native RPC.
 * Local content-filter scripts only manipulate the current webpage DOM.
 *
 * Wiring only: UI state lives in [BrowserUiState], WebView setup and clients in [BrowserWebViewFactory],
 * and the Compose UI in [BrowserScreen] and its toolbar/menu files. */
class BrowserActivity : ComponentActivity() {
    private val state = BrowserUiState()
    private val filters by lazy { BrowserFilterController(this, lifecycleScope) }
    private val mediaDiagnosticsScript by lazy {
        applicationContext.assets.open("browser/media-diagnostics.js").bufferedReader().use { it.readText() }
    }
    private val mediaLayoutCompatScript by lazy {
        applicationContext.assets.open("browser/media-layout-compat.js").bufferedReader().use { it.readText() }
    }
    private val ssl = BrowserSslController()
    private val capabilities = BrowserCapabilityController(this) { it === state.webView }
    private val navigation = BrowserNavigationController(
        context = this,
        isCurrentPage = { it === state.webView },
        navigate = ::navigatePage,
        notify = { ToolBoxToasts.show(this, it, long = true) },
    )
    private val hasBrowserPrompt get() = capabilities.hasPrompt
    private val browserPreferences by lazy { getSharedPreferences(BROWSER_PREFERENCES, MODE_PRIVATE) }

    private val pageHost = object : BrowserPageHost {
        override val closing: Boolean get() = isFinishing || isDestroyed
        override fun prepareNavigation(page: WebView, url: String?) = this@BrowserActivity.prepareNavigation(page, url)
        override fun updateNavigation(page: WebView) = this@BrowserActivity.updateNavigation(page)
        override fun applyMediaLayoutCompatibility(page: WebView) = this@BrowserActivity.applyMediaLayoutCompatibility(page)
        override fun flushCookies() = this@BrowserActivity.flushCookies()
        override fun collectMediaDiagnostics(page: WebView, epoch: Int) = this@BrowserActivity.collectMediaDiagnostics(page, epoch)
        override fun hideFullScreen() = this@BrowserActivity.hideFullScreen()
        override fun destroyFailedPage(page: WebView) = this@BrowserActivity.destroyPage(page, rendererGone = true)
        override fun createPage() = this@BrowserActivity.createPage()
        override fun postToWindow(action: () -> Unit) { window.decorView.post(action) }
        override fun setFullscreenSystemBars(hidden: Boolean) = this@BrowserActivity.setFullscreenSystemBars(hidden)
        override fun onPageTouch(page: WebView, event: MotionEvent) = this@BrowserActivity.updateBrowserChromeForTouch(page, event)
        override fun browserChromeTopThresholdPx(): Int = this@BrowserActivity.browserChromeTopThresholdPx()
        override fun retryWithAndroidWebView(page: WebView, failedUrl: String): Boolean =
            this@BrowserActivity.retryWithAndroidWebView(page, failedUrl)
    }

    private val screenActions = object : BrowserScreenActions {
        override fun close() = finish()
        override fun reload() = this@BrowserActivity.reload()
        override fun performLoadAction() = this@BrowserActivity.performLoadAction()
        override fun traverseHistory(forward: Boolean) = this@BrowserActivity.traverseHistory(forward)
        override fun jumpToHistory(entry: BrowserHistoryEntry) = this@BrowserActivity.jumpToHistory(entry)
        override fun share() = this@BrowserActivity.share()
        override fun openSystemBrowser() = this@BrowserActivity.openSystemBrowser()
        override fun copyAddress() = this@BrowserActivity.copyAddress()
        override fun startMediaDiagnostics() = this@BrowserActivity.startMediaDiagnostics()
        override fun copyMediaDiagnostics() = this@BrowserActivity.copyMediaDiagnostics()
        override fun changeUserAgentMode(mode: BrowserUserAgentMode) = this@BrowserActivity.changeUserAgentMode(mode)
        override fun clearWebsiteData() = this@BrowserActivity.clearWebsiteData()
        override fun restartUnresponsivePage() = this@BrowserActivity.restartUnresponsivePage()
        override fun applySystemBarAppearance(light: Boolean) {
            WindowInsetsControllerCompat(window, window.decorView).apply {
                isAppearanceLightStatusBars = light
                isAppearanceLightNavigationBars = light
            }
        }
    }

    private val webViewFactory by lazy {
        BrowserWebViewFactory(this, state, filters, ssl, capabilities, navigation, pageHost)
    }

    private var nightUiMode = Configuration.UI_MODE_NIGHT_UNDEFINED

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        nightUiMode = resources.configuration.uiMode
        state.address = validBrowserUrl(savedInstanceState?.getString("address") ?: intent.dataString.orEmpty()) ?: run {
            finish()
            return
        }
        state.userAgentMode = BrowserUserAgentMode.fromStored(
            browserPreferences.getString(USER_AGENT_MODE_KEY, null),
        )
        lifecycleScope.launch(Dispatchers.IO) { BrowserPublicSuffix.load(applicationContext) }
        enableEdgeToEdge()
        applyHyperOsGestureNavigationImmersion()
        createPage(savedInstanceState?.getBundle("page"))
        val appearance = BrowserAppearance.fromIntent(intent)
        setContent {
            ToolBoxTheme(
                mode = appearance.themeMode,
                style = appearance.themeStyle,
                reduceTransparency = appearance.reduceTransparency,
                performanceTier = appearance.performanceTier,
            ) {
                BackHandler { goBack() }
                Box(Modifier.fillMaxSize()) {
                    BrowserScreen(
                        state = state,
                        filters = filters,
                        capabilities = capabilities,
                        navigation = navigation,
                        hasBrowserPrompt = { hasBrowserPrompt },
                        actions = screenActions,
                    )
                    ToolBoxToastHost(Modifier.align(Alignment.BottomCenter))
                }
            }
        }
    }

    private fun createPage(savedState: Bundle? = null) {
        if (isFinishing || isDestroyed || state.clearing) return
        webViewFactory.resetUserAgentFallback()
        state.interaction = BrowserInteractionState()
        state.unresponsiveRenderer = null
        try {
            val page = webViewFactory.create()
            state.webView = page
            prepareNavigation(page)
            filters.attach(page, state.address)
            webViewFactory.configure(page)
            if (savedState == null || page.restoreState(savedState) == null) {
                state.interaction = state.interaction.pageStarted()
                navigatePage(page, state.address)
            } else {
                validBrowserUrl(page.url.orEmpty())?.let { state.address = it }
                state.title = page.title.orEmpty()
                state.loadProgress = 100
                updateNavigation(page)
                page.post { if (page === state.webView) filters.applyToPage() }
            }
        } catch (_: android.util.AndroidRuntimeException) {
            state.webView?.let { destroyPage(it) }
            state.interaction = BrowserInteractionState()
            state.error = "Android System WebView 不可用，请启用或更新系统 WebView 后重试。"
        }
    }

    private fun browserChromeLocked(): Boolean {
        val imeVisible = ViewCompat.getRootWindowInsets(window.decorView)
            ?.isVisible(WindowInsetsCompat.Type.ime()) == true
        return hasBrowserPrompt || imeVisible || state.fullScreenView != null || state.hasOpenPanel ||
            filters.sheet || filters.picker.active ||
            state.interaction.showRecoveryPrompt || state.error != null
    }

    private fun browserChromeTopThresholdPx(): Int =
        (8f * resources.displayMetrics.density).toInt().coerceAtLeast(1)

    // A tap is one finger released within touch slop of where it went down; scrolls and pinches are not.
    private var tapDownX = 0f
    private var tapDownY = 0f
    private var tapCandidate = false

    private fun trackPageTap(event: MotionEvent, slop: Int) {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> { tapDownX = event.x; tapDownY = event.y; tapCandidate = true }
            MotionEvent.ACTION_MOVE -> if (tapCandidate && kotlin.math.hypot(event.x - tapDownX, event.y - tapDownY) > slop) tapCandidate = false
            MotionEvent.ACTION_POINTER_DOWN, MotionEvent.ACTION_CANCEL -> tapCandidate = false
            MotionEvent.ACTION_UP -> {
                if (tapCandidate && kotlin.math.hypot(event.x - tapDownX, event.y - tapDownY) <= slop) navigation.pageTapped()
                tapCandidate = false
            }
        }
    }

    private fun updateBrowserChromeForTouch(page: WebView, event: MotionEvent) {
        val slop = android.view.ViewConfiguration.get(this).scaledTouchSlop
        trackPageTap(event, slop)
        if (event.actionMasked == MotionEvent.ACTION_UP && filters.picker.active) {
            // Let Chromium dispatch pointerup before reading the selection.
            page.postDelayed({ if (state.resumed && page === state.webView) filters.poll() }, 60)
        }
        state.chrome.onTouch(
            locked = browserChromeLocked(),
            scrollY = page.scrollY,
            topThresholdPx = browserChromeTopThresholdPx(),
            pointerCount = event.pointerCount,
            action = event.actionMasked,
            rawY = event.rawY,
            rawX = event.rawX,
            touchSlopPx = slop.toFloat(),
            density = resources.displayMetrics.density,
        )
    }

    private fun changeUserAgentMode(mode: BrowserUserAgentMode) {
        state.userAgentSheet = false
        if (mode == state.userAgentMode || state.clearing || state.interaction.restarting) return

        val currentAddress = validBrowserUrl(state.webView?.url.orEmpty()) ?: state.address
        state.userAgentMode = mode
        webViewFactory.resetUserAgentFallback()
        browserPreferences.edit().putString(USER_AGENT_MODE_KEY, mode.storageValue).apply()

        hideFullScreen()
        filters.stopPicker()
        val live = state.webView
        if (live != null && !state.interaction.unresponsive) {
            // Keep the page and its back/forward history; only the identity sent with the reload changes.
            // Stop first: changing the user agent restarts an in-flight load, and the reload below would repeat it.
            live.stopLoading()
            webViewFactory.applyUserAgent(live)
            // The error overlay stays until the reloaded page draws (BrowserWebViewFactory.restorePageBase).
            state.loadProgress = 0
            state.interaction = state.interaction.pageStarted()
            // data:, blob: and about:blank documents reload in place too; only a page with no document navigates.
            if (live.url.isNullOrEmpty()) navigatePage(live, currentAddress) else {
                prepareNavigation(live, live.url)
                live.reload()
            }
            return
        }
        live?.let { page ->
            page.stopLoading()
            destroyPage(page)
        }
        state.address = currentAddress
        state.title = ""
        state.loadProgress = 0
        state.canBack = false
        state.canForward = false
        state.error = null
        state.interaction = BrowserInteractionState()
        createPage()
    }

    /**
     * Retry a failed main-frame load once with the real Android WebView identity when the
     * user explicitly selected the spoofed Chrome Mobile mode. The stored preference is not
     * changed and [BrowserWebViewFactory] records the attempted URL so this cannot loop.
     */
    private fun retryWithAndroidWebView(page: WebView, failedUrl: String): Boolean {
        if (page !== state.webView || isFinishing || isDestroyed || state.clearing || state.interaction.restarting) return false
        if (state.userAgentMode != BrowserUserAgentMode.ChromeMobile) return false
        val target = validBrowserUrl(failedUrl) ?: validBrowserUrl(state.address) ?: return false
        state.userAgentMode = BrowserUserAgentMode.AndroidWebView
        state.error = null
        hideFullScreen()
        filters.stopPicker()
        page.stopLoading()
        webViewFactory.applyUserAgent(page)
        state.loadProgress = 0
        state.interaction = state.interaction.pageStarted()
        prepareNavigation(page, target)
        page.loadUrl(target)
        ToolBoxToasts.show(this, "该网站可能拒绝 Chrome 身份，已改用 Android WebView 重试。", long = true)
        return true
    }

    private fun startMediaDiagnostics() {
        val page = state.webView ?: return
        if (!state.canInteract || state.diagnostics.running) return
        state.diagnostics.start(lifecycleScope)
        filters.stopPicker()
        state.loadProgress = 0
        state.interaction = state.interaction.pageStarted()
        prepareNavigation(page, page.url)
        page.reload()
    }

    private fun collectMediaDiagnostics(page: WebView, epoch: Int) {
        if (page !== state.webView || !state.diagnostics.isCurrent(epoch)) return
        val expression = "($mediaDiagnosticsScript)()"
        page.evaluateJavascript(expression) { raw ->
            if (page !== state.webView) return@evaluateJavascript
            state.diagnostics.publish(epoch) { events ->
                val encoded = raw?.trim()?.removeSurrounding("\"").orEmpty()
                val domReport = runCatching {
                    String(Base64.decode(encoded, Base64.DEFAULT), Charsets.UTF_8)
                }.getOrElse { "DOM 诊断脚本没有返回有效结果：${it.javaClass.simpleName}" }
                val provider = WebView.getCurrentWebViewPackage()
                BrowserMediaDiagnostics.buildReport(
                    domReport = domReport,
                    events = events,
                    webViewProvider = listOfNotNull(provider?.packageName, provider?.versionName).joinToString(" "),
                    userAgentMode = state.userAgentMode.shortLabel,
                    mixedContentMode = page.settings.mixedContentMode,
                )
            }
        }
    }

    private fun copyMediaDiagnostics() {
        if (!state.diagnostics.visible || state.diagnostics.running || state.diagnostics.report.isEmpty()) return
        getSystemService(ClipboardManager::class.java)
            .setPrimaryClip(ClipData.newPlainText("ToolBox 媒体诊断", state.diagnostics.report))
        if (android.os.Build.VERSION.SDK_INT < 33) {
            ToolBoxToasts.show(this, "诊断报告已复制")
        }
    }

    private fun applyMediaLayoutCompatibility(page: WebView) {
        if (page !== state.webView) return
        page.evaluateJavascript("($mediaLayoutCompatScript)()", null)
    }

    private fun updateNavigation(page: WebView) {
        if (page !== state.webView) return
        state.canBack = page.canGoBack()
        state.canForward = page.canGoForward()
    }

    private fun prepareNavigation(page: WebView, url: String? = null) {
        capabilities.cancelPage(page)
        navigation.cancelPage(page)
        ssl.onNavigationRequested(page, url)
    }

    private fun navigatePage(page: WebView, url: String) {
        if (page !== state.webView) return
        prepareNavigation(page, url)
        page.loadUrl(url)
    }

    private fun traverseHistory(forward: Boolean) {
        state.webView?.let { page ->
            prepareNavigation(page)
            if (forward) page.goForward() else page.goBack()
        }
    }

    private fun jumpToHistory(entry: BrowserHistoryEntry) {
        val page = state.webView ?: return
        if (!state.canInteract || state.fullScreenView != null || filters.picker.active) return
        val stack = page.copyBackForwardList()
        val target = if (entry.index in 0 until stack.size) stack.getItemAtIndex(entry.index)?.url else null
        if (!entry.matches(stack.currentIndex, stack.currentItem?.url, target) || !page.canGoBackOrForward(entry.steps)) {
            updateNavigation(page)
            return unsupported("浏览记录已变化，请重新选择。")
        }
        prepareNavigation(page)
        page.goBackOrForward(entry.steps)
    }

    private fun cancelPageRequests(page: WebView) {
        capabilities.cancelPage(page)
        navigation.cancelPage(page)
        ssl.onDestroyPage(page)
    }

    private fun reload() {
        filters.stopPicker()
        when (state.interaction.loadAction(state.clearing)) {
            BrowserLoadAction.Disabled -> return
            BrowserLoadAction.Recover -> { state.interaction = state.interaction.requestRecoveryPrompt(); return }
            else -> Unit
        }
        // A page that is still there keeps the error overlay until its reload draws; a new page has nothing under it.
        if (state.webView == null) state.error = null
        state.loadProgress = 0
        state.interaction = state.interaction.pageStarted()
        if (state.webView == null) createPage() else state.webView?.let { page ->
            prepareNavigation(page, page.url)
            page.reload()
        }
    }

    private fun performLoadAction() {
        when (state.interaction.loadAction(state.clearing)) {
            BrowserLoadAction.Disabled -> Unit
            BrowserLoadAction.Stop -> {
                // Set this before stopLoading: an interrupted request must not become an error overlay.
                state.interaction = state.interaction.stopRequested()
                state.webView?.let { page ->
                    cancelPageRequests(page)
                    page.stopLoading()
                }
                state.loadProgress = 100
            }
            BrowserLoadAction.Recover -> { state.interaction = state.interaction.requestRecoveryPrompt() }
            BrowserLoadAction.Reload -> reload()
        }
    }

    private fun restartUnresponsivePage() {
        if (state.clearing || state.interaction.restarting || !state.interaction.unresponsive) return
        val renderer = state.unresponsiveRenderer
        state.interaction = state.interaction.restartRequested()
        // Termination can affect other browser pages sharing this renderer. The confirmation says so.
        // Tool runtimes live in a separate process/profile and are never passed to this code.
        val requested = runCatching { renderer?.terminate() == true }.getOrDefault(false)
        if (!requested) {
            state.interaction = state.interaction.restartFailed()
            state.error = "网页进程暂时无法重新启动，请使用系统浏览器，或关闭后重试。"
            state.loadProgress = 100
        }
        // On success, onRenderProcessGone disposes the dead WebView before creating its replacement.
    }

    private fun goBack() {
        val decor = window.decorView
        when {
            ViewCompat.getRootWindowInsets(decor)?.isVisible(WindowInsetsCompat.Type.ime()) == true ->
                WindowInsetsControllerCompat(window, decor).hide(WindowInsetsCompat.Type.ime())
            state.fullScreenView != null -> hideFullScreen()
            state.finding -> state.finding = false
            filters.picker.active -> filters.stopPicker()
            !state.interaction.unresponsive && !state.interaction.restarting && state.webView?.canGoBack() == true -> traverseHistory(forward = false)
            else -> finish()
        }
    }

    private fun hideFullScreen() {
        val view = state.fullScreenView ?: return
        val callback = state.fullScreenCallback
        // Detaching the view or notifying Chromium can synchronously trigger onHideCustomView.
        state.fullScreenCallback = null
        state.fullScreenView = null
        (view.parent as? ViewGroup)?.removeView(view)
        if (!isFinishing && !isDestroyed) {
            setFullscreenSystemBars(hidden = false)
            applyHyperOsGestureNavigationImmersion()
        }
        callback?.onCustomViewHidden()
    }

    private fun setFullscreenSystemBars(hidden: Boolean) {
        WindowInsetsControllerCompat(window, window.decorView).apply {
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            if (hidden) hide(WindowInsetsCompat.Type.systemBars())
            else show(WindowInsetsCompat.Type.systemBars())
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus && state.fullScreenView != null) setFullscreenSystemBars(hidden = true)
    }

    private fun destroyPage(page: WebView, rendererGone: Boolean = false) {
        if (page !== state.webView) return
        webViewFactory.invalidateDocument()
        state.diagnostics.dismiss()
        state.finding = false
        state.menu = false
        state.unresponsiveRenderer = null
        hideFullScreen()
        cancelPageRequests(page)
        filters.detach(page)
        state.webView = null
        // The renderer-gone path may only detach and destroy the invalid WebView.
        if (!rendererGone) {
            page.setWebViewRenderProcessClient(null as WebViewRenderProcessClient?)
            page.setFindListener(null)
            page.setOnTouchListener(null)
            page.setOnScrollChangeListener(null)
            page.setDownloadListener(null)
            page.webChromeClient = null
        }
        (page.parent as? ViewGroup)?.removeView(page)
        page.destroy()
    }

    private fun unsupported(message: String) { ToolBoxToasts.show(this, message, long = true) }

    private fun copyAddress() {
        getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("网址", state.address))
        // Android 13+ supplies its own clipboard confirmation.
        if (android.os.Build.VERSION.SDK_INT < 33) ToolBoxToasts.show(this, "链接已复制")
    }

    private fun openSystemBrowser() {
        // The address may hold characters only the page grammar accepts (underscore hosts, `|^{}`).
        val address = validBrowserUrl(state.address) ?: return unsupported("此链接不是可浏览的网页地址。")
        try { startActivity(systemBrowserIntent(address)) }
        catch (_: android.content.ActivityNotFoundException) { unsupported("没有可用的系统浏览器。") }
        catch (_: SecurityException) { unsupported("系统阻止了外部浏览器启动。") }
    }

    private fun share() {
        try {
            startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, state.address), "分享链接"))
        } catch (_: android.content.ActivityNotFoundException) {
            unsupported("没有可用的分享应用。")
        }
    }

    private fun flushCookies() {
        // Closing the Activity must not cancel its final cookie write.
        cookieWrites.launch { CookieManager.getInstance().flush() }
    }

    private fun clearWebsiteData() {
        if (state.clearing || state.interaction.restarting) return
        state.clearing = true
        hideFullScreen()
        state.unresponsiveRenderer = null
        state.interaction = BrowserInteractionState()
        state.webView?.let { page ->
            page.stopLoading()
            page.clearCache(true)
            destroyPage(page)
        }
        val completed = Runnable {
            flushCookies()
            if (isFinishing || isDestroyed) return@Runnable
            state.clearing = false
            state.clearConfirmation = false
            state.canBack = false
            state.canForward = false
            state.showNotice("浏览器网站数据已清除。重新加载后可重新登录。")
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DELETE_BROWSING_DATA)) {
            // Includes cookies, IndexedDB, service worker storage and network cache.
            WebStorageCompat.deleteBrowsingData(WebStorage.getInstance(), completed)
        } else {
            WebStorage.getInstance().deleteAllData()
            CookieManager.getInstance().removeAllCookies {
                completed.run()
                if (!isFinishing && !isDestroyed) {
                    state.showNotice("网站登录、缓存及常规存储已清除。当前系统 WebView 不支持完整清除，请更新 WebView 后再次清除。")
                }
            }
        }
    }

    /** Night mode switches no longer recreate the page (form input survives), so the window theme that
     * WebView reads for prefers-color-scheme is re-resolved here, then the page is told about it. */
    override fun onConfigurationChanged(newConfig: Configuration) {
        val nightChanged = (newConfig.uiMode xor nightUiMode) and Configuration.UI_MODE_NIGHT_MASK != 0
        super.onConfigurationChanged(newConfig)
        // Folding and moving between displays can change the raw coordinate space.
        tapCandidate = false
        state.chrome.reset()
        if (!nightChanged) return
        nightUiMode = newConfig.uiMode
        theme.applyStyle(R.style.Theme_ToolBox, true)
        window.setBackgroundDrawableResource(R.color.toolbox_window_background)
        state.webView?.let { page ->
            webViewFactory.onNightModeChanged(page)
            page.dispatchConfigurationChanged(newConfig)
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putString("address", state.address)
        if (!state.interaction.unresponsive && !state.interaction.restarting) {
            state.webView?.let { page -> outState.putBundle("page", Bundle().also { page.saveState(it) }) }
        }
        super.onSaveInstanceState(outState)
    }

    override fun onPause() {
        tapCandidate = false
        state.chrome.reset()
        state.resumed = false
        state.webView?.onPause()
        flushCookies()
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        applyHyperOsGestureNavigationImmersion()
        state.webView?.onResume()
        filters.refresh()
        state.resumed = true
    }

    override fun onDestroy() {
        state.resumed = false
        state.webView?.let { destroyPage(it) }
        super.onDestroy()
    }

    private companion object {
        const val BROWSER_PREFERENCES = "browser_settings"
        const val USER_AGENT_MODE_KEY = "user_agent_mode"
        val cookieWrites = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    }
}
