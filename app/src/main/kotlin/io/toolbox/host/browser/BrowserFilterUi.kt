package io.toolbox.host.browser

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalAccessibilityManager
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.toolbox.core.ui.component.*
import io.toolbox.core.ui.theme.ToolBoxThemeTokens
import kotlinx.coroutines.delay
import io.toolbox.core.ui.component.ToolBoxGlassIconButton

/** Kept outside the scrolling chrome: hiding the toolbar must not restart the notice timer. */
@Composable
internal fun BrowserFilterNoticeTimeout(
    notice: BrowserFilterController.Notice?,
    resumed: Boolean,
    onTimeout: (BrowserFilterController.Notice) -> Unit,
) {
    val accessibility = LocalAccessibilityManager.current
    val timeout by rememberUpdatedState(onTimeout)
    LaunchedEffect(notice, resumed, accessibility) {
        if (notice == null || !notice.autoDismiss || !resumed) return@LaunchedEffect
        val duration = accessibility?.calculateRecommendedTimeoutMillis(
            originalTimeoutMillis = 5_000L,
            containsText = true, containsIcons = true, containsControls = true,
        ) ?: 5_000L
        delay(duration)
        timeout(notice)
    }
}

@Composable
fun BrowserFilterControls(filters: BrowserFilterController, resumed: Boolean) {
    val state = filters.picker
    LaunchedEffect(state.active, resumed) {
        // Touch release requests an immediate read. Only keep a slow fallback for DOM changes.
        if (state.active && resumed) while (true) { filters.poll(); delay(1800) }
    }
    AnimatedVisibility(
        visible = state.active,
        enter = fadeIn(ToolBoxMotion.effects()) + slideInVertically(initialOffsetY = { it / 5 }),
        exit = fadeOut(ToolBoxMotion.effects()),
    ) {
        BrowserFilterPickerBar(
            state = state,
            saving = filters.saving,
            onShrink = { filters.adjust(-1) },
            onExpand = { filters.adjust(1) },
            onPreview = filters::preview,
            onSave = filters::savePicker,
            onClose = filters::stopPicker,
        )
    }
    if (!filters.sheet) filters.notice?.let { notice ->
        BrowserFilterNoticeBar(notice.message, filters.canUndo, filters::undoLast, filters::dismissNotice)
    }
}

@Composable
internal fun BrowserFilterPickerBar(
    state: BrowserFilterController.PickerState,
    saving: Boolean,
    onShrink: () -> Unit,
    onExpand: () -> Unit,
    onPreview: () -> Unit,
    onSave: () -> Unit,
    onClose: () -> Unit,
) {
    var showStatus by remember { mutableStateOf(false) }
    val status = when {
        state.preview -> "预览中 · 隐藏 ${state.count} 处"
        state.count == 0 -> "点击网页中的广告区域"
        else -> "已选择 · 匹配 ${state.count} 处"
    }
    Row(
        filterGlassModifier().testTag("browser_filter_picker"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        // Keep Save and Close visible even at large font scales. The other controls scroll
        // horizontally when needed, never wrap or squeeze their labels into a second line.
        Row(
            Modifier.weight(1f).horizontalScroll(rememberScrollState()),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            BrowserFilterAction(
                label = if (state.warning.isNotBlank()) "提示" else if (state.count == 0) "点选" else "${state.count}处",
                onClick = { showStatus = true },
                modifier = Modifier.semantics {
                    contentDescription = "选择状态"
                    stateDescription = listOf(status, state.warning).filter { it.isNotBlank() }.joinToString("。")
                    liveRegion = LiveRegionMode.Polite
                },
            )
            BrowserFilterAction("缩小", onShrink, enabled = state.canShrink && !state.preview && !saving)
            BrowserFilterAction("扩大", onExpand, enabled = state.canExpand && !state.preview && !saving)
            BrowserFilterAction(if (state.preview) "返回" else "预览", onPreview, enabled = state.count > 0 && !saving, primary = !state.preview)
        }
        BrowserFilterAction("保存", onSave, enabled = state.preview && state.count > 0 && !saving, primary = state.preview)
        ToolBoxGlassIconButton(ToolBoxIconKey.Close, "退出选择", onClose)
    }
    if (showStatus) {
        ToolBoxAlertDialog(
            title = status,
            message = state.warning.takeIf { it.isNotBlank() } ?: "点选广告后可缩小或扩大范围，预览确认后保存。",
            confirmLabel = "知道了",
            dismissLabel = null,
            onConfirm = { showStatus = false },
            onDismissRequest = { showStatus = false },
        )
    }
}

@Composable
private fun BrowserFilterAction(
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    primary: Boolean = false,
) {
    val tint by animateColorAsState(
        targetValue = if (primary && enabled) ToolBoxThemeTokens.colors.primary.copy(alpha = 0.15f)
            else androidx.compose.ui.graphics.Color.Transparent,
        animationSpec = ToolBoxMotion.effects(), label = "filter action",
    )
    val labelStyle = ToolBoxThemeTokens.textStyles.metadata
    val height = maxOf(44.dp, with(LocalDensity.current) { labelStyle.lineHeight.toDp() } + 12.dp)
    ToolBoxGlassCapsule(
        onClick = onClick,
        modifier = modifier.widthIn(min = 44.dp),
        surface = tint.compositeOver(toolBoxClearGlassFill()),
        enabled = enabled,
        height = height,
        contentPadding = PaddingValues(horizontal = 8.dp),
    ) {
        ToolBoxText(
            label,
            maxLines = 1,
            style = labelStyle.copy(
                color = if (enabled) ToolBoxThemeTokens.colors.primary else ToolBoxThemeTokens.disabledContent,
            ),
        )
    }
}

@Composable
internal fun BrowserFilterNoticeBar(message: String, canUndo: Boolean, onUndo: () -> Unit, onClose: () -> Unit) {
    Row(
        filterGlassModifier().testTag("browser_filter_notice").semantics { liveRegion = LiveRegionMode.Polite },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        ToolBoxText(message, Modifier.weight(1f).padding(horizontal = 8.dp),
            style = ToolBoxThemeTokens.textStyles.metadata, maxLines = 2, overflow = TextOverflow.Ellipsis)
        if (canUndo) BrowserFilterAction("撤销", onUndo)
        ToolBoxGlassIconButton(ToolBoxIconKey.Close, "关闭提示", onClose)
    }
}

@Composable
private fun filterGlassModifier(): Modifier = Modifier
    .fillMaxWidth()
    .padding(horizontal = 10.dp, vertical = 6.dp)
    // Reuse the browser's clear glass; don't capture or redraw the live WebView for blur.
    .toolBoxClearGlass(
        RoundedCornerShape(28.dp),
        // The panel floats over arbitrary web content; use the shared legible panel tint,
        // while its buttons keep their lighter glass wash.
        tint = ToolBoxThemeTokens.materials.overlayFill,
        shadowEnabled = false,
        solidEdge = ToolBoxThemeTokens.colors.textPrimary.copy(alpha = BrowserControlEdgeAlpha),
    )
    .padding(6.dp)

/** Keep undo above the scrolling rules, including after the transient message disappears. */
@Composable
internal fun BrowserFilterSheetFeedback(message: String?, canUndo: Boolean, onUndo: () -> Unit) {
    if (message == null && !canUndo) return
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 6.dp).heightIn(min = 44.dp)
            .semantics { liveRegion = LiveRegionMode.Polite },
        horizontalArrangement = Arrangement.End,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (message != null) {
            ToolBoxText(message, Modifier.weight(1f), style = ToolBoxThemeTokens.textStyles.metadata,
                maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        if (canUndo) ToolBoxTextButton("撤销上次操作", onUndo, outlined = false)
    }
}

@Composable
fun BrowserFilterSheet(filters: BrowserFilterController, canPick: Boolean) {
    if (!filters.sheet) return
    var screen by remember { mutableStateOf("home") }
    var editing by remember { mutableStateOf<BrowserFilterRule?>(null) }
    var resetConfirm by remember { mutableStateOf(false) }
    var expandedHosts by remember(screen, filters.site) {
        mutableStateOf(if (screen == "all" && filters.site.isNotBlank()) setOf(filters.site) else emptySet())
    }
    var expandedRules by remember(screen) { mutableStateOf(emptySet<String>()) }
    val state = filters.snapshot
    val site = filters.site
    var search by remember(screen, site) { mutableStateOf("") }
    val siteRules = remember(state.rules, site) { state.rules.filter { it.site == site } }
    val matchingRules = remember(state.rules, screen, site, search) {
        val rows = if (screen == "site") siteRules else state.rules
        val needle = search.trim()
        if (needle.isEmpty()) rows else rows.filter {
            it.site.contains(needle, ignoreCase = true) || it.value.contains(needle, ignoreCase = true)
        }
    }
    val ruleScroll = key(screen, site) { rememberLazyListState() }
    LaunchedEffect(search) {
        if (search.isNotBlank()) ruleScroll.scrollToItem(0)
    }
    val closeOrBack = {
        when {
            editing != null -> editing = null
            resetConfirm -> resetConfirm = false
            screen != "home" -> screen = "home"
            else -> filters.sheet = false
        }
    }
    ToolBoxActionSheet(
        title = "广告过滤",
        onDismissRequest = { filters.sheet = false },
        onBackRequest = closeOrBack,
    ) {
        Column(Modifier.heightIn(max = 620.dp)) {
            ToolBoxActionSheetHeader {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    if (screen != "home" || editing != null || resetConfirm) ToolBoxGlassIconButton(ToolBoxIconKey.Back, "返回过滤设置", closeOrBack)
                    ToolBoxText(if (editing != null) "编辑规则" else if (screen == "all") "全部自定义规则" else if (screen == "site") "此网站的规则" else "广告过滤",
                        Modifier.weight(1f), style = ToolBoxThemeTokens.textStyles.title)
                    ToolBoxGlassIconButton(ToolBoxIconKey.Close, "关闭广告过滤", { filters.sheet = false })
                }
            }
            if (editing == null && !resetConfirm) {
                BrowserFilterSheetFeedback(filters.notice?.message, filters.canUndo, filters::undoLast)
            }
            if (editing == null && !resetConfirm && screen != "home") {
                val allSites = screen == "all"
                val groups = remember(matchingRules, site, allSites) {
                    if (!allSites) listOf(site to matchingRules)
                    else matchingRules.groupBy { it.site }.toList().sortedWith(
                        compareByDescending<Pair<String, List<BrowserFilterRule>>> { it.first == site }
                            .thenBy { it.first }
                    )
                }
                val searching = search.isNotBlank()
                if (search.isNotEmpty() || (if (allSites) state.rules else siteRules).isNotEmpty()) {
                    ToolBoxSearchField(
                        search, { search = it.take(1024) }, "搜索域名或规则",
                        Modifier.padding(vertical = 6.dp).testTag("browser_filter_search"),
                        containerColor = ToolBoxThemeTokens.colors.surfaceMuted,
                    )
                }
                LazyColumn(
                    Modifier.weight(1f, fill = false).testTag("browser_filter_rules"),
                    state = ruleScroll, verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    item("add") {
                        ToolBoxTextButton("添加规则", { editing = BrowserFilterRule(site = site, value = "") },
                            Modifier.fillMaxWidth(), outlined = false)
                    }
                    if (matchingRules.isEmpty()) item("empty") {
                        if (searching) {
                            ToolBoxTextButton("没有匹配，清除搜索", { search = "" }, Modifier.fillMaxWidth(), outlined = false)
                        } else {
                            ToolBoxText("还没有自定义规则。可以返回网页点选广告位，也可以手动添加规则。")
                        }
                    }
                    groups.forEach { (host, rules) ->
                        val expanded = !allSites || searching || host in expandedHosts
                        if (rules.isNotEmpty()) item("host:$host", contentType = "host") {
                            if (allSites && !searching) {
                                FilterHostAccordionHeader(
                                    host, rules, expanded, current = host == site,
                                    onClick = {
                                        expandedHosts = if (expanded) expandedHosts - host else expandedHosts + host
                                    },
                                )
                            } else {
                                ToolBoxText(
                                    "$host · ${rules.size} 条",
                                    Modifier.padding(horizontal = 6.dp),
                                    maxLines = 1, overflow = TextOverflow.Ellipsis,
                                    style = ToolBoxThemeTokens.textStyles.title,
                                )
                            }
                        }
                        if (expanded) items(rules, key = { "rule:${it.id}" }, contentType = { "rule" }) { rule ->
                            Column(Modifier.animateItem(fadeInSpec = ToolBoxMotion.effects(),
                                placementSpec = ToolBoxMotion.ItemPlacement, fadeOutSpec = ToolBoxMotion.effects())) {
                                FilterCompactRule(
                                    rule = rule,
                                    filters = filters,
                                    expanded = rule.id in expandedRules,
                                    onToggleExpanded = {
                                        expandedRules = if (rule.id in expandedRules) expandedRules - rule.id else expandedRules + rule.id
                                    },
                                    onEdit = { editing = rule },
                                )
                            }
                        }
                    }
                    if (!allSites && !searching && siteRules.any { it.source == BrowserFilterSource.Picker }) item("reset") {
                        ToolBoxDestructiveButton("清除此网站的点选规则", { resetConfirm = true }, Modifier.fillMaxWidth())
                    }
                }
            } else Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp)) {
                when {
                    editing != null -> key(editing!!.id) { FilterEditor(editing!!, filters) { editing = null } }
                    resetConfirm -> {
                        ToolBoxText("清除此网站的点选规则？手动添加的规则会保留。")
                        ToolBoxPrimaryButton("清除点选规则", { filters.resetPicked(); resetConfirm = false }, Modifier.fillMaxWidth(), destructive = true)
                        ToolBoxSecondaryButton("取消", { resetConfirm = false }, Modifier.fillMaxWidth())
                    }
                    screen == "home" -> {
                        Column(
                            Modifier.fillMaxWidth()
                                .clip(io.toolbox.core.ui.component.toolBoxShape(ToolBoxThemeTokens.radii.card))
                                .background(ToolBoxThemeTokens.colors.surface)
                        ) {
                            ToolBoxSwitchSettingRow(
                                "广告过滤总开关",
                                state.enabled,
                                { value -> filters.change { it.copy(enabled = value) } },
                                modifier = Modifier.padding(horizontal = 12.dp),
                                summary = if (state.enabled) "已开启 · 本页已拦截 ${filters.blockedCount} 次请求" else "已关闭",
                            )
                        }

                        FilterSectionLabel("当前网站")
                        Column(
                            Modifier.fillMaxWidth()
                                .clip(io.toolbox.core.ui.component.toolBoxShape(ToolBoxThemeTokens.radii.card))
                                .background(ToolBoxThemeTokens.colors.surface)
                        ) {
                            ToolBoxSwitchSettingRow(
                                "对此网站启用",
                                site !in state.exceptions,
                                { enabled ->
                                    filters.change {
                                        it.copy(exceptions = if (enabled) it.exceptions - site else it.exceptions + site)
                                    }
                                },
                                modifier = Modifier.padding(horizontal = 12.dp),
                                summary = when {
                                    site.isEmpty() -> "当前页面不可用"
                                    !state.enabled -> "总开关已关闭 · $site"
                                    site in state.exceptions -> "已暂停 · $site"
                                    else -> "$site · ${siteRules.count { it.enabled }} 条规则启用"
                                },
                                enabled = state.enabled && site.isNotEmpty(),
                            )
                        }

                        FilterSectionLabel("规则与拦截")
                        Column(
                            Modifier.fillMaxWidth()
                                .clip(io.toolbox.core.ui.component.toolBoxShape(ToolBoxThemeTokens.radii.card))
                                .background(ToolBoxThemeTokens.colors.surface)
                        ) {
                            ToolBoxSettingRow(
                                "此网站的规则",
                                modifier = Modifier.padding(horizontal = 12.dp),
                                summary = "${siteRules.size} 条自定义规则 · 点选与手动添加",
                                onClick = { screen = "site" },
                            )
                            ToolBoxSettingRow(
                                "全部自定义规则",
                                modifier = Modifier.padding(horizontal = 12.dp),
                                summary = "${state.rules.size} 条 · 按网站管理",
                                onClick = { screen = "all" },
                            )
                            ToolBoxSwitchSettingRow(
                                "基础广告请求拦截",
                                state.builtIn,
                                { value -> filters.change { it.copy(builtIn = value) } },
                                modifier = Modifier.padding(horizontal = 12.dp),
                                summary = "${BrowserFilterSnapshot.builtInRuleCount} 条内置域名规则，含其子域名",
                                enabled = state.enabled,
                            )
                        }
                    }
                }
                Spacer(Modifier.height(8.dp))
            }
            if (screen == "home" && editing == null && !resetConfirm) {
                ToolBoxPrimaryButton(
                    label = when {
                        !state.enabled -> "请先开启广告过滤"
                        site in state.exceptions -> "请先启用此网站"
                        !canPick || site.isBlank() -> "等待网页就绪"
                        else -> "选择广告位"
                    },
                    onClick = filters::startPicker,
                    modifier = Modifier.fillMaxWidth(),
                    enabled = canPick && state.active(site),
                )
            }
        }
    }
}

@Composable
private fun FilterHostAccordionHeader(
    host: String,
    rules: List<BrowserFilterRule>,
    expanded: Boolean,
    current: Boolean,
    onClick: () -> Unit,
) {
    val enabledCount = remember(rules) { rules.count { it.enabled } }
    val chevron = animateFloatAsState(
        if (expanded) 90f else 0f, animationSpec = ToolBoxMotion.spatial(), label = "filter group",
    )
    Row(
        Modifier.fillMaxWidth().clip(io.toolbox.core.ui.component.toolBoxShape(ToolBoxThemeTokens.radii.button))
            .background(ToolBoxThemeTokens.colors.surfaceMuted)
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            ToolBoxText(
                if (current) "$host · 当前网站" else host,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                style = ToolBoxThemeTokens.textStyles.title,
            )
            Spacer(Modifier.height(3.dp))
            ToolBoxText(
                "${rules.size} 条规则 · $enabledCount 条启用",
                style = ToolBoxThemeTokens.textStyles.metadata.copy(color = ToolBoxThemeTokens.colors.textSecondary),
            )
        }
        ToolBoxIcon(
            ToolBoxIconKey.ChevronRight,
            if (expanded) "收起 $host" else "展开 $host",
            modifier = Modifier.size(20.dp).graphicsLayer { rotationZ = chevron.value },
        )
    }
}

@Composable
private fun FilterCompactRule(
    rule: BrowserFilterRule,
    filters: BrowserFilterController,
    expanded: Boolean,
    onToggleExpanded: () -> Unit,
    onEdit: () -> Unit,
) {
    val kind = if (rule.kind == BrowserFilterKind.Cosmetic) "隐藏区域" else "拦截请求域名"
    val source = if (rule.source == BrowserFilterSource.Picker) "点选生成" else "手动添加"
    val status = if (rule.enabled) "已启用" else "已停用"
    val compactValue = if (rule.value.length > 54) rule.value.take(54) + "…" else rule.value

    Column(
        Modifier.fillMaxWidth().clip(io.toolbox.core.ui.component.toolBoxShape(ToolBoxThemeTokens.radii.control))
            .background(ToolBoxThemeTokens.colors.surfaceMuted)
    ) {
        ToolBoxSettingRow(
            title = kind,
            summary = "$status · $source · $compactValue",
            onClick = onToggleExpanded,
        )
        AnimatedVisibility(expanded, enter = ToolBoxMotion.ExpandIn, exit = ToolBoxMotion.CollapseOut) {
            Column {
                ToolBoxGroupDivider(startPadding = 14.dp, endPadding = 14.dp)
                ToolBoxSwitchSettingRow(
                    "启用此规则",
                    rule.enabled,
                    { enabled ->
                        filters.change { state ->
                            state.copy(rules = state.rules.map { if (it.id == rule.id) it.copy(enabled = enabled) else it })
                        }
                    },
                    summary = rule.value,
                )
                Row(Modifier.padding(horizontal = 8.dp, vertical = 4.dp)) {
                    ToolBoxTextButton("编辑", onEdit, Modifier.weight(1f), outlined = false)
                    ToolBoxTextButton("删除", { filters.delete(rule) }, Modifier.weight(1f), outlined = false)
                }
            }
        }
    }
}

@Composable
private fun FilterSectionLabel(text: String) {
    ToolBoxText(
        text,
        Modifier.padding(start = 8.dp, top = 6.dp, bottom = 2.dp),
        style = ToolBoxThemeTokens.textStyles.metadata.copy(color = ToolBoxThemeTokens.colors.textSecondary),
    )
}

@Composable
private fun FilterEditor(rule: BrowserFilterRule, filters: BrowserFilterController, done: () -> Unit) {
    var site by remember { mutableStateOf(rule.site) }
    var value by remember { mutableStateOf(rule.value) }
    var kind by remember { mutableStateOf(rule.kind) }
    var failure by remember { mutableStateOf<String?>(null) }
    var saving by remember { mutableStateOf(false) }
    FilterField("生效网站域名（不含 https://）", site, { site = it; failure = null })
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        ToolBoxTextButton("隐藏区域", { kind = BrowserFilterKind.Cosmetic }, Modifier.weight(1f), outlined = kind != BrowserFilterKind.Cosmetic)
        ToolBoxTextButton("请求域名", { kind = BrowserFilterKind.NetworkHost }, Modifier.weight(1f), outlined = kind != BrowserFilterKind.NetworkHost)
    }
    FilterField(if (kind == BrowserFilterKind.Cosmetic) "CSS 选择器，如 .ad-banner" else "广告请求域名，如 ads.example.com", value, { value = it; failure = null })
    ToolBoxText(if (kind == BrowserFilterKind.Cosmetic) "仅支持标准 CSS 选择器。当前网站会检查语法和影响范围；其他网站的规则需访问后验证。"
        else "仅在指定网站拦截此域名及其子域名的资源请求，不拦截主页面。",
        style = ToolBoxThemeTokens.textStyles.metadata.copy(color = ToolBoxThemeTokens.colors.textSecondary))
    failure?.let { ToolBoxText(it, style = ToolBoxThemeTokens.textStyles.metadata.copy(color = ToolBoxThemeTokens.colors.danger)) }
    ToolBoxTextButton(if (saving) "正在保存…" else "保存规则", {
        saving = true
        filters.save(rule.copy(site = site, value = value, kind = kind)) { message ->
            saving = false
            if (message == null) done() else failure = message
        }
    }, Modifier.fillMaxWidth(), enabled = !saving && site.isNotBlank() && value.isNotBlank(), outlined = false)
    ToolBoxSecondaryButton("取消", done, Modifier.fillMaxWidth())
}

@Composable
private fun FilterField(label: String, value: String, change: (String) -> Unit) {
    Column(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
        ToolBoxText(label, style = ToolBoxThemeTokens.textStyles.metadata.copy(color = ToolBoxThemeTokens.colors.textSecondary))
        Spacer(Modifier.height(6.dp))
        BasicTextField(value, { change(it.take(1024)) },
            Modifier.fillMaxWidth().heightIn(min = 48.dp).clip(io.toolbox.core.ui.component.toolBoxShape(ToolBoxThemeTokens.radii.control))
                .background(ToolBoxThemeTokens.colors.surfaceMuted).padding(12.dp).semantics { contentDescription = label },
            textStyle = ToolBoxThemeTokens.textStyles.body.copy(color = ToolBoxThemeTokens.colors.textPrimary),
            cursorBrush = SolidColor(ToolBoxThemeTokens.colors.primary), maxLines = 4)
    }
}
