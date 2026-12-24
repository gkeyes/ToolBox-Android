package io.toolbox.host.navigation

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.draw.drawWithContent
import androidx.activity.compose.PredictiveBackHandler
import kotlinx.coroutines.CancellationException
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationVector1D
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.LayoutDirection
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.ViewModelStoreOwner
import io.toolbox.core.ui.component.ToolBoxGlassActivity
import io.toolbox.host.HostTrace
import io.toolbox.host.runtime.RuntimeViewModel
import io.toolbox.host.ui.RuntimeShellScreen
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

@Composable
internal fun RetainedSecondaryPage(
    route: ToolBoxRoute,
    progress: Animatable<Float, AnimationVector1D>,
    coveredBy: Animatable<Float, AnimationVector1D>?,
    isTop: Boolean,
    hiddenByRuntime: Boolean,
    modifier: Modifier = Modifier,
    popIfTop: () -> Boolean,
    content: @Composable (() -> Unit, () -> Unit) -> Unit,
) {
    val layoutDirection = LocalLayoutDirection.current
    val trailingDirection = if (layoutDirection == LayoutDirection.Rtl) -1f else 1f
    val coroutineScope = rememberCoroutineScope()
    val currentlyTop by rememberUpdatedState(isTop)
    val popCurrent by rememberUpdatedState(popIfTop)
    var leaving by remember(route) { mutableStateOf(false) }
    var presentationReady by remember(route) { mutableStateOf(false) }
    var contentReady by remember(route) { mutableStateOf(false) }

    LaunchedEffect(route, presentationReady, contentReady) {
        if (!presentationReady || !contentReady) return@LaunchedEffect
        HostTrace.bestEffortAsyncSection("nav.enter") {
            withFrameNanos { }
            if (!leaving) progress.animateTo(0f, animationSpec = RetainedPageMotion)
        }
    }

    val requestBack: () -> Unit = {
        if (currentlyTop && !leaving) {
            leaving = true
            coroutineScope.launch {
                HostTrace.bestEffortAsyncSection("nav.return") {
                    // Animatable cancels its caller when a competing gesture takes
                    // ownership. An accepted Back must still finish exactly once.
                    try {
                        progress.animateTo(1f, animationSpec = RetainedPageMotion)
                    } finally {
                        // Never pop on disposal. A new page may already cover us:
                        // restore this page for when the user returns to it.
                        if (coroutineScope.isActive && !popCurrent()) {
                            leaving = false
                            coroutineScope.launch { if (!leaving) progress.snapTo(0f) }
                        }
                    }
                }
            }
        }
    }

    // Predictive back: the page follows the system back gesture and either springs away on
    // commit or springs back on cancel. A plain Back press delivers no progress events and
    // takes the same commit path as the on-screen back button.
    PredictiveBackHandler(enabled = isTop) { events ->
        try {
            events.collect { event ->
                if (currentlyTop && !leaving) progress.snapTo(PredictiveBackTravel * event.progress)
            }
            requestBack()
        } catch (cancelled: CancellationException) {
            coroutineScope.launch { if (!leaving) progress.animateTo(0f, animationSpec = RetainedPageMotion) }
            throw cancelled
        }
    }
    // The page's glass chrome stays live for as long as any of the page can be seen: while it
    // slides in or out, follows predictive back, or sits under a page sliding over it. It pauses
    // only off screen or fully covered, so the bars never swap material mid-slide. Derived, so a
    // running transition recomposes only on those edges, not every frame.
    val glassVisible by remember(progress, coveredBy) {
        derivedStateOf { !pageOffScreen(progress.value) && !pageFullyCovered(coveredBy?.value) }
    }
    Box(
        modifier = modifier
            .fillMaxSize()
            .onGloballyPositioned { coordinates ->
                if (coordinates.size.width > 0 && coordinates.size.height > 0) {
                    presentationReady = true
                }
            }
            .graphicsLayer {
                // iOS push: the page slides the full width over the one beneath, which parallaxes
                // back by a third and dims. Predictive back drags the page with the finger.
                val motion = progress.value.coerceIn(0f, 1f)
                val coverage = coveredBy?.let { 1f - it.value.coerceIn(0f, 1f) } ?: 0f
                translationX = trailingDirection * (motion - coverage * IosParallax) * size.width
                shadowElevation = if (motion > 0.001f && motion < 0.999f) PushShadowElevation.toPx() else 0f
                clip = false
            }
            .drawWithContent {
                drawContent()
                val coverage = coveredBy?.let { 1f - it.value.coerceIn(0f, 1f) } ?: 0f
                if (coverage > 0f) drawRect(Color.Black.copy(alpha = IosDim * coverage))
            }
            .then(if (isTop) Modifier else Modifier.clearAndSetSemantics { }),
    ) {
        NavigationInputBlocker()
        ToolBoxGlassActivity(active = glassVisible && !hiddenByRuntime) {
            content(requestBack) { contentReady = true }
        }
        if (leaving) NavigationInputBlocker()
    }
}

/**
 * The runtime layer for [navigator]'s tool once its transition enables it: Back leaves through the
 * navigator, presentation hides the entry cover, and reopens reach the runtime and come back.
 */
@Composable
internal fun NavigatorRuntimeLayer(
    navigator: RuntimeNavigator,
    // Passed rather than read from the navigator: the navigator is the same object across
    // compositions, so only a changed argument makes this layer recompose for a new transition.
    transition: RuntimeTransition,
    viewModelFactory: (RuntimeRoute) -> ViewModelProvider.Factory,
    toolName: String?,
    modifier: Modifier = Modifier,
) {
    val route = transition.route ?: return
    if (!transition.runtimeLayerEnabled) return
    key(route) {
        RuntimeSessionLayer(
            route = route,
            viewModelFactory = viewModelFactory,
            onPresentationReady = { transition.runtimePresentationReady = true },
            onBack = navigator::leave,
            modifier = modifier,
            toolName = toolName,
            reopenRevision = navigator.reopenRevision,
            onReopenHandled = navigator::reopenHandled,
        )
    }
}

@Composable
private fun RuntimeSessionLayer(
    route: RuntimeRoute,
    viewModelFactory: (RuntimeRoute) -> ViewModelProvider.Factory,
    onPresentationReady: () -> Unit,
    onBack: () -> Unit,
    modifier: Modifier,
    toolName: String?,
    reopenRevision: Int,
    onReopenHandled: () -> Unit,
) {
    val owner = remember(route) { RuntimeEntryViewModelStoreOwner() }
    DisposableEffect(owner) {
        onDispose { owner.viewModelStore.clear() }
    }
    val viewModel = remember(route, owner) {
        ViewModelProvider(owner, viewModelFactory(route)).get("runtime:${route.toolId}", RuntimeViewModel::class.java)
    }
    // The tool was opened again while Back was taking it away: undo the exit Back started (a save
    // still running, or the sealed bridge and spent exit confirmation). Only revisions after this
    // view model was made count.
    RuntimeReopenEffect(viewModel, reopenRevision, reopen = viewModel::reopen, onHandled = onReopenHandled)
    Box(modifier) {
        RuntimeShellScreen(
            viewModel = viewModel,
            onBack = onBack,
            onPresentationReady = onPresentationReady,
            toolName = toolName,
        )
    }
}

@Composable
internal fun NavigationInputBlocker(modifier: Modifier = Modifier) {
    Box(
        modifier = modifier
            .fillMaxSize()
            .pointerInput(Unit) {
                awaitPointerEventScope {
                    while (true) {
                        awaitPointerEvent(PointerEventPass.Initial).changes.forEach { it.consume() }
                    }
                }
            },
    )
}

private class RuntimeEntryViewModelStoreOwner : ViewModelStoreOwner {
    override val viewModelStore = ViewModelStore()
}

/**
 * For each [revision] after the first one seen for [key], calls [reopen] and then [onHandled]
 * (which lets Back leave again).
 */
@Composable
internal fun RuntimeReopenEffect(key: Any, revision: Int, reopen: () -> Unit, onHandled: () -> Unit) {
    val seenRevision = remember(key) { revision }
    val currentReopen by rememberUpdatedState(reopen)
    val currentOnHandled by rememberUpdatedState(onHandled)
    LaunchedEffect(key, revision) {
        if (revision != seenRevision) {
            currentReopen()
            currentOnHandled()
        }
    }
}
