package io.toolbox.host.background

import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import io.toolbox.core.ui.component.ToolBoxGroupedSurface
import io.toolbox.core.ui.component.ToolBoxIconKey
import io.toolbox.core.ui.component.ToolBoxMotion
import io.toolbox.core.ui.component.ToolBoxTextButton
import io.toolbox.core.ui.theme.ToolBoxThemeTokens
import io.toolbox.host.settings.SettingsFooter
import io.toolbox.host.settings.SettingsIconTint
import io.toolbox.host.settings.SettingsNavRow
import io.toolbox.host.settings.SettingsRowSeparator
import io.toolbox.host.ui.ContentSectionHeader
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

// Keep a date and time together at the next line break. Let the label wrap
// independently, without guessing the font scale or the width of a foldable pane.
@Composable
internal fun rememberTaskClock(includeYear: Boolean = false): SimpleDateFormat =
    remember(LocalConfiguration.current, includeYear) {
        SimpleDateFormat(if (includeYear) "yyyy‑MM‑dd\u00a0HH:mm" else "MM‑dd\u00a0HH:mm", Locale.getDefault())
    }

@Composable
internal fun TaskCenterOverview(state: TaskCenterState, onOpen: (String) -> Unit) {
    if (state.unavailable) {
        SettingsFooter("暂时无法读取运行记录，重新进入此页可重试")
        return
    }
    if (state.rows.isEmpty()) return
    var expanded by rememberSaveable { mutableStateOf(false) }
    val shown = if (expanded) state.rows else state.rows.take(3)
    val clock = rememberTaskClock()
    Column(Modifier.padding(top = ToolBoxThemeTokens.spacing.two)) {
        ContentSectionHeader("运行记录", "${state.rows.size} 个工具")
        ToolBoxGroupedSurface(Modifier.animateContentSize(ToolBoxMotion.spatial())) {
            shown.forEachIndexed { index, row ->
                if (index > 0) SettingsRowSeparator()
                val last = row.events.firstOrNull()
                val summary = buildList {
                    if (last != null) add("${last.kind.label}  ${clock.format(Date(last.time))}")
                    if (row.nextRunAt != null) add("下次预计  ${clock.format(Date(row.nextRunAt))}")
                    else if (row.activeCount > 0) add("进行中或等待调度 · ${row.activeCount} 项")
                }.joinToString("\n")
                SettingsNavRow(
                    title = row.name, summary = summary,
                    icon = when (last?.kind) {
                        RunKind.SUCCESS -> ToolBoxIconKey.Check
                        RunKind.FAILURE -> ToolBoxIconKey.Close
                        null -> ToolBoxIconKey.Clock
                        else -> ToolBoxIconKey.Stop
                    },
                    tint = when (last?.kind) {
                        RunKind.SUCCESS -> SettingsIconTint.Mint
                        RunKind.FAILURE -> SettingsIconTint.Orange
                        else -> SettingsIconTint.Blue
                    },
                    onClick = { onOpen(row.toolId) }, onClickLabel = "查看后台任务",
                    modifier = Modifier.testTag("run_history_${row.toolId}"),
                )
            }
            if (state.rows.size > 3) {
                SettingsRowSeparator()
                ToolBoxTextButton(if (expanded) "收起记录" else "查看全部 ${state.rows.size} 个工具", { expanded = !expanded })
            }
        }
    }
}

@Composable
internal fun TaskCenterDetail(row: TaskCenterRow) {
    val clock = rememberTaskClock(includeYear = true)
    val summary = buildList {
        row.nextRunAt?.let { add("下次预计  ${clock.format(Date(it))}") }
        row.events.forEach { add("${it.kind.label}  ${clock.format(Date(it.time))}") }
    }
    if (summary.isEmpty()) return
    Column(Modifier.padding(bottom = ToolBoxThemeTokens.spacing.two)) {
        ContentSectionHeader("运行记录")
        ToolBoxGroupedSurface {
            SettingsNavRow(
                title = row.name, icon = ToolBoxIconKey.Clock, tint = SettingsIconTint.Blue,
                summary = summary.joinToString("\n"),
            )
        }
    }
}
