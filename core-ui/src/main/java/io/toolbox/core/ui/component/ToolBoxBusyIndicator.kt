package io.toolbox.core.ui.component

import androidx.compose.animation.core.Easing
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import io.toolbox.core.ui.theme.ToolBoxThemeTokens
import kotlin.math.cos
import kotlin.math.sin

private const val BusySpokes = 8
private const val BusyCycleMillis = 800

// Quantize before the animation publishes its state. Identical frames inside each
// 100 ms step no longer invalidate the Canvas on every display refresh.
internal val BusyStepEasing = Easing { fraction ->
    (fraction * BusySpokes).toInt().toFloat() / BusySpokes
}

private val spokeDirections = Array(BusySpokes) { index ->
    val angle = Math.toRadians(index * 360.0 / BusySpokes - 90.0)
    Offset(cos(angle).toFloat(), sin(angle).toFloat())
}

/**
 * iOS activity indicator: eight rounded spokes whose opacity steps around the circle.
 * The owning control announces its state; the visual spinner is not another focus target.
 */
@Composable
fun ToolBoxBusyIndicator(modifier: Modifier = Modifier) {
    val color = ToolBoxThemeTokens.colors.textSecondary
    val step = rememberToolBoxLoop(
        label = "busy indicator",
        durationMillis = BusyCycleMillis,
        stillValue = 0f,
        to = BusySpokes.toFloat(),
        easing = BusyStepEasing,
    )
    Canvas(modifier.clearAndSetSemantics { }.size(24.dp)) {
        val head = step.value.toInt() % BusySpokes
        val radius = size.minDimension / 2f
        val inner = radius * 0.48f
        val stroke = size.minDimension * 0.095f
        val outer = radius - stroke / 2f
        for (index in 0 until BusySpokes) {
            // The newest spoke is fully opaque; older ones fade towards the tail.
            val age = (head - index + BusySpokes) % BusySpokes
            val alpha = 1f - age * (0.78f / (BusySpokes - 1))
            val direction = spokeDirections[index]
            drawLine(
                color = color.copy(alpha = color.alpha * alpha),
                start = center + direction * inner,
                end = center + direction * outer,
                strokeWidth = stroke,
                cap = StrokeCap.Round,
            )
        }
    }
}
