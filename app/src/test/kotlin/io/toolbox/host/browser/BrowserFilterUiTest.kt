package io.toolbox.host.browser

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.AccessibilityManager
import androidx.compose.ui.platform.LocalAccessibilityManager
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import io.toolbox.core.ui.theme.ToolBoxTheme
import io.toolbox.core.ui.theme.ToolBoxThemeMode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w360dp-h800dp-mdpi")
class BrowserFilterUiTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private var picker by mutableStateOf(BrowserFilterController.PickerState(
        active = true, count = 1, canShrink = true, canExpand = true,
    ))
    private var saving by mutableStateOf(false)
    private var saveCount = 0
    private var closeCount = 0
    private var notice by mutableStateOf<BrowserFilterController.Notice?>(null)
    private var resumed by mutableStateOf(true)

    @Test
    fun narrowPickerKeepsOneRowAndRequiresPreviewBeforeSave() {
        showPicker()
        compose.onNodeWithText("高级编辑").assertDoesNotExist()
        compose.onNodeWithContentDescription("收起操作条").assertDoesNotExist()
        compose.onNodeWithText("保存").assertIsDisplayed().assertIsNotEnabled()
        compose.onNodeWithText("预览").performScrollTo().performClick()
        compose.onNodeWithText("缩小").assertIsNotEnabled()
        compose.onNodeWithText("扩大").assertIsNotEnabled()
        compose.onNodeWithText("保存").assertIsDisplayed().assertIsEnabled().performClick()
        compose.runOnIdle { assertEquals(1, saveCount) }

        val save = compose.onNodeWithText("保存").fetchSemanticsNode().boundsInRoot
        listOf("缩小", "扩大", "返回").forEach { label ->
            val action = compose.onNodeWithText(label).performScrollTo().assertIsDisplayed()
            assertEquals(save.center.y, action.fetchSemanticsNode().boundsInRoot.center.y, 1f)
        }
        compose.runOnIdle { saving = true }
        compose.onNodeWithText("保存").assertIsNotEnabled()
        compose.onNodeWithContentDescription("退出选择").assertIsDisplayed().performClick()
        compose.runOnIdle { assertEquals(1, closeCount) }
    }

    @Test
    fun largeTextScrollsActionsWithoutClippingLabelsOrHidingSaveAndClose() {
        showPicker(fontScale = 2f, dark = true)
        listOf("缩小", "扩大", "预览").forEach { label ->
            val action = compose.onNodeWithText(label).performScrollTo().assertIsDisplayed()
            val layouts = mutableListOf<TextLayoutResult>()
            action.performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(layouts) }
            val layout = layouts.single()
            val inkWidth = layout.getLineRight(0) - layout.getLineLeft(0)
            // Match the existing screenshot suite: allow pixel rounding, but no dropped glyphs,
            // wrapping or cropped line height. hasVisualOverflow also flags fractional rounding.
            assertTrue("$label: lines=${layout.lineCount}, ink=$inkWidth, size=${layout.size}, height=${layout.multiParagraph.height}",
                layout.lineCount == 1 && layout.getLineEnd(0, visibleEnd = true) == label.length &&
                    !layout.isLineEllipsized(0) && inkWidth <= layout.size.width + 2f &&
                    layout.multiParagraph.height <= layout.size.height + 2f)
            compose.onNodeWithText("保存").assertIsDisplayed()
            compose.onNodeWithContentDescription("退出选择").assertIsDisplayed()
        }
    }

    @Test
    fun selectionWarningRemainsAvailableWithoutAdvancedEditing() {
        picker = picker.copy(warning = "此规则依赖页面位置，网站改版后可能需要重选。")
        showPicker()
        compose.onNodeWithContentDescription("选择状态").performClick()
        compose.onNodeWithText(picker.warning).assertIsDisplayed()
        compose.onNodeWithText("高级编辑").assertDoesNotExist()
        compose.onNodeWithText("知道了").performClick()
        compose.onNodeWithText(picker.warning).assertDoesNotExist()
    }

    @Test
    fun sheetKeepsUndoWhenTheNoticeTimesOut() {
        notice = BrowserFilterController.Notice("规则已删除")
        var available by mutableStateOf(true)
        compose.setContent {
            CompositionLocalProvider(LocalAccessibilityManager provides null) {
                ToolBoxTheme(reduceTransparency = true) {
                    BrowserFilterNoticeTimeout(notice, true) { notice = null }
                    BrowserFilterSheetFeedback(notice?.message, available) { available = false }
                }
            }
        }
        compose.waitForIdle()
        compose.mainClock.autoAdvance = false
        compose.onNodeWithText("规则已删除").assertIsDisplayed()
        compose.mainClock.advanceTimeBy(5_100)
        compose.onNodeWithText("规则已删除").assertDoesNotExist()
        compose.mainClock.autoAdvance = true
        compose.onNodeWithText("撤销上次操作").assertIsDisplayed().performClick()
        compose.onNodeWithText("撤销上次操作").assertDoesNotExist()
    }

    @Test
    fun repeatedSuccessGetsItsOwnFullUndoWindow() {
        val first = BrowserFilterController.Notice("已对此网站生效")
        notice = first
        showTimeout()
        compose.mainClock.advanceTimeBy(3_000)
        val second = BrowserFilterController.Notice(first.message)
        updateNoticeState { notice = second }
        compose.mainClock.advanceTimeBy(3_000)
        compose.runOnIdle { assertSame(second, notice) }
        compose.mainClock.advanceTimeBy(2_100)
        compose.runOnIdle { assertNull(notice) }
    }

    @Test
    fun backgroundingPausesNoticeExpiryAndErrorsRemainUntilDismissed() {
        val success = BrowserFilterController.Notice("已对此网站生效")
        notice = success
        showTimeout()
        compose.mainClock.advanceTimeBy(2_000)
        updateNoticeState { resumed = false }
        compose.mainClock.advanceTimeBy(20_000)
        compose.runOnIdle { assertSame(success, notice) }
        updateNoticeState { resumed = true }
        compose.mainClock.advanceTimeBy(5_100)
        compose.runOnIdle { assertNull(notice) }
        val failure = BrowserFilterController.Notice("页面未响应，请稍后重试。", autoDismiss = false)
        updateNoticeState { notice = failure }
        compose.mainClock.advanceTimeBy(30_000)
        compose.runOnIdle { assertSame(failure, notice) }
    }

    @Test
    fun expiryRespectsAccessibilityTimeToTakeAction() {
        notice = BrowserFilterController.Notice("已对此网站生效")
        showTimeout(object : AccessibilityManager {
            override fun calculateRecommendedTimeoutMillis(
                originalTimeoutMillis: Long,
                containsIcons: Boolean,
                containsText: Boolean,
                containsControls: Boolean,
            ): Long {
                assertTrue(containsText && containsControls)
                return 12_000L
            }
        })
        compose.mainClock.advanceTimeBy(6_000)
        compose.runOnIdle { assertTrue(notice != null) }
        compose.mainClock.advanceTimeBy(6_100)
        compose.runOnIdle { assertNull(notice) }
    }

    private fun showPicker(fontScale: Float = 1f, dark: Boolean = false) {
        compose.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale)) {
                ToolBoxTheme(mode = if (dark) ToolBoxThemeMode.Dark else ToolBoxThemeMode.Light, reduceTransparency = true) {
                    Box(Modifier.width(320.dp)) {
                        BrowserFilterPickerBar(
                            picker, saving,
                            onShrink = {}, onExpand = {},
                            onPreview = { picker = picker.copy(preview = !picker.preview) },
                            onSave = { saveCount++ }, onClose = { closeCount++ },
                        )
                    }
                }
            }
        }
    }

    private fun showTimeout(accessibility: AccessibilityManager? = null) {
        compose.setContent {
            CompositionLocalProvider(LocalAccessibilityManager provides accessibility) {
                BrowserFilterNoticeTimeout(notice, resumed) { shown ->
                    if (notice === shown) notice = null
                }
            }
        }
        compose.waitForIdle()
        compose.mainClock.autoAdvance = false
    }

    private fun updateNoticeState(update: () -> Unit) {
        // Apply the state change and its LaunchedEffect before advancing a long interval.
        // With autoAdvance disabled, runOnIdle alone leaves recomposition queued.
        compose.mainClock.autoAdvance = true
        compose.runOnIdle(update)
        compose.waitForIdle()
        compose.mainClock.autoAdvance = false
    }
}
