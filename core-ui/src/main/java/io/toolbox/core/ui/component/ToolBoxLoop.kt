package io.toolbox.core.ui.component

import androidx.compose.animation.core.Easing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.MotionDurationScale

/** The same scale Compose uses, including changes while this screen is open. */
@Composable
fun toolBoxMotionEnabled(): Boolean =
    (rememberCoroutineScope().coroutineContext[MotionDurationScale]?.scaleFactor ?: 1f) > 0f

/**
 * Only continuous effects need a still frame. A sweeping highlight can be off-screen at
 * both ends, so use its legible resting pose when animations are disabled. Read the
 * returned state in draw or graphicsLayer to avoid recomposing the surrounding screen.
 */
@Composable
fun rememberToolBoxLoop(
    label: String,
    durationMillis: Int,
    stillValue: Float,
    from: Float = 0f,
    to: Float = 1f,
    easing: Easing = LinearEasing,
    repeatMode: RepeatMode = RepeatMode.Restart,
    enabled: Boolean = toolBoxMotionEnabled(),
): State<Float> {
    if (!enabled) return rememberUpdatedState(stillValue)
    return rememberInfiniteTransition(label = label).animateFloat(
        initialValue = from,
        targetValue = to,
        animationSpec = infiniteRepeatable(tween(durationMillis, easing = easing), repeatMode),
        label = label,
    )
}
