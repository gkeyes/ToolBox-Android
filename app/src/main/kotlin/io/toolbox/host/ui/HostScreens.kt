package io.toolbox.host.ui

import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

object HostTestTags {
    const val PrimaryHome = "primary_home"
    const val BottomHome = "bottom_home"
    const val PrimaryTools = "primary_tools"
    const val PrimarySettings = "primary_settings"
    const val BottomTools = "bottom_tools"
    const val BottomSettings = "bottom_settings"
    const val BottomNavigationContainer = "bottom_navigation_container"
    const val BottomSearch = "bottom_search"
    const val ImportFab = "import_fab"
    const val PermissionRowPrefix = "permission_row:"
    const val RuntimeShell = "runtime_shell"
    const val CatalogEmptyState = "catalog_empty_state"
    const val SettingsAppearance = "settings_appearance"
    const val AppearanceLiquidGlass = "appearance_liquid_glass"
    const val AppearanceMode = "appearance_mode"
    const val AppearanceSystemColor = "appearance_system_color"
    const val AppearanceReduceTransparency = "appearance_reduce_transparency"
    const val AppearancePerformanceMode = "appearance_performance_mode"
    fun appearancePerformanceTier(wireValue: String): String = "appearance_performance_tier_$wireValue"
}

enum class MainDestination(val label: String) {
    Home("首页"),
    Tools("全部工具"),
    Settings("设置"),
}

internal data class HostRouteLayout(
    val isCompact: Boolean,
    val horizontalContentPadding: Dp,
    val verticalContentPadding: Dp,
)

internal fun hostRouteLayoutFor(maxWidth: Dp): HostRouteLayout = when {
    maxWidth < 600.dp -> HostRouteLayout(
        isCompact = true,
        horizontalContentPadding = 16.dp,
        verticalContentPadding = 16.dp,
    )
    maxWidth < 840.dp -> HostRouteLayout(
        isCompact = false,
        horizontalContentPadding = 28.dp,
        verticalContentPadding = 16.dp,
    )
    maxWidth < 1040.dp -> HostRouteLayout(
        isCompact = false,
        horizontalContentPadding = 32.dp,
        verticalContentPadding = 20.dp,
    )
    else -> HostRouteLayout(
        isCompact = false,
        horizontalContentPadding = 40.dp,
        verticalContentPadding = 24.dp,
    )
}
