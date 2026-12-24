package io.toolbox.host.navigation

import androidx.activity.BackEventCompat
import androidx.activity.ComponentActivity
import androidx.compose.animation.core.Animatable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.test.click
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performTouchInput
import io.toolbox.core.ui.theme.ToolBoxTheme
import io.toolbox.host.catalog.CatalogTool
import io.toolbox.host.catalog.CatalogUiState
import io.toolbox.host.ui.ToolDetailScreen
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36])
class ToolDetailBackTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val route = ToolDetailRoute("io.toolbox.nextflux")
    private val shown = mutableStateOf(true)
    private val top = mutableStateOf(true)
    private val progress = Animatable(1f)
    private lateinit var scope: CoroutineScope
    private lateinit var back: () -> Unit
    private var pops = 0

    private fun open() {
        val tool = CatalogTool(route.toolId, "NextFlux", 1, "1.0.0", 1000, null)
        val state = CatalogUiState(isLoaded = true, tools = listOf(tool))
        compose.setContent {
            ToolBoxTheme(reduceTransparency = true) {
                scope = rememberCoroutineScope()
                if (shown.value) RetainedSecondaryPage(
                    route, progress, coveredBy = null, isTop = top.value, hiddenByRuntime = false,
                    popIfTop = {
                        if (top.value) {
                            pops++
                            shown.value = false
                        }
                        top.value
                    },
                ) { requestBack, ready ->
                    back = requestBack
                    LaunchedEffect(Unit) { ready() }
                    ToolDetailScreen(route.toolId, state, {}, requestBack, {}, {})
                }
            }
        }
        compose.waitForIdle()
    }

    @Test fun detailArrowReturnsAfterCancelledGesture() {
        open()
        compose.runOnUiThread {
            val dispatcher = compose.activity.onBackPressedDispatcher
            dispatcher.dispatchOnBackStarted(BackEventCompat(0f, 0f, 0f, BackEventCompat.EDGE_LEFT))
            dispatcher.dispatchOnBackProgressed(BackEventCompat(80f, 0f, 0.5f, BackEventCompat.EDGE_LEFT))
            dispatcher.dispatchOnBackCancelled()
        }
        compose.waitForIdle()
        assertEquals(0, pops)
        compose.onNodeWithContentDescription("返回").performTouchInput { click(center) }
        compose.waitForIdle()
        assertEquals(1, pops)
    }

    @Test fun interruptedExitAndDoubleTapStillPopOnlyOnce() {
        open()
        compose.mainClock.autoAdvance = false
        compose.runOnUiThread { back(); back() }
        compose.mainClock.advanceTimeBy(96)
        compose.runOnUiThread {
            assertTrue(progress.value > 0f && progress.value < 1f)
            scope.launch { progress.snapTo(0f) }
        }
        compose.mainClock.autoAdvance = true
        compose.waitForIdle()
        assertEquals(1, pops)
    }

    @Test fun coveredExitDoesNotPopTheNewPageAndSystemBackStillWorksOnReturn() {
        open()
        compose.runOnUiThread { back(); top.value = false }
        compose.waitForIdle()
        assertEquals(0, pops)
        assertEquals(0f, progress.value, 0.001f)
        compose.runOnIdle { top.value = true }
        compose.waitForIdle()
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.waitForIdle()
        assertEquals(1, pops)
    }
}
