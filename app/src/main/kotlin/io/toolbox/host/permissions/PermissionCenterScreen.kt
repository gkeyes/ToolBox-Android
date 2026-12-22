package io.toolbox.host.permissions

import android.app.AlarmManager
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.Alignment
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.toolbox.core.ui.component.ToolBoxAppScaffold
import io.toolbox.core.ui.component.ToolBoxGroupDivider
import io.toolbox.core.ui.component.ToolBoxGroupedSurface
import io.toolbox.core.ui.component.ToolBoxPrimaryButton
import io.toolbox.core.ui.component.ToolBoxSecondaryButton
import io.toolbox.core.ui.component.ToolBoxTextButton
import top.yukonga.miuix.kmp.overlay.OverlayDialog
import io.toolbox.core.ui.component.ToolBoxSwitchSettingRow
import io.toolbox.host.settings.SettingsIconTint
import io.toolbox.host.settings.SettingsRowSeparator
import io.toolbox.host.settings.SettingsSwitchRow
import io.toolbox.core.ui.component.ToolBoxTopBar
import io.toolbox.core.ui.component.rememberToolBoxGlassState
import io.toolbox.core.ui.component.toolBoxBackdropSource
import io.toolbox.core.ui.component.ToolBoxIconKey
import io.toolbox.core.ui.theme.ToolBoxThemeTokens
import io.toolbox.core.ui.component.toolBoxEntrance
import io.toolbox.core.ui.component.ToolBoxModalDialog
import io.toolbox.host.ui.AppText
import io.toolbox.host.ui.HostTestTags
import io.toolbox.host.ui.SurfaceCard
import io.toolbox.host.ui.CatalogStatusState
import io.toolbox.host.ui.ContentSectionHeader

@Composable
internal fun PermissionCenterScreen(
    viewModel: PermissionCenterViewModel,
    onBack: () -> Unit,
    onReady: () -> Unit = {},
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val alarmManager = remember(context) { context.getSystemService(AlarmManager::class.java) }
    var exactAlarmsAllowed by remember { mutableStateOf(runCatching { alarmManager?.canScheduleExactAlarms() == true }.getOrDefault(false)) }
    // Stored grants alone stay ON after the user revokes the Android permission in system settings.
    var systemGranted by remember { mutableStateOf<(String) -> Boolean>({ true }) }
    val refreshSystemGranted = {
        systemGranted = { permission -> context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED }
    }
    DisposableEffect(lifecycleOwner, alarmManager) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                exactAlarmsAllowed = runCatching { alarmManager?.canScheduleExactAlarms() == true }.getOrDefault(false)
                refreshSystemGranted()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    var pendingRequestId by rememberSaveable { mutableStateOf("") }
    var pendingExactAlarmRequestId by rememberSaveable { mutableStateOf("") }
    val exactAlarmLauncher = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        exactAlarmsAllowed = runCatching { alarmManager?.canScheduleExactAlarms() == true }.getOrDefault(false)
        if (pendingExactAlarmRequestId.isNotEmpty()) {
            viewModel.systemPermissionResult(pendingExactAlarmRequestId, mapOf(EXACT_ALARM_PERMISSION to exactAlarmsAllowed))
            pendingExactAlarmRequestId = ""
        }
    }
    val openExactAlarmSettings: () -> Unit = {
        val opened = try {
            if (alarmManager == null) {
                false
            } else {
                val intent = Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM)
                    .setData(Uri.fromParts("package", context.packageName, null))
                val availableIntent = if (intent.resolveActivity(context.packageManager) != null) intent else {
                    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
                        .setData(Uri.fromParts("package", context.packageName, null))
                }
                exactAlarmLauncher.launch(availableIntent)
                true
            }
        } catch (_: android.content.ActivityNotFoundException) {
            false
        } catch (_: SecurityException) {
            false
        }
        if (!opened) {
            viewModel.systemPermissionLaunchFailed(pendingExactAlarmRequestId)
            pendingExactAlarmRequestId = ""
        }
    }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { results ->
        viewModel.systemPermissionResult(pendingRequestId, results)
        pendingRequestId = ""
        refreshSystemGranted()
    }
    // Android 11+ denies background location outright unless foreground location is granted first.
    val foregroundLocationLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { results ->
        if (results.values.any { it }) {
            launcher.launch(arrayOf(BACKGROUND_LOCATION_PERMISSION))
        } else {
            viewModel.systemPermissionResult(pendingRequestId, mapOf(BACKGROUND_LOCATION_PERMISSION to false))
            pendingRequestId = ""
            refreshSystemGranted()
        }
    }
    LaunchedEffect(viewModel) {
        viewModel.requests.collect { request ->
            if (pendingRequestId.isNotEmpty() || pendingExactAlarmRequestId.isNotEmpty()) {
                viewModel.systemPermissionResult(request.id, emptyMap())
                return@collect
            }
            if (request.capability == "alarms") {
                exactAlarmsAllowed = runCatching { alarmManager?.canScheduleExactAlarms() == true }.getOrDefault(false)
                if (exactAlarmsAllowed) {
                    viewModel.systemPermissionResult(request.id, mapOf(EXACT_ALARM_PERMISSION to true))
                } else {
                    pendingExactAlarmRequestId = request.id
                    openExactAlarmSettings()
                }
            } else {
                pendingRequestId = request.id
                val needsForeground = request.capability == "location.background" &&
                    FOREGROUND_LOCATION_PERMISSIONS.none { context.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }
                if (needsForeground) foregroundLocationLauncher.launch(FOREGROUND_LOCATION_PERMISSIONS)
                else launcher.launch(request.permissions.toTypedArray())
            }
        }
    }
    LaunchedEffect(state.loaded, state.message) {
        if (state.loaded || state.message != null) onReady()
    }
    PermissionCenterContent(
        state = state,
        onBack = onBack,
        onSetEnabled = viewModel::setEnabled,
        onRetryCleanup = viewModel::retryCleanup,
        exactAlarmsAllowed = exactAlarmsAllowed,
        systemGranted = systemGranted,
        onOpenExactAlarmSettings = openExactAlarmSettings,
        onOpenSystemSettings = {
            context.startActivity(
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).setData(
                    Uri.fromParts("package", context.packageName, null),
                ),
            )
        },
    )
}

@Composable
internal fun PermissionCenterContent(
    state: PermissionCenterUiState,
    onBack: () -> Unit,
    onSetEnabled: (String, Boolean) -> Unit,
    onOpenSystemSettings: () -> Unit,
    exactAlarmsAllowed: Boolean = true,
    systemGranted: (String) -> Boolean = { true },
    onOpenExactAlarmSettings: () -> Unit = {},
    onRetryCleanup: (String) -> Unit = {},
) {
    val entrance = io.toolbox.core.ui.component.rememberToolBoxEntrance("permission-center")
    val permissionGroups = remember(state.items) { state.items.permissionGroups() }
    var confirmSecureWipe by remember { mutableStateOf(false) }
    LaunchedEffect(state.loadState) {
        if (state.loadState != PermissionLoadState.Ready) confirmSecureWipe = false
    }
    if (confirmSecureWipe) {
        ToolBoxModalDialog(onDismissRequest = { confirmSecureWipe = false }, title = "关闭并清除安全存储？") {
            io.toolbox.host.ui.HostConfirmationContent(
                title = "关闭并清除安全存储？",
                summary = "将删除此工具保存的密钥、令牌等安全数据，重新开启也无法恢复。普通工具数据不受影响。",
                confirmLabel = "关闭并清除",
                onConfirm = { confirmSecureWipe = false; onSetEnabled("storage.secure", false) },
                onCancel = { confirmSecureWipe = false },
                destructive = true,
            )
        }
    }
    io.toolbox.host.ui.DetailScreen(
        title = "工具权限",
        subtitle = state.toolName.takeUnless { it == "权限" }.orEmpty(),
        onBack = onBack,
    ) { padding ->
        Box(Modifier.fillMaxSize()) {
            LazyColumn(
                state = io.toolbox.host.ui.rememberTitleBoundListState(),
                modifier = Modifier
                    .widthIn(max = ToolBoxThemeTokens.sizes.detailContentMaxWidth)
                    .fillMaxWidth()
                    .fillMaxHeight()
                    .align(Alignment.TopCenter),
                contentPadding = PaddingValues(
                    start = ToolBoxThemeTokens.spacing.two,
                    top = padding.calculateTopPadding() + ToolBoxThemeTokens.spacing.one,
                    end = ToolBoxThemeTokens.spacing.two,
                    bottom = padding.calculateBottomPadding() + ToolBoxThemeTokens.spacing.one,
                ),
            ) {
                item("explanation") {
                    AppText(
                        modifier = Modifier.toolBoxEntrance(entrance, 0).padding(horizontal = ToolBoxThemeTokens.spacing.md),
                        text = "只管理此工具已声明的能力。关闭后，对应功能会立即不可用。",
                        color = ToolBoxThemeTokens.colors.textSecondary,
                        textStyle = ToolBoxThemeTokens.textStyles.metadata,
                    )
                }
                item("after-explanation") { Spacer(Modifier.height(ToolBoxThemeTokens.spacing.lg)) }
                state.message?.let { message ->
                    item("message") {
                        Column(verticalArrangement = Arrangement.spacedBy(ToolBoxThemeTokens.spacing.sm)) {
                            Box(Modifier.semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }) {
                                io.toolbox.core.ui.component.ToolBoxBanner(message, io.toolbox.core.ui.component.ToolBoxTone.Info)
                            }
                            if (state.showSystemSettings) {
                                ToolBoxPrimaryButton("前往系统设置", onOpenSystemSettings, Modifier.fillMaxWidth())
                            }
                        }
                    }
                    item("after-message") { Spacer(Modifier.height(ToolBoxThemeTokens.spacing.oneHalf)) }
                }
                when (val loadState = state.loadState) {
                    PermissionLoadState.Loading -> item("loading") { CatalogStatusState("正在读取权限", loading = true) }
                    PermissionLoadState.NotInstalled -> item("not-installed") {
                        CatalogStatusState("工具已不存在。", icon = io.toolbox.core.ui.component.ToolBoxIconKey.Tools)
                    }
                    is PermissionLoadState.Failed -> item("load-failed") {
                        io.toolbox.core.ui.component.ToolBoxStatusState(
                            title = "无法读取工具权限",
                            message = loadState.message,
                            icon = io.toolbox.core.ui.component.ToolBoxIconKey.Shield,
                            tone = io.toolbox.core.ui.component.ToolBoxStatusTone.Error,
                        )
                    }
                    PermissionLoadState.Ready -> if (state.items.isEmpty()) {
                        item("empty") {
                            CatalogStatusState("这个工具没有声明权限。", icon = io.toolbox.core.ui.component.ToolBoxIconKey.Shield)
                        }
                    } else permissionGroups.forEachIndexed { groupIndex, (title, items) ->
                        item("permission-title:$title") {
                            Box(Modifier.toolBoxEntrance(entrance, 1 + groupIndex * 2)) { ContentSectionHeader("$title · ${items.size}") }
                        }
                        item("permission-title-gap:$title") {
                            Spacer(Modifier.height(ToolBoxThemeTokens.spacing.one))
                        }
                        item("permission-group:$title") {
                            ToolBoxGroupedSurface(Modifier.toolBoxEntrance(entrance, 2 + groupIndex * 2)) {
                                items.forEachIndexed { index, item ->
                                    val busy = item.capability in state.busyCapabilities
                                    val systemOff = item.capability != "alarms" && item.enabled && !item.systemAllowed(systemGranted)
                                    SettingsSwitchRow(
                                        title = item.title,
                                        summary = when {
                                            item.capability == "alarms" && !exactAlarmsAllowed -> "${item.reason}\n系统尚未允许闹钟和提醒。"
                                            systemOff -> "${item.reason}\n系统权限已关闭，工具暂时无法使用。"
                                            else -> item.reason
                                        },
                                        checked = item.enabled,
                                        enabled = !busy,
                                        onCheckedChange = { enabled ->
                                            if (item.capability == "storage.secure" && !enabled) {
                                                confirmSecureWipe = true
                                            } else {
                                                onSetEnabled(item.capability, enabled)
                                            }
                                        },
                                        icon = item.capability.capabilityIcon(),
                                        tint = item.capability.capabilityTint(),
                                        modifier = Modifier.testTag(HostTestTags.PermissionRowPrefix + item.capability),
                                    )
                                    if (item.capability == "network" && item.enabled && !systemOff) {
                                        state.installation?.let { version ->
                                            SettingsRowSeparator()
                                            HttpOriginSetting(version, !busy)
                                        }
                                    }
                                    if (item.capability in state.cleanupRetries) {
                                        Column(
                                            Modifier.fillMaxWidth().padding(
                                                horizontal = ToolBoxThemeTokens.spacing.md,
                                                vertical = ToolBoxThemeTokens.spacing.one,
                                            ),
                                            verticalArrangement = Arrangement.spacedBy(ToolBoxThemeTokens.spacing.one),
                                        ) {
                                            AppText(
                                                "权限已关闭，清除尚未完成。",
                                                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                                                color = ToolBoxThemeTokens.colors.textSecondary,
                                                textStyle = ToolBoxThemeTokens.textStyles.metadata,
                                            )
                                            ToolBoxTextButton(
                                                if (busy) "正在清除…" else "重试清除",
                                                { onRetryCleanup(item.capability) },
                                                modifier = Modifier.testTag("permission_cleanup_retry:${item.capability}"),
                                                enabled = !busy,
                                            )
                                        }
                                    }
                                    if (item.capability == "alarms" && item.enabled && !exactAlarmsAllowed) {
                                        // Aligned with the row text above, not flush with the card edge.
                                        ToolBoxTextButton(
                                            "允许闹钟和提醒", onOpenExactAlarmSettings,
                                            modifier = Modifier.padding(start = 58.dp, end = 16.dp, bottom = 12.dp),
                                        )
                                    }
                                    if (systemOff) {
                                        ToolBoxTextButton(
                                            "前往系统设置",
                                            onOpenSystemSettings,
                                            modifier = Modifier.testTag("permission_system_settings:${item.capability}"),
                                        )
                                    }
                                    if (index != items.lastIndex) SettingsRowSeparator()
                                }
                            }
                        }
                        if (groupIndex != permissionGroups.lastIndex) {
                            item("permission-group-gap:$title") {
                                Spacer(Modifier.height(ToolBoxThemeTokens.spacing.lg))
                            }
                        }
                    }
                }
            }
        }
    }
}

private const val BACKGROUND_LOCATION_PERMISSION = "android.permission.ACCESS_BACKGROUND_LOCATION"
private val FOREGROUND_LOCATION_PERMISSIONS = arrayOf(
    "android.permission.ACCESS_COARSE_LOCATION",
    "android.permission.ACCESS_FINE_LOCATION",
)

/** Location works with either coarse or fine; every other capability needs all of its Android permissions. */
internal fun PermissionItem.systemAllowed(granted: (String) -> Boolean): Boolean =
    androidPermissionsAllowed(capability, androidPermissions, granted)

private fun List<PermissionItem>.permissionGroups(): List<Pair<String, List<PermissionItem>>> {
    val grouped = groupBy { it.category() }
    return listOf("基础能力", "内容与文件", "网络与系统", "后台与位置")
        .mapNotNull { title -> grouped[title]?.takeIf { it.isNotEmpty() }?.let { title to it } }
}

private fun PermissionItem.category(): String = when (capability) {
    "storage", "storage.secure", "device.basic", "haptics" -> "基础能力"
    "clipboard.write", "clipboard.read", "share", "files.open", "files.save", "camera" -> "内容与文件"
    "network", "browser", "notifications", "shortcuts" -> "网络与系统"
    else -> "后台与位置"
}

private fun String.capabilityIcon(): ToolBoxIconKey = when (this) {
    "storage", "files.open", "files.save" -> ToolBoxIconKey.Folder
    "storage.secure" -> ToolBoxIconKey.Lock
    "clipboard.write", "clipboard.read" -> ToolBoxIconKey.Clipboard
    "share" -> ToolBoxIconKey.Share
    "network" -> ToolBoxIconKey.Globe
    "browser" -> ToolBoxIconKey.Globe
    "device.basic" -> ToolBoxIconKey.Device
    "haptics" -> ToolBoxIconKey.Haptics
    "notifications" -> ToolBoxIconKey.Notifications
    "shortcuts" -> ToolBoxIconKey.Tools
    "camera" -> ToolBoxIconKey.Camera
    "location", "location.background" -> ToolBoxIconKey.Location
    "background.tasks", "background.runtime", "alarms" -> ToolBoxIconKey.Clock
    else -> ToolBoxIconKey.Shield
}

private fun String.capabilityTint(): SettingsIconTint = when (this) {
    "storage", "files.open", "files.save" -> SettingsIconTint.Blue
    "storage.secure" -> SettingsIconTint.Gray
    "clipboard.write", "clipboard.read" -> SettingsIconTint.Cyan
    "share" -> SettingsIconTint.Sky
    "network", "browser" -> SettingsIconTint.Indigo
    "device.basic" -> SettingsIconTint.Graphite
    "haptics" -> SettingsIconTint.Purple
    "notifications" -> SettingsIconTint.Red
    "shortcuts" -> SettingsIconTint.Amber
    "camera" -> SettingsIconTint.Rose
    "location", "location.background" -> SettingsIconTint.Mint
    "background.tasks", "background.runtime", "alarms" -> SettingsIconTint.Orange
    else -> SettingsIconTint.Aqua
}
