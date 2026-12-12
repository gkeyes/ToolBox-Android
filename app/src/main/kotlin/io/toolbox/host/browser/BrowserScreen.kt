package io.toolbox.host.browser

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import io.toolbox.core.ui.component.ToolBoxIconKey
import io.toolbox.core.ui.component.ToolBoxMotion
import io.toolbox.core.ui.component.ToolBoxTextButton
import io.toolbox.core.ui.theme.ToolBoxThemeTokens

/** Activity operations the browser UI triggers. Implemented by [BrowserActivity]. */
internal interface BrowserScreenActions {
    fun close()
    fun reload()
    fun performLoadAction()
    fun traverseHistory(forward: Boolean)
    fun jumpToHistory(entry: BrowserHistoryEntry) = Unit
    fun share()
    fun openSystemBrowser()
    fun copyAddress()
    fun startMediaDiagnostics()
    fun copyMediaDiagnostics()
    fun changeUserAgentMode(mode: BrowserUserAgentMode)
    fun clearWebsiteData()
    fun restartUnresponsivePage()
    fun applySystemBarAppearance(light: Boolean)
}

@Composable
internal fun BrowserScreen(
    state: BrowserUiState,
    filters: BrowserFilterController,
    ssl: BrowserSslController,
    capabilities: BrowserCapabilityController,
    navigation: BrowserNavigationController,
    hasBrowserPrompt: () -> Boolean,
    actions: BrowserScreenActions,
) {
    BrowserFilterNoticeTimeout(filters.notice, state.resumed) { shown ->
        if (filters.notice === shown) filters.dismissNotice()
    }
    val colors = ToolBoxThemeTokens.colors
    val lightSystemBars = colors.background.luminance() > 0.5f
    LaunchedEffect(lightSystemBars) {
        actions.applySystemBarAppearance(lightSystemBars)
    }
    val findAvailable = state.canFind
    LaunchedEffect(findAvailable) { if (!findAvailable) state.finding = false }
    // A web input can receive focus after the last touch. Only react to the
    // keyboard's visibility edge, not every animation frame during its slide.
    val density = androidx.compose.ui.platform.LocalDensity.current
    val ime = WindowInsets.ime
    val typing by remember(ime, density) { derivedStateOf { ime.getBottom(density) > 0 } }
    val chromeLocked = typing || hasBrowserPrompt() || state.fullScreenView != null || state.hasOpenPanel ||
        filters.sheet || filters.picker.active ||
        state.interaction.showRecoveryPrompt || state.error != null
    LaunchedEffect(chromeLocked) {
        if (chromeLocked) state.chrome.show()
    }
    val chromeVisible = !state.chrome.hidden || chromeLocked
    // Toolbars follow scroll direction with a critically damped spring: quick to respond,
    // retargets mid-flight without a jolt, and never overshoots into the page.
    val chromeShown by animateFloatAsState(
        targetValue = if (chromeVisible) 1f else 0f,
        animationSpec = spring(dampingRatio = 1f, stiffness = Spring.StiffnessMediumLow, visibilityThreshold = 0.001f),
        label = "browserChrome",
    )
    // The bars slide over the page on their own layers; the page is resized once per toggle
    // (at once when the bars return, after they are gone when they leave), never per frame.
    // The page runs to the top edge under the floating close button, as in the iOS 27 design.
    val reserveChrome by remember(chromeVisible) { derivedStateOf { chromeVisible || chromeShown > 0.001f } }
    var bottomBarHeight by remember { mutableIntStateOf(0) }
    // Never record the WebView as a glass backdrop: re-drawing a live page into a Compose layer makes
    // it flash white while it repaints (scrolling, video) and cannot capture a video surface at all.
    // The close circle keeps its near-opaque tint instead of blurring the page under it.

    Box(Modifier.fillMaxSize().background(colors.background)) {
        Box(Modifier.fillMaxSize().safeDrawingPadding().imePadding().clipToBounds()) {
            Box(
                Modifier.fillMaxSize().padding(
                    bottom = with(density) { if (reserveChrome) bottomBarHeight.toDp() else 0.dp },
                ),
            ) {
                state.webView?.let { page -> key(page) { AndroidView(factory = { page }, modifier = Modifier.fillMaxSize()) } }
                BrowserErrorOverlay(state, actions)
                BrowserLoadProgress(state)
            }
            if (reserveChrome) {
                if (state.fullScreenView == null) {
                    BrowserCloseButton(
                        actions,
                        Modifier.align(Alignment.TopStart).padding(start = 16.dp, top = 8.dp)
                            .graphicsLayer {
                                translationY = -(size.height + 8.dp.toPx()) * (1f - chromeShown)
                                alpha = chromeShown
                            },
                    )
                }
                Column(
                    Modifier.align(Alignment.BottomCenter).fillMaxWidth()
                        .graphicsLayer { translationY = size.height * (1f - chromeShown) },
                ) {
                    BrowserFilterControls(filters, state.resumed)
                    // Only the address bar reserves page space. Filter glass floats over the page;
                    // opening/closing it must not resize the WebView and move the selected advert.
                    if (state.fullScreenView == null) {
                        val page = state.webView
                        val locating = state.finding && page != null
                        val target = if (locating) 1f else 0f
                        val findMotion by animateFloatAsState(target, ToolBoxMotion.effects(), label = "browser find")
                        // Retire the old controls immediately so a hidden field never owns the IME.
                        // Animate the new toolbar on its own layer without resizing the page.
                        Box(
                            Modifier.onSizeChanged { bottomBarHeight = it.height }.graphicsLayer {
                                val offset = target - findMotion
                                translationY = offset * 8.dp.toPx()
                                alpha = 1f - kotlin.math.abs(offset) * 0.45f
                            },
                        ) {
                            if (locating && page != null) {
                                BrowserFindBar(state, page) { state.finding = false }
                            } else {
                                BrowserBottomBar(state, filters, actions)
                            }
                        }
                    }
                }
            }
        }
        state.fullScreenView?.let { view ->
            key(view) {
                AndroidView(factory = { view }, modifier = Modifier.fillMaxSize().background(androidx.compose.ui.graphics.Color.Black))
            }
        }
    }
    BrowserFilterSheet(
        filters,
        canPick = state.webView != null && state.error == null && !state.interaction.loading && !state.interaction.unresponsive && !state.clearing,
    )
    if (state.menu) BrowserMenuSheet(state, actions)
    if (state.diagnostics.visible) BrowserMediaDiagnosticsSheet(state, actions)
    if (state.userAgentSheet) BrowserUserAgentSheet(state, actions)
    if (state.fullAddress) BrowserAddressSheet(state, actions)
    if (state.resumed) {
        ssl.Prompt()
        capabilities.Prompt(visible = !ssl.hasPrompt)
        if (!ssl.hasPrompt && !capabilities.hasPrompt) navigation.Prompt()
    }
    if (state.clearConfirmation) BrowserClearDataDialog(state, actions)
    // Avoid stacked dialogs and background-window prompts; a recovery callback removes this immediately.
    if (state.interaction.showRecoveryPrompt && state.resumed && !hasBrowserPrompt() && !state.hasOpenPanel &&
        !filters.sheet && !filters.picker.active) {
        BrowserRecoveryDialog(state, actions)
    }
}

@Composable
private fun BrowserLoadProgress(state: BrowserUiState) {
    val tint = ToolBoxThemeTokens.colors.primary
    val progress = remember { Animatable(0f) }
    val opacity = remember { Animatable(0f) }
    val percent = state.loadProgress
    val loading = state.interaction.loading
    val interrupted = state.interaction.stoppedByUser || state.error != null
    LaunchedEffect(loading, percent, interrupted) {
        if (loading) {
            val fraction = (percent / 100f).coerceIn(0.02f, 1f)
            if (percent == 0 || progress.targetValue == 1f) progress.snapTo(0f)
            opacity.snapTo(1f)
            progress.animateTo(fraction, ToolBoxMotion.effects())
        } else if (opacity.value > 0f) {
            // A completed load travels to the edge before fading. A stop simply fades in place.
            if (!interrupted && percent == 100) {
                progress.animateTo(1f, tween(110, easing = ToolBoxMotion.StandardEasing))
            }
            opacity.animateTo(0f, tween(150, easing = ToolBoxMotion.StandardEasing))
            progress.snapTo(0f)
        }
    }
    Box(Modifier.fillMaxWidth().height(2.dp).drawBehind {
        if (opacity.value <= 0f) return@drawBehind
        val filled = size.width * progress.value.coerceIn(0f, 1f)
        val start = if (layoutDirection == androidx.compose.ui.unit.LayoutDirection.Rtl) size.width - filled else 0f
        drawRect(tint, topLeft = androidx.compose.ui.geometry.Offset(start, 0f), size = size.copy(width = filled), alpha = opacity.value)
    })
}

@Composable
private fun BrowserErrorOverlay(state: BrowserUiState, actions: BrowserScreenActions) {
    val colors = ToolBoxThemeTokens.colors
    androidx.compose.animation.AnimatedVisibility(
        visible = state.error != null,
        enter = androidx.compose.animation.fadeIn(io.toolbox.core.ui.component.ToolBoxMotion.effects()),
        exit = androidx.compose.animation.fadeOut(io.toolbox.core.ui.component.ToolBoxMotion.effects()),
    ) {
        // Keep the last message while fading out after a successful reload.
        val message = remember { mutableStateOf("") }.also { last -> state.error?.let { last.value = it } }.value
        val notice = remember { mutableStateOf(false) }.also { last -> if (state.error != null) last.value = state.errorIsNotice }.value
        Column(
            Modifier.fillMaxSize().background(colors.background)
                .padding(horizontal = ToolBoxThemeTokens.spacing.md, vertical = ToolBoxThemeTokens.spacing.lg)
                .verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            io.toolbox.core.ui.component.ToolBoxStatusState(
                title = if (notice) "网站数据已清除" else "无法打开此网页",
                message = message,
                icon = ToolBoxIconKey.Globe,
                tone = if (notice) io.toolbox.core.ui.component.ToolBoxStatusTone.Neutral else io.toolbox.core.ui.component.ToolBoxStatusTone.Error,
            )
            Column(
                Modifier.widthIn(max = 360.dp).fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(ToolBoxThemeTokens.spacing.xs),
            ) {
                // The overlay stays up while the retry loads, so the button says it is under way.
                val retrying = state.interaction.loading && state.webView != null
                io.toolbox.core.ui.component.ToolBoxPrimaryButton(
                    if (retrying) "正在重新加载…" else "重新加载", actions::reload, Modifier.fillMaxWidth(),
                    enabled = !retrying && !state.clearing && !state.interaction.restarting,
                )
                ToolBoxTextButton("使用系统浏览器", actions::openSystemBrowser, Modifier.fillMaxWidth(), enabled = !state.clearing, outlined = false)
            }
        }
    }
}
