package io.toolbox.host.browser

import android.view.MotionEvent
import androidx.compose.runtime.MutableState
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BrowserChromeGestureTest {
    /** Plain holder: keeps the test off the Android snapshot-state implementation. */
    private class PlainState(override var value: Boolean = false) : MutableState<Boolean> {
        override fun component1() = value
        override fun component2(): (Boolean) -> Unit = { value = it }
    }

    private fun newGesture() = BrowserChromeGesture(PlainState())

    private val density = 2f
    private val top = 16

    private fun BrowserChromeGesture.touch(
        action: Int,
        rawY: Float,
        scrollY: Int = 500,
        locked: Boolean = false,
        pointers: Int = 1,
        rawX: Float = 100f,
        canScroll: Boolean = true,
    ) = onTouch(locked, scrollY, top, pointers, action, rawY, density, rawX, touchSlopPx = 16f, canScroll = canScroll)

    @Test fun deliberateDownwardScrollHidesOncePerGesture() {
        val gesture = newGesture()
        gesture.touch(MotionEvent.ACTION_DOWN, 500f)
        gesture.touch(MotionEvent.ACTION_MOVE, 480f) // 20px < 48px
        assertFalse(gesture.hidden)
        gesture.touch(MotionEvent.ACTION_MOVE, 452f) // 48px total
        assertTrue(gesture.hidden)
        // Committed: an upward move in the same gesture does not flip it back.
        gesture.touch(MotionEvent.ACTION_MOVE, 600f)
        assertTrue(gesture.hidden)
    }

    @Test fun upwardScrollShowsAfterSmallerThreshold() {
        val gesture = newGesture()
        gesture.touch(MotionEvent.ACTION_DOWN, 500f)
        gesture.touch(MotionEvent.ACTION_MOVE, 400f)
        assertTrue(gesture.hidden)
        gesture.touch(MotionEvent.ACTION_UP, 400f)
        gesture.touch(MotionEvent.ACTION_DOWN, 400f)
        gesture.touch(MotionEvent.ACTION_MOVE, 420f) // 20px < 22px
        assertTrue(gesture.hidden)
        gesture.touch(MotionEvent.ACTION_MOVE, 422f) // 22px total
        assertFalse(gesture.hidden)
    }

    @Test fun neverHidesAtTopOfPage() {
        val gesture = newGesture()
        gesture.touch(MotionEvent.ACTION_DOWN, 500f, scrollY = top)
        gesture.touch(MotionEvent.ACTION_MOVE, 300f, scrollY = top)
        assertFalse(gesture.hidden)
    }

    @Test fun nonScrollableShortPageStillHidesAndShowsChrome() {
        val gesture = newGesture()
        // A 100vh page or inner scroll container reports scrollY=0 always; an upward swipe still
        // hides the bar so fixed bottom buttons are reachable, and a downward swipe brings it back.
        gesture.touch(MotionEvent.ACTION_DOWN, 500f, scrollY = 0, canScroll = false)
        gesture.touch(MotionEvent.ACTION_MOVE, 452f, scrollY = 0, canScroll = false)
        assertTrue(gesture.hidden)
        gesture.touch(MotionEvent.ACTION_UP, 452f, scrollY = 0, canScroll = false)
        gesture.touch(MotionEvent.ACTION_DOWN, 500f, scrollY = 0, canScroll = false)
        gesture.touch(MotionEvent.ACTION_MOVE, 522f, scrollY = 0, canScroll = false) // finger down 22px >= show threshold
        assertFalse(gesture.hidden)
    }

    @Test fun lockedAndMultiTouchShowAndReset() {
        val gesture = newGesture()
        gesture.touch(MotionEvent.ACTION_DOWN, 500f)
        gesture.touch(MotionEvent.ACTION_MOVE, 400f)
        assertTrue(gesture.hidden)
        gesture.touch(MotionEvent.ACTION_MOVE, 400f, locked = true)
        assertFalse(gesture.hidden)

        gesture.touch(MotionEvent.ACTION_DOWN, 500f)
        gesture.touch(MotionEvent.ACTION_MOVE, 470f)
        gesture.touch(MotionEvent.ACTION_MOVE, 440f, pointers = 2)
        // Pinch reset the accumulated distance and the last position, so 30px more is not enough.
        gesture.touch(MotionEvent.ACTION_MOVE, 410f)
        gesture.touch(MotionEvent.ACTION_MOVE, 380f)
        assertFalse(gesture.hidden)
    }

    @Test fun horizontalScrubWithVerticalDriftNeverFlipsChrome() {
        val gesture = newGesture()
        gesture.touch(MotionEvent.ACTION_DOWN, 500f)
        gesture.touch(MotionEvent.ACTION_MOVE, 440f, rawX = 300f)
        gesture.touch(MotionEvent.ACTION_MOVE, 240f, rawX = 301f)
        assertFalse(gesture.hidden)
        gesture.touch(MotionEvent.ACTION_UP, 240f)
        gesture.touch(MotionEvent.ACTION_DOWN, 500f)
        gesture.touch(MotionEvent.ACTION_MOVE, 440f)
        assertTrue(gesture.hidden)
        gesture.touch(MotionEvent.ACTION_UP, 440f)
        gesture.touch(MotionEvent.ACTION_DOWN, 300f)
        gesture.touch(MotionEvent.ACTION_MOVE, 340f, rawX = 10f)
        assertTrue(gesture.hidden)
    }

    @Test fun diagonalWaitsUntilDirectionIsClearAndStillCountsFirstMotion() {
        val gesture = newGesture()
        gesture.touch(MotionEvent.ACTION_DOWN, 500f)
        gesture.touch(MotionEvent.ACTION_MOVE, 498f, rawX = 113f)
        gesture.touch(MotionEvent.ACTION_MOVE, 450f, rawX = 151f)
        assertFalse(gesture.hidden)
        gesture.touch(MotionEvent.ACTION_MOVE, 435f, rawX = 151f)
        assertTrue(gesture.hidden)
    }

    @Test fun pinchCancellationAndWindowChangesRequireAnotherDown() {
        val gesture = newGesture()
        for (interrupt in 0..3) {
            gesture.touch(MotionEvent.ACTION_DOWN, 500f)
            gesture.touch(MotionEvent.ACTION_MOVE, 460f)
            when (interrupt) {
                0 -> gesture.touch(MotionEvent.ACTION_MOVE, 440f, pointers = 2)
                1 -> gesture.touch(MotionEvent.ACTION_CANCEL, 440f)
                2 -> gesture.reset()
                else -> gesture.show()
            }
            gesture.touch(MotionEvent.ACTION_MOVE, 400f)
            gesture.touch(MotionEvent.ACTION_MOVE, 200f)
            assertFalse(gesture.hidden)
        }
        gesture.touch(MotionEvent.ACTION_DOWN, 500f)
        gesture.touch(MotionEvent.ACTION_MOVE, 400f)
        assertTrue(gesture.hidden)
    }

    @Test fun pageTopCallbackKeepsTheNewDragAlive() {
        val gesture = newGesture()
        gesture.touch(MotionEvent.ACTION_DOWN, 500f, scrollY = 0)
        gesture.reachedTop()
        gesture.touch(MotionEvent.ACTION_MOVE, 490f, scrollY = 0)
        gesture.touch(MotionEvent.ACTION_MOVE, 440f, scrollY = 20)
        assertTrue(gesture.hidden)
    }

    @Test fun showClearsHiddenState() {
        val gesture = newGesture()
        gesture.touch(MotionEvent.ACTION_DOWN, 500f)
        gesture.touch(MotionEvent.ACTION_MOVE, 400f)
        assertTrue(gesture.hidden)
        gesture.show()
        assertFalse(gesture.hidden)
    }
}
