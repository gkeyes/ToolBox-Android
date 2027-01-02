package io.toolbox.host.browser

import android.view.MotionEvent
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlin.math.abs

/** Hides the browser toolbars on a deliberate downward scroll and shows them again on an upward one.
 * Free of Android views so the thresholds can be unit tested; the Activity feeds it raw touch data.
 * [hiddenState] is Compose state in the app; JVM tests pass a plain implementation. */
internal class BrowserChromeGesture(hiddenState: MutableState<Boolean> = mutableStateOf(false)) {
    var hidden by hiddenState
        private set
    private var originX = 0f
    private var originY = 0f
    private var vertical = false
    private var lastY: Float? = null
    private var downPx = 0f
    private var upPx = 0f
    private var committed = false

    fun reset() {
        lastY = null
        vertical = false
        downPx = 0f
        upPx = 0f
        committed = false
    }

    fun show() {
        reset()
        hidden = false
    }

    /** The first scroll event of a new drag can still report the top edge. */
    fun reachedTop() {
        hidden = false
        downPx = 0f
        upPx = 0f
    }

    /**
     * @param locked a dialog, sheet, IME or error keeps the toolbars visible.
     * @param scrollY the page's current vertical scroll offset in px.
     * @param topThresholdPx a scroll offset at or below this value means the page counts as scrolled to the top.
     * @param canScroll whether the page itself can scroll vertically; non-scrollable and inner-scroll pages
     * still hide the chrome on an upward swipe so fixed bottom controls can be reached.
     * @param action [MotionEvent.getActionMasked].
     */
    fun onTouch(
        locked: Boolean,
        scrollY: Int,
        topThresholdPx: Int,
        pointerCount: Int,
        action: Int,
        rawY: Float,
        density: Float,
        rawX: Float,
        touchSlopPx: Float,
        canScroll: Boolean = true,
    ) {
        if (locked) {
            show()
            return
        }

        // A page that cannot scroll itself (short page or inner scroll container) still keeps a
        // top scrollY of 0; do not reset its hidden chrome on every gesture there.
        if (scrollY <= topThresholdPx && canScroll) reachedTop()

        if (pointerCount > 1) {
            reset()
            return
        }

        val hideThreshold = 24f * density
        val showThreshold = 11f * density

        when (action) {
            MotionEvent.ACTION_DOWN -> {
                originX = rawX
                originY = rawY
                vertical = false
                lastY = rawY
                downPx = 0f
                upPx = 0f
                committed = false
            }

            MotionEvent.ACTION_MOVE -> {
                if (committed) return
                // A cancelled drag, pinch or horizontal scrub stays ignored until a new DOWN.
                val previousY = lastY ?: return
                if (!vertical) {
                    val x = abs(rawX - originX)
                    val y = abs(rawY - originY)
                    if (maxOf(x, y) < touchSlopPx) return
                    if (x >= y * AxisRatio) {
                        reset()
                        return
                    }
                    if (y < x * AxisRatio) return
                    vertical = true
                }
                val delta = previousY - rawY
                lastY = rawY

                when {
                    delta > 0f -> {
                        downPx += delta
                        upPx = 0f
                        if (!hidden &&
                            (!canScroll || scrollY > topThresholdPx) &&
                            downPx >= hideThreshold
                        ) {
                            hidden = true
                            committed = true
                        }
                    }

                    delta < 0f -> {
                        upPx += -delta
                        downPx = 0f
                        if (hidden && upPx >= showThreshold) {
                            hidden = false
                            committed = true
                        }
                    }
                }
            }

            MotionEvent.ACTION_UP,
            MotionEvent.ACTION_CANCEL -> reset()
        }
    }

    private companion object {
        // Match the directional intent threshold used by NextFlux's reader.
        const val AxisRatio = 1.25f
    }
}
