package io.toolbox.host.screenshots

import androidx.compose.foundation.background
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.printToString
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.RoborazziOptions
import com.github.takahirom.roborazzi.captureScreenRoboImage
import io.toolbox.core.data.BackgroundOperation
import io.toolbox.core.data.BackgroundTask
import io.toolbox.core.data.CatalogGroup
import io.toolbox.core.data.CatalogLayout
import io.toolbox.core.data.TaskState
import io.toolbox.core.ui.component.ToolBoxModalDialog
import io.toolbox.core.ui.component.toolBoxOpenDesignCanvas
import io.toolbox.core.ui.theme.ToolBoxTheme
import io.toolbox.core.ui.theme.ToolBoxThemeMode
import io.toolbox.core.ui.theme.ToolBoxThemeTokens
import io.toolbox.host.background.BackgroundSafeguardsContent
import io.toolbox.host.background.BackgroundSystemState
import io.toolbox.host.background.BackgroundTasksContent
import io.toolbox.host.background.TaskCenterState
import io.toolbox.host.background.taskCenterRows
import io.toolbox.core.data.SessionHistory
import io.toolbox.host.background.BackgroundTasksPageModel
import io.toolbox.host.background.LiveNotificationSupportState
import io.toolbox.host.browser.BrowserBottomBar
import io.toolbox.host.browser.BrowserFilterController
import io.toolbox.host.browser.BrowserInteractionState
import io.toolbox.host.browser.BrowserPublicSuffix
import io.toolbox.host.browser.BrowserScreenActions
import io.toolbox.host.browser.BrowserUiState
import io.toolbox.host.browser.BrowserUserAgentMode
import io.toolbox.host.catalog.CatalogAction
import io.toolbox.host.catalog.CatalogTool
import io.toolbox.host.catalog.CatalogUiState
import io.toolbox.host.catalog.RunningToolsUiState
import io.toolbox.host.catalog.withCatalogTools
import io.toolbox.host.importflow.ImportUiState
import io.toolbox.host.permissions.PermissionCenterContent
import io.toolbox.host.permissions.PermissionCenterUiState
import io.toolbox.host.permissions.PermissionItem
import io.toolbox.host.permissions.PermissionLoadState
import io.toolbox.host.runtime.RuntimeBackgroundSessionUi
import io.toolbox.host.settings.SettingsContent
import io.toolbox.host.settings.SettingsUiState
import io.toolbox.host.ui.AppText
import io.toolbox.host.ui.CatalogGroupFolderOverlay
import io.toolbox.host.ui.CatalogRunningToolsContent
import io.toolbox.host.ui.MainDestination
import io.toolbox.host.ui.PrimaryScreen
import io.toolbox.host.ui.RuntimeIndeterminateBar
import io.toolbox.host.ui.RuntimeShellPreviewContent
import io.toolbox.host.ui.ToolManagerContent
import io.toolbox.host.update.AppPackage
import io.toolbox.host.update.ChannelFeed
import io.toolbox.host.update.InstalledBuild
import io.toolbox.host.update.ReleaseAsset
import io.toolbox.host.update.ToolPackage
import io.toolbox.host.update.ToolRowState
import io.toolbox.host.update.ToolUpdateRow
import io.toolbox.host.update.UpdateChannel
import io.toolbox.host.update.UpdateContent
import io.toolbox.host.update.UpdateUiState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import androidx.compose.foundation.layout.Row
import androidx.compose.ui.Alignment
import io.toolbox.core.ui.component.ToolBoxPrimaryButton
import io.toolbox.core.ui.component.ToolBoxSecondaryButton
import io.toolbox.core.ui.component.ToolBoxText
import io.toolbox.core.ui.component.ToolBoxTextButton
import io.toolbox.core.ui.component.ToolBoxDestructiveButton
import io.toolbox.core.ui.component.ToolBoxGlassIconButton
import io.toolbox.core.ui.component.ToolBoxIconKey
import io.toolbox.core.ui.component.ToolBoxGlassActivity
import io.toolbox.core.ui.component.ToolBoxNavigationBar
import io.toolbox.core.ui.component.ToolBoxNavigationItem
import io.toolbox.core.ui.component.rememberToolBoxGlassState
import io.toolbox.core.ui.component.toolBoxBackdropSource
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.onAllNodesWithTag

/**
 * Renders the main host screens on a narrow phone (320dp) at normal and the largest font size,
 * saves PNGs for review, and fails when text is clipped without an ellipsis or squeezed into a
 * sliver (one or two characters per line). Run with `-Ptoolbox.screenshots=true`.
 */
@OptIn(ExperimentalRoborazziApi::class)
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w320dp-h2400dp-xxhdpi")
class LayoutScreenshotTest(private val fontScale: Float) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "font{0}")
        fun scales() = listOf(arrayOf<Any>(1f), arrayOf<Any>(2f))
    }

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val outputDir = File(System.getProperty("toolbox.screenshots.dir") ?: "build/screenshots")
    private val now = 1_760_000_000_000L
    private val pixelCopy = RoborazziOptions(captureType = RoborazziOptions.CaptureType.Screenshot())

    @Before fun setFontScale() {
        RuntimeEnvironment.setFontScale(fontScale)
        // As BrowserActivity does in the :browser process, so the browser capsule shows the shortened host.
        BrowserPublicSuffix.load(RuntimeEnvironment.getApplication())
    }

    private fun render(name: String, dialog: Boolean = false, interact: () -> Unit = {}, content: @Composable () -> Unit) {
        compose.setContent { ToolBoxTheme { content() } }
        compose.waitForIdle()
        interact()
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(2_000)
        compose.waitForIdle()
        val file = File(outputDir, "${name}_font${fontScale}.png")
        // Screenshot capture goes through PixelCopy, so RenderNode layers (animateItem, glass) draw too.
        if (dialog) captureScreenRoboImage(file.path, roborazziOptions = pixelCopy)
        else compose.onRoot().captureRoboImage(file.path, roborazziOptions = pixelCopy)
        assertTextFits(name)
    }

    /** Fails with the semantics tree when sample content never made it on screen. */
    private fun assertShows(vararg texts: String) {
        texts.forEach { text ->
            val found = compose.onAllNodes(hasText(text), useUnmergedTree = true).fetchSemanticsNodes(atLeastOneRootRequired = false)
            assertTrue("\"$text\" is not on screen:\n" + compose.onAllNodes(isRoot()).fetchSemanticsNodes().joinToString("\n") { root ->
                compose.onNode(hasTestTagOrRoot(root.id)).printToString(maxDepth = 40)
            }, found.isNotEmpty())
        }
    }

    private fun hasTestTagOrRoot(id: Int) = SemanticsMatcher("id $id") { it.id == id }

    private fun assertTextFits(name: String) {
        val nodes = compose.onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsActions.GetTextLayoutResult), useUnmergedTree = true)
            .fetchSemanticsNodes(atLeastOneRootRequired = false)
        val problems = nodes.mapNotNull { node -> node.layoutProblem() }
        assertTrue("$name @${fontScale}x has text layout problems:\n" + problems.joinToString("\n"), problems.isEmpty())
    }

    private fun SemanticsNode.layoutProblem(): String? {
        val results = mutableListOf<TextLayoutResult>()
        config.getOrNull(SemanticsActions.GetTextLayoutResult)?.action?.invoke(results)
        val layout = results.firstOrNull() ?: return null
        val text = config.getOrNull(SemanticsProperties.Text)?.joinToString { it.text } ?: layout.layoutInput.text.text
        if (text.isBlank()) return null
        val fontPx = with(layout.layoutInput.density) { layout.layoutInput.style.fontSize.toPx() }
        // Text hidden without an ellipsis: lines dropped by maxLines/height, or a line wider than its box.
        val last = layout.lineCount - 1
        val inkWidth = (0..last).maxOf { layout.getLineRight(it) - layout.getLineLeft(it) }
        val widerThanBox = inkWidth > layout.size.width + 2f
        val hidden = widerThanBox || layout.getLineEnd(last, visibleEnd = false) < layout.layoutInput.text.length
        val cut = hidden && !layout.isLineEllipsized(last) && layout.layoutInput.overflow != TextOverflow.Ellipsis
        // A label narrower than ~2.5 glyphs that still wraps is the "one character per line" failure.
        val squeezed = layout.lineCount > 1 && fontPx > 0 && layout.size.width < fontPx * 2.5f
        return when {
            cut -> "clipped: \"$text\" (box ${layout.size.width}x${layout.size.height}px, text ${inkWidth.toInt()}px, ${layout.lineCount} lines)"
            squeezed -> "squeezed: \"$text\" (${layout.size.width}px wide, ${layout.lineCount} lines)"
            else -> null
        }
    }

    // ---- Fixtures ----

    private val tools = listOf(
        CatalogTool("io.toolbox.nextflux", "NextFlux 阅读器", 12, "1.4.2", 1_200_000, now - 60_000, now - 9_000_000),
        CatalogTool("io.toolbox.healthrecords", "健康记录与用药提醒", 7, "0.9.0", 800_000, now - 120_000, now - 8_000_000),
        CatalogTool("io.toolbox.calculator", "计算器", 3, "2.0.0", 90_000, now - 300_000, now - 7_000_000),
        CatalogTool("io.toolbox.qrcode", "二维码扫描", 2, "1.1.0", 150_000, null, now - 6_000_000),
        CatalogTool("io.toolbox.unitconvert", "单位换算", 4, "1.3.0", 70_000, null, now - 5_000_000),
        CatalogTool("io.toolbox.timer", "番茄钟专注计时", 5, "1.0.5", 60_000, now - 900_000, now - 4_000_000),
        CatalogTool("io.toolbox.notes", "快速笔记", 6, "3.2.1", 210_000, null, now - 3_000_000),
    )
    private val groups = listOf(
        CatalogGroup("g-work", "工作效率", listOf("io.toolbox.calculator", "io.toolbox.timer", "io.toolbox.notes", "io.toolbox.unitconvert"), color = "blue"),
        CatalogGroup("g-life", "生活", listOf("io.toolbox.healthrecords", "io.toolbox.qrcode"), color = "orange"),
        CatalogGroup("g-all", "全部常备工具", tools.map { it.toolId }, color = "green"),
        CatalogGroup("g-empty", "空分组", emptyList()),
    )
    private val catalog = CatalogUiState(
        isLoaded = true,
        layout = CatalogLayout(favorites = listOf("io.toolbox.nextflux", "io.toolbox.healthrecords", "io.toolbox.calculator"), groups = groups),
    ).withCatalogTools(tools)

    private val sessions = listOf(
        RuntimeBackgroundSessionUi("s1", "io.toolbox.timer", "番茄钟专注计时", now - 600_000, 11, statusText = "专注中 · 剩余 18 分钟"),
        RuntimeBackgroundSessionUi("s2", "io.toolbox.nextflux", "NextFlux 阅读器", now - 1_800_000, 12,
            activityPrimaryText = "08:53 已同步 · 新增 12 条", activitySecondaryText = "未读 102 条", activityUpdatedAt = now),
    )

    // ---- Screens ----

    @Composable private fun Primary(destination: MainDestination) {
        val home = rememberLazyListState()
        PrimaryScreen(destination, {}, destination.label, onImport = {}, onOrganize = {}, onCreateGroup = {}) { page, padding, _ ->
            if (page == MainDestination.Settings) {
                SettingsContent(SettingsUiState(loaded = true), padding, {}, {}, {}, {})
            } else {
                ToolManagerContent(
                    state = catalog, importState = ImportUiState(), listState = home, contentPadding = padding,
                    onAction = {}, onImport = {}, onInstallExamples = {}, onDismissImport = {}, onOpenDetails = {},
                    home = page == MainDestination.Home,
                )
            }
        }
    }

    // The catalog lists render on their own: inside the pager, Robolectric draws only the first
    // items of the home and tools pages, while the real app (and these lists alone) draw them all.
    @Composable private fun Catalog(home: Boolean) {
        ToolManagerContent(
            state = catalog, importState = ImportUiState(), listState = rememberLazyListState(),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp),
            onAction = {}, onImport = {}, onInstallExamples = {}, onDismissImport = {}, onOpenDetails = {}, home = home,
        )
    }

    @Test fun home() {
        render("home") { Catalog(home = true) }
        assertShows("NextFlux 阅读器", "工作效率")
    }

    @Test fun homeRunningStatusAndLastLaunch() {
        var launched: String? = null
        var stopped: String? = null
        val sync = sessions[1].copy(
            activityPrimaryText = "11:34 已同步 · 新增 12 条",
            activitySecondaryText = "未读 102 条",
            activityUpdatedAt = now,
        )
        render("home_running") {
            ToolManagerContent(
                state = catalog, importState = ImportUiState(), listState = rememberLazyListState(),
                contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp),
                onAction = { if (it is CatalogAction.RequestRuntimeLaunch) launched = it.toolId },
                onImport = {}, onInstallExamples = {}, onDismissImport = {}, onOpenDetails = {}, home = true,
                runningTools = {
                    CatalogRunningToolsContent(
                        RunningToolsUiState(sessions = listOf(sync, sessions.first())), tools,
                        onOpen = { launched = it }, onRequestStop = { stopped = it },
                        onCancelStop = {}, onConfirmStop = {}, onDismissFeedback = {},
                    )
                },
            )
        }
        assertShows("11:34 已同步 · 新增 12 条", "未读 102 条")
        compose.onNodeWithTag("home_recent").performClick()
        assertEquals(sync.toolId, launched)
        launched = null
        compose.onNodeWithContentDescription("停止NextFlux 阅读器后台运行").performClick()
        assertEquals(sync.sessionId, stopped)
        assertEquals(null, launched)
    }

    @Test fun allTools() {
        render("tools") { Catalog(home = false) }
        assertShows("番茄钟专注计时")
    }

    /** A glass sheet over a page: the panel blurs a copy of the page instead of covering it. */
    @Test fun sortSheet() = render("sort_sheet", dialog = true, interact = ::openSort) { SheetBackdropPage() }

    /** Reduce Transparency keeps the opaque panel. */
    @Test fun sortSheetOpaque() = render("sort_sheet_opaque", dialog = true, interact = ::openSort) {
        ToolBoxTheme(reduceTransparency = true) { SheetBackdropPage() }
    }

    /** Phone height: the tool list sits right behind the sheet's liquid glass. */
    @Config(qualifiers = "w320dp-h800dp-xxhdpi")
    @Test fun sortSheetPhone() = render("sort_sheet_phone", dialog = true, interact = ::openSort) { SheetBackdropPage() }

    /** A confirmation dialog is the same glass sheet. */
    @Config(qualifiers = "w320dp-h800dp-xxhdpi")
    @Test fun modalDialogPhone() = render("modal_dialog_phone", dialog = true) {
        SheetBackdropPage()
        ToolBoxModalDialog(onDismissRequest = {}, title = "删除工具") {
            AppText("删除「番茄钟专注计时」？它的数据也会一起删除。")
        }
    }

    /** Every button role as iOS 26 glass, over the page canvas: rim highlight, tint, soft shadow. */
    @Config(qualifiers = "w320dp-h800dp-xxhdpi")
    @Test fun glassButtonsPhone() = render("glass_buttons_phone") { GlassButtons() }

    @Config(qualifiers = "w320dp-h800dp-xxhdpi")
    @Test fun glassButtonsPhoneDark() = render("glass_buttons_phone_dark") {
        ToolBoxTheme(mode = ToolBoxThemeMode.Dark) { GlassButtons() }
    }

    @Composable private fun GlassButtons() {
        Column(
            Modifier.fillMaxSize().toolBoxOpenDesignCanvas().statusBarsPadding().padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            ToolBoxPrimaryButton("安装", {}, Modifier.fillMaxWidth())
            ToolBoxSecondaryButton("取消", {}, Modifier.fillMaxWidth())
            ToolBoxTextButton("重试", {}, Modifier.fillMaxWidth())
            ToolBoxDestructiveButton("停止后台运行", {}, Modifier.fillMaxWidth())
            ToolBoxPrimaryButton("确认删除", {}, Modifier.fillMaxWidth(), destructive = true)
            ToolBoxPrimaryButton("安装", {}, Modifier.fillMaxWidth(), enabled = false)
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                ToolBoxGlassIconButton(ToolBoxIconKey.Back, "返回", {})
                ToolBoxGlassIconButton(ToolBoxIconKey.Close, "关闭", {})
                ToolBoxPrimaryButton("完成", {}, compact = true)
            }
        }
    }

    private fun openSort() {
        compose.onAllNodes(hasText("排序 · ", substring = true)).onFirst().performClick()
    }

    /** The tool list sits at the bottom so the sheet covers rows, not empty canvas. */
    @Composable private fun SheetBackdropPage() {
        Column(Modifier.fillMaxSize()) {
            Spacer(Modifier.weight(1f))
            Box(Modifier.fillMaxWidth().height(760.dp)) { Catalog(home = false) }
        }
    }

    /**
     * The tab bar while live glass is paused (opening or leaving a tool) must keep the live bar's
     * geometry: only the material may change, so the tabs sit in exactly the same places.
     */
    @Test fun tabBarStandIn() {
        render("tab_bar_standin") { TabBars() }
        // Kyant also lays the tabs out a second time, invisibly, for the lens's accent copy: same bounds.
        fun bounds(tag: String) = compose.onAllNodesWithTag(tag, useUnmergedTree = true).onFirst().getBoundsInRoot()
        val live = (0..2).map { bounds("live-$it") }
        val standIn = (0..2).map { bounds("standin-$it") }
        // Each tab is measured from the top of its own bar, so a shift of every tab inside one bar fails too.
        val liveBar = bounds("live-bar")
        val standInBar = bounds("standin-bar")
        assertEquals("bar height", (liveBar.bottom - liveBar.top).value, (standInBar.bottom - standInBar.top).value, 0.5f)
        live.zip(standIn).forEachIndexed { index, (a, b) ->
            assertEquals("tab $index left", a.left.value, b.left.value, 0.5f)
            assertEquals("tab $index width", (a.right - a.left).value, (b.right - b.left).value, 0.5f)
            assertEquals("tab $index height", (a.bottom - a.top).value, (b.bottom - b.top).value, 0.5f)
            assertEquals("tab $index top", (a.top - liveBar.top).value, (b.top - standInBar.top).value, 0.5f)
        }
    }

    @Composable private fun TabBars() {
        val glass = rememberToolBoxGlassState()
        fun items(prefix: String) = listOf(
            ToolBoxNavigationItem("home", "首页", ToolBoxIconKey.Folder, "$prefix-0"),
            ToolBoxNavigationItem("tools", "全部工具", ToolBoxIconKey.Tools, "$prefix-1"),
            ToolBoxNavigationItem("settings", "设置", ToolBoxIconKey.Settings, "$prefix-2"),
        )
        Box(Modifier.fillMaxSize()) {
            Column(Modifier.fillMaxSize().toolBoxBackdropSource(glass)) {
                repeat(12) { AppText("NextFlux 阅读器 · 工作效率 · 健康记录与用药提醒 $it") }
            }
            Column(Modifier.fillMaxWidth().align(Alignment.TopCenter)) {
                Spacer(Modifier.height(24.dp))
                ToolBoxGlassActivity(active = true) {
                    ToolBoxNavigationBar(items("live"), "tools", {}, Modifier.testTag("live-bar"), glassState = glass)
                }
                Spacer(Modifier.height(24.dp))
                ToolBoxGlassActivity(active = false) {
                    ToolBoxNavigationBar(items("standin"), "tools", {}, Modifier.testTag("standin-bar"), glassState = glass)
                }
            }
        }
    }

    @Test fun settings() = render("settings") { Primary(MainDestination.Settings) }

    @Test fun groupFolder() = render("group_folder", dialog = true) { GroupFolderOverHome() }

    /** Phone height, so the home grid sits right behind the group's title and panel. */
    @Config(qualifiers = "w320dp-h800dp-xxhdpi")
    @Test fun groupFolderPhone() = render("group_folder_phone", dialog = true) { GroupFolderOverHome() }

    @Config(qualifiers = "w320dp-h800dp-xxhdpi")
    @Test fun groupFolderPhoneDark() = render("group_folder_phone_dark", dialog = true) {
        ToolBoxTheme(mode = ToolBoxThemeMode.Dark) { GroupFolderOverHome() }
    }

    @Composable private fun GroupFolderOverHome() {
        // The page canvas, as in the app: the dark home is black, not the light test window.
        Box(Modifier.fillMaxSize().toolBoxOpenDesignCanvas()) { Catalog(home = true) }
        CatalogGroupFolderOverlay(groups[0], tools.filter { it.toolId in groups[0].members }, editing = false, {}, {}, {}, {})
    }

    private val busyInBanner = hasAnyAncestor(hasTestTag("update_check_feedback")) and
        SemanticsMatcher.expectValue(SemanticsProperties.ProgressBarRangeInfo, ProgressBarRangeInfo.Indeterminate)

    @Test fun softwareUpdate() {
        render("update") { SoftwareUpdate() }
        compose.onNode(busyInBanner, useUnmergedTree = true).assertDoesNotExist()
    }

    @Test fun softwareUpdateCheckingKeepsCachedFeed() {
        // Compose cancels infinite transitions at creation while autoAdvance is true.
        // Freeze before mounting so the test actually observes two different animation frames.
        compose.mainClock.autoAdvance = false
        try {
            render("update_checking") { SoftwareUpdate(loading = true) }
            assertShows("正在检查更新…")
            val indicator = compose.onNode(busyInBanner, useUnmergedTree = true)
            val icon = indicator.getBoundsInRoot()
            val label = compose.onNode(hasText("正在检查更新…"), useUnmergedTree = true).getBoundsInRoot()
            assertEquals("refresh indicator and label centers",
                (label.top + label.bottom).value / 2, (icon.top + icon.bottom).value / 2, 1f)
            val bounds = indicator.fetchSemanticsNode().boundsInRoot
            val first = File(outputDir, "update_checking_font${fontScale}.png")
            compose.mainClock.advanceTimeBy(208)
            compose.waitForIdle()
            val next = File(outputDir, "update_checking_next_font${fontScale}.png")
            compose.onRoot().captureRoboImage(next.path, roborazziOptions = pixelCopy)
            // Check only the leading icon. The toolbar has its own spinner.
            fun glyph(frame: File): IntArray {
                val image = checkNotNull(android.graphics.BitmapFactory.decodeFile(frame.path))
                val width = bounds.width.toInt()
                val height = bounds.height.toInt()
                val pixels = IntArray(width * height)
                image.getPixels(pixels, 0, width, bounds.left.toInt(), bounds.top.toInt(), width, height)
                image.recycle()
                return pixels
            }
            assertFalse("Refresh icon stayed static", glyph(first).contentEquals(glyph(next)))
        } finally {
            compose.mainClock.autoAdvance = true
        }
        val refresh = compose.onNodeWithTag("update_refresh").assertIsNotEnabled().fetchSemanticsNode()
        assertEquals("正在检查更新", refresh.config.getOrNull(SemanticsProperties.StateDescription))
        assertEquals(ProgressBarRangeInfo.Indeterminate, refresh.config.getOrNull(SemanticsProperties.ProgressBarRangeInfo))
        compose.onNodeWithTag("update_page").performScrollToNode(hasText("最新测试版"))
        assertShows("最新测试版", "有新版本")
    }

    @Composable private fun SoftwareUpdate(loading: Boolean = false) {
        val asset = ReleaseAsset("toolbox-v0.8.32-dev.apk", "https://example.invalid/a.apk", 12_000_000, null)
        val tool = { slug: String -> ToolPackage(slug, "1.4.3", asset.copy(name = "$slug-v1.4.3.tbx")) }
        UpdateContent(
            state = UpdateUiState(
                installed = InstalledBuild("0.8.32", 65, 18_412_345_678),
                channel = UpdateChannel.TEST,
                loading = loading,
                completedChecks = 1,
                lastCheckedAt = now,
                feed = ChannelFeed(
                    UpdateChannel.TEST,
                    AppPackage("0.8.33", 66, "95bfa0f", 18_419_876_543, "2026-10-13T16:49:00Z", "修正首页分组弹层透明", asset),
                    listOf(tool("nextflux"), tool("health-records"), tool("calculator")),
                ),
                tools = listOf(
                    ToolUpdateRow(tool("nextflux"), "io.toolbox.nextflux", "NextFlux 阅读器", "1.4.2", ToolRowState.UPDATE),
                    ToolUpdateRow(tool("health-records"), "io.toolbox.healthrecords", "健康记录与用药提醒", "1.4.3", ToolRowState.CURRENT),
                    ToolUpdateRow(tool("calculator"), null, "计算器", null, ToolRowState.NOT_INSTALLED),
                ),
            ),
            canInstallApk = true, onBack = {}, onRefresh = {}, onSelectChannel = {}, onInstallApp = {}, onGrantInstall = {},
            onInstallTool = {}, onUpdateAll = {}, onCheckOnLaunchChange = {}, onDismissMessage = {},
        )
    }

    private val history = TaskCenterState(taskCenterRows(
        history = listOf(
            SessionHistory("io.toolbox.nextflux", "NextFlux 阅读器", now, now - 3_600_000, null, null),
            SessionHistory("watch", "GitHub 构建守望", now - 600_000, now - 120_000, null, null),
            SessionHistory("timer", "定时提醒", null, null, now - 900_000, null),
        ),
        scheduled = emptyList(),
        estimates = listOf("io.toolbox.nextflux" to now + 1_800_000),
    ))

    @Test fun backgroundSafeguards() = render("background_safeguards") {
        BackgroundSafeguardsContent(
            history = history,
            settings = SettingsUiState(loaded = true),
            runningState = RunningToolsUiState(sessions = sessions),
            systemState = BackgroundSystemState(notificationsAllowed = true, backgroundLocationAllowed = false, exactAlarmsAllowed = false, ignoresBatteryOptimizations = false),
            focusState = LiveNotificationSupportState(3, hyperOsSupported = true, hyperOsPermissionReported = false, androidLiveAvailable = true, androidLiveAllowed = false),
            onBack = {}, onSetBackgroundEnabled = {}, onStopSession = {}, onStopAll = {}, onCancelStop = {}, onConfirmStop = {},
            onDismissFeedback = {}, onOpenNotifications = {}, onOpenBackgroundLocation = {}, onOpenExactAlarms = {},
            onOpenBatteryOptimization = {}, onOpenHyperOsAutoStart = {}, onOpenHyperOsBatteryPolicy = {},
        )
    }

    @Test fun backgroundTasks() = render("background_tasks") {
        val task = { id: String, tool: String, periodic: Boolean, state: TaskState ->
            BackgroundTask(id, tool, 1, "sync-$id", BackgroundOperation.HTTP_GET, "{}", periodic, if (periodic) 15 else null, state, now - 3_600_000, now - 60_000, now + 600_000, 0)
        }
        BackgroundTasksContent(
            history = TaskCenterState(history.rows.take(1)),
            page = BackgroundTasksPageModel(
                tasks = listOf(
                    task("t1", "io.toolbox.nextflux", true, TaskState.QUEUED),
                    task("t2", "io.toolbox.healthrecords", false, TaskState.RUNNING),
                    task("t3", "io.toolbox.timer", false, TaskState.COMPLETED),
                ),
                runtimeSessions = sessions,
            ),
            message = null, cancellingTaskId = null, stoppingSessionId = null, onBack = {},
            resultFor = { null }, onStopSession = {}, onCancelTask = {},
        )
    }

    @Test fun permissions() = render("permissions") {
        PermissionCenterContent(
            state = PermissionCenterUiState(
                toolName = "健康记录与用药提醒",
                loadState = PermissionLoadState.Ready,
                items = listOf(
                    PermissionItem("notifications", "通知", "提醒你按时用药和复诊", true, listOf("android.permission.POST_NOTIFICATIONS")),
                    PermissionItem("camera", "相机", "扫描药盒上的条形码", false, listOf("android.permission.CAMERA")),
                    PermissionItem("location", "位置", "记录就诊医院的位置", false, listOf("android.permission.ACCESS_FINE_LOCATION")),
                    PermissionItem("network", "网络", "同步健康数据到你自己的服务器", true, emptyList()),
                    PermissionItem("storage", "存储", "导出 PDF 报告", true, emptyList()),
                ),
            ),
            onBack = {}, onSetEnabled = { _, _ -> }, onOpenSystemSettings = {}, exactAlarmsAllowed = false,
        )
    }

    @Test fun reducedMotionKeepsIndeterminateProgressVisible() {
        render("runtime_still") {
            RuntimeIndeterminateBar(Modifier.fillMaxWidth().testTag("still_bar"), motionEnabled = false)
        }
        val node = compose.onNodeWithTag("still_bar").fetchSemanticsNode()
        assertEquals(ProgressBarRangeInfo.Indeterminate, node.config.getOrNull(SemanticsProperties.ProgressBarRangeInfo))
        val bounds = node.boundsInRoot
        val file = File(outputDir, "runtime_still_font${fontScale}.png")
        val image = checkNotNull(android.graphics.BitmapFactory.decodeFile(file.path))
        try {
            val y = bounds.center.y.toInt()
            val track = image.getPixel((bounds.left + bounds.width * 0.15f).toInt(), y)
            val center = image.getPixel(bounds.center.x.toInt(), y)
            assertTrue("Still frame lost the accent segment", center != track)
            assertEquals(track, image.getPixel((bounds.left + bounds.width * 0.85f).toInt(), y))
        } finally {
            image.recycle()
        }
    }

    @Test fun runtimePage() = render("runtime") { RuntimeShellPreviewContent("健康记录与用药提醒") }

    @Test fun browserBars() = render("browser", interact = ::assertWholeDomainShown) { BrowserBars() }

    @Test fun browserGlassLight() = render("browser_glass_light") { BrowserGlassMatrix(dark = false) }

    @Test fun browserGlassDark() = render("browser_glass_dark") { BrowserGlassMatrix(dark = true) }

    /**
     * Without live glass, over a page the colour of the controls' fill (the hard case): the solid
     * controls and the close button's hairline.
     */
    @Test fun browserBarsOpaque() = render("browser_opaque") {
        ToolBoxTheme(reduceTransparency = true) { OpaqueBrowserBars() }
    }

    @Test fun browserBarsOpaqueDark() = render("browser_opaque_dark") {
        ToolBoxTheme(mode = ToolBoxThemeMode.Dark, reduceTransparency = true) { OpaqueBrowserBars() }
    }

    @Composable private fun OpaqueBrowserBars() {
        Box(Modifier.fillMaxSize().background(ToolBoxThemeTokens.colors.surface)) { BrowserBars() }
    }

    /** The clear-glass toolbar over white, black and coloured pages in both themes. */
    @Composable private fun BrowserGlassMatrix(dark: Boolean) {
        ToolBoxTheme(mode = if (dark) ToolBoxThemeMode.Dark else ToolBoxThemeMode.Light) {
            val context = LocalContext.current
            val scope = rememberCoroutineScope()
            val state = androidx.compose.runtime.remember {
                BrowserUiState().apply {
                    address = "https://www.heiliao.com/article/2026/10/13/liquid-glass"
                    title = "Liquid Glass"
                    canBack = true
                }
            }
            val filters = androidx.compose.runtime.remember { BrowserFilterController(context, scope) }
            Column(Modifier.fillMaxSize()) {
                GlassPagePanel("白底页面", Color(0xFF1C1C1E), Modifier.background(Color.White), state, filters)
                GlassPagePanel("黑底页面", Color.White, Modifier.background(Color(0xFF0B0B0F)), state, filters)
                GlassPagePanel(
                    "彩色页面",
                    Color.White,
                    Modifier.background(Brush.linearGradient(listOf(Color(0xFF0F766E), Color(0xFF2563EB), Color(0xFFDB2777)))),
                    state,
                    filters,
                )
            }
        }
    }

    @Composable
    private fun ColumnScope.GlassPagePanel(
        label: String,
        labelColor: Color,
        background: Modifier,
        state: BrowserUiState,
        filters: BrowserFilterController,
    ) {
        Box(Modifier.fillMaxWidth().weight(1f).then(background)) {
            ToolBoxText(
                label,
                Modifier.padding(16.dp),
                style = ToolBoxThemeTokens.textStyles.title.copy(color = labelColor),
            )
            Column(Modifier.align(Alignment.BottomCenter).fillMaxWidth().navigationBarsPadding()) {
                BrowserBottomBar(state, filters, NoBrowserActions)
            }
        }
    }

    @Composable private fun BrowserBars() {
        val context = LocalContext.current
        val scope = rememberCoroutineScope()
        val state = androidx.compose.runtime.remember {
            BrowserUiState().apply {
                address = "https://news.example.com/articles/2026/10/13/liquid-glass"
                title = "Liquid Glass"
                canBack = true
            }
        }
        val filters = androidx.compose.runtime.remember { BrowserFilterController(context, scope) }
        Column(Modifier.fillMaxSize(), verticalArrangement = Arrangement.Bottom) {
            Box(Modifier.navigationBarsPadding()) { BrowserBottomBar(state, filters, NoBrowserActions) }
        }
    }

    /** DES-21: at 320dp, at both font scales, the capsule shows the whole registrable domain. */
    private fun assertWholeDomainShown() {
        val node = compose.onNodeWithTag("browser_address_host", useUnmergedTree = true).fetchSemanticsNode()
        val layouts = mutableListOf<TextLayoutResult>()
        node.config[SemanticsActions.GetTextLayoutResult].action?.invoke(layouts)
        val layout = layouts.single()
        assertEquals("example.com", layout.layoutInput.text.text)
        assertFalse("domain is cut at font $fontScale", layout.isLineEllipsized(0) || layout.hasVisualOverflow)
    }

    /** A long domain may still be cut, but never below the 10dp floor; certificate and mixed-content warnings are gone. */
    @Test fun browserLongDomainStaysAboveFloor() {
        val state = BrowserUiState().apply { address = "https://www.bankofamerica.com/login" }
        compose.setContent {
            val context = LocalContext.current
            val scope = rememberCoroutineScope()
            val filters = androidx.compose.runtime.remember { BrowserFilterController(context, scope) }
            ToolBoxTheme { BrowserBottomBar(state, filters, NoBrowserActions) }
        }
        fun check(label: String, warning: String?) {
            compose.waitForIdle()
            val node = compose.onNodeWithTag("browser_address_host", useUnmergedTree = true).fetchSemanticsNode()
            val layouts = mutableListOf<TextLayoutResult>()
            node.config[SemanticsActions.GetTextLayoutResult].action?.invoke(layouts)
            val layout = layouts.single()
            assertEquals("bankofamerica.com", layout.layoutInput.text.text)
            val size = with(compose.density) { layout.layoutInput.style.fontSize.toDp() }
            assertTrue("$label @${fontScale}x: domain shrank to $size, below the 10dp floor", size >= 9.9.dp)
            if (warning != null) compose.onNodeWithContentDescription(warning, useUnmergedTree = true).assertExists()
        }
        check("https", null)
        state.address = "http://www.bankofamerica.com/login"
        check("http", "HTTP 页面")
        state.address = "https://www.bankofamerica.com/login"
        state.certificateBypassed = true
        check("certificate bypassed", null)
        state.certificateBypassed = false
        state.mixedContent = true
        check("mixed content", null)
        state.mixedContent = false
        // Unresponsive: the status keeps its own capped width and the domain gets the rest of the row.
        state.interaction = BrowserInteractionState(unresponsive = true)
        check("unresponsive", null)
        val status = compose.onNodeWithTag("browser_address_status", useUnmergedTree = true).fetchSemanticsNode()
        val host = compose.onNodeWithTag("browser_address_host", useUnmergedTree = true).fetchSemanticsNode()
        with(compose.density) {
            val statusWidth = status.size.width.toDp()
            val hostWidth = host.size.width.toDp()
            assertTrue("unresponsive @${fontScale}x: status is $statusWidth wide", statusWidth <= 44.5.dp)
            assertTrue("unresponsive @${fontScale}x: domain squeezed to $hostWidth", hostWidth >= 30.dp)
        }
    }

    private object NoBrowserActions : BrowserScreenActions {
        override fun close() = Unit
        override fun reload() = Unit
        override fun performLoadAction() = Unit
        override fun traverseHistory(forward: Boolean) = Unit
        override fun share() = Unit
        override fun openSystemBrowser() = Unit
        override fun copyAddress() = Unit
        override fun startMediaDiagnostics() = Unit
        override fun copyMediaDiagnostics() = Unit
        override fun changeUserAgentMode(mode: BrowserUserAgentMode) = Unit
        override fun clearWebsiteData() = Unit
        override fun restartUnresponsivePage() = Unit
        override fun applySystemBarAppearance(light: Boolean) = Unit
    }
}
