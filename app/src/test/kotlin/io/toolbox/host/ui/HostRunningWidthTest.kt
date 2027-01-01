package io.toolbox.host.ui

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertExists
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.dp
import io.toolbox.core.ui.theme.ToolBoxTheme
import io.toolbox.host.catalog.CatalogTool
import io.toolbox.host.catalog.RunningToolsUiState
import io.toolbox.host.runtime.RuntimeBackgroundSessionUi
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Width matrix for the home "正在运行" row: no clipping, overlap or overflow at 320/420/720/1040dp. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w320dp-h900dp-mdpi")
class HostRunningWidthTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val now = 1_760_000_000_000L
    private val tool = CatalogTool(
        "io.toolbox.nextflux", "NextFlux 阅读器", 12, "1.4.2", 1_200_000, now, now,
    )
    private val sessions = listOf(
        RuntimeBackgroundSessionUi("single", "io.toolbox.nextflux", "NextFlux 阅读器", now, 12,
            statusText = "20:16 已同步 · 新增 13 条 · 未读 25206 条"),
        RuntimeBackgroundSessionUi("second", "io.toolbox.healthrecords", "健康记录与用药提醒", now, 7,
            statusText = "专注中 · 剩余 18 分钟"),
    )

    private fun render(sessionList: List<RuntimeBackgroundSessionUi>) {
        compose.setContent {
            ToolBoxTheme {
                Box(Modifier.fillMaxSize().padding(horizontal = 16.dp)) {
                    CatalogRunningToolsContent(
                        state = RunningToolsUiState(sessions = sessionList),
                        tools = listOf(tool),
                        onOpen = {}, onRequestStop = {}, onCancelStop = {}, onConfirmStop = {}, onDismissFeedback = {},
                    )
                }
            }
        }
        compose.waitForIdle()
    }

    private fun assertSingleCard(expectedWidth: Float, widthLabel: String) {
        render(listOf(sessions[0]))
        val root = compose.onRoot().getBoundsInRoot()
        val card = compose.onNodeWithTag("catalog-running-single", useUnmergedTree = true).getBoundsInRoot()
        assertEquals("$widthLabel card should fill available width", expectedWidth, (card.right - card.left).value, 1.5f)
        assertTrue("$widthLabel card must stay inside root", card.left >= root.left && card.right <= root.right + 1.0.dp)
        compose.onNodeWithTag("catalog-running-tools", useUnmergedTree = true).assertExists()
    }

    @Test fun singleRunningCardFills320() = assertSingleCard(288f, "320dp")

    @Config(sdk = [36], qualifiers = "w420dp-h900dp-mdpi")
    @Test fun singleRunningCardFills420() = assertSingleCard(388f, "420dp")

    @Config(sdk = [36], qualifiers = "w720dp-h900dp-mdpi")
    @Test fun singleRunningCardFills720() = assertSingleCard(688f, "720dp")

    @Config(sdk = [36], qualifiers = "w1040dp-h900dp-mdpi")
    @Test fun singleRunningCardFills1040() = assertSingleCard(1008f, "1040dp")

    @Config(sdk = [36], qualifiers = "w720dp-h900dp-mdpi")
    @Test fun twoRunningCardsShare720WithoutOverflow() {
        render(sessions)
        val root = compose.onRoot().getBoundsInRoot()
        val first = compose.onNodeWithTag("catalog-running-single", useUnmergedTree = true).getBoundsInRoot()
        val second = compose.onNodeWithTag("catalog-running-second", useUnmergedTree = true).getBoundsInRoot()
        assertEquals(340f, (first.right - first.left).value, 1.5f)
        assertEquals(340f, (second.right - second.left).value, 1.5f)
        assertTrue("cards must not overlap", first.right <= second.left + 0.5.dp)
        assertTrue("second card must stay inside root", second.right <= root.right + 1.0.dp)
    }

    @Config(sdk = [36], qualifiers = "w1040dp-h900dp-mdpi")
    @Test fun twoRunningCardsShare1040WithoutOverflow() {
        render(sessions)
        val root = compose.onRoot().getBoundsInRoot()
        val first = compose.onNodeWithTag("catalog-running-single", useUnmergedTree = true).getBoundsInRoot()
        val second = compose.onNodeWithTag("catalog-running-second", useUnmergedTree = true).getBoundsInRoot()
        assertEquals(500f, (first.right - first.left).value, 1.5f)
        assertEquals(500f, (second.right - second.left).value, 1.5f)
        assertTrue("cards must not overlap", first.right <= second.left + 0.5.dp)
        assertTrue("second card must stay inside root", second.right <= root.right + 1.0.dp)
    }
}
