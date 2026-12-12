package io.toolbox.host.browser

import android.webkit.WebView
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.toolbox.core.ui.component.ToolBoxIconKey
import io.toolbox.core.ui.component.ToolBoxText
import io.toolbox.core.ui.component.toolBoxClearGlass
import io.toolbox.core.ui.theme.ToolBoxThemeTokens
import kotlinx.coroutines.delay

/** One WebView, one search. Neither the query nor the results survive navigation. */
@Composable
internal fun BrowserFindBar(state: BrowserUiState, page: WebView, close: () -> Unit) {
    val colors = ToolBoxThemeTokens.colors
    val focus = remember { FocusRequester() }
    var query by remember(page) { mutableStateOf("") }
    var index by remember(page, query) { mutableIntStateOf(0) }
    var count by remember(page, query) { mutableIntStateOf(-1) }
    LaunchedEffect(page) { focus.requestFocus() }
    DisposableEffect(page, query) {
        onDispose {
            if (state.webView === page) {
                page.setFindListener(null)
                page.clearMatches()
            }
        }
    }
    LaunchedEffect(page, query) {
        if (query.isBlank()) return@LaunchedEffect
        delay(180)
        if (state.webView !== page || !state.finding) return@LaunchedEffect
        page.setFindListener { ordinal, total, done ->
            if (done) {
                index = if (total > 0) ordinal + 1 else 0
                count = total
            }
        }
        page.findAllAsync(query)
    }
    Row(
        Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, top = 8.dp, bottom = 12.dp)
            .heightIn(min = 52.dp).testTag("browser_find"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Row(
            Modifier.weight(1f).heightIn(min = 52.dp)
                .toolBoxClearGlass(
                    RoundedCornerShape(26.dp),
                    tint = ToolBoxThemeTokens.materials.overlayFallback.copy(alpha = 0.92f),
                    solidEdge = colors.textPrimary.copy(alpha = BrowserControlEdgeAlpha),
                ).padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            BasicTextField(
                value = query,
                onValueChange = { query = it },
                modifier = Modifier.weight(1f).focusRequester(focus).semantics { contentDescription = "在页面中查找" },
                textStyle = ToolBoxThemeTokens.textStyles.body.copy(color = colors.textPrimary),
                cursorBrush = SolidColor(colors.primary),
                singleLine = true,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = { if (count > 0) page.findNext(true) }),
                decorationBox = { field ->
                    Box(contentAlignment = Alignment.CenterStart) {
                        if (query.isEmpty()) ToolBoxText("查找文字", maxLines = 1, overflow = TextOverflow.Ellipsis,
                            style = ToolBoxThemeTokens.textStyles.body.copy(color = colors.textSecondary))
                        field()
                    }
                },
            )
            if (query.isNotBlank()) ToolBoxText(
                when (count) { -1 -> "…"; 0 -> "无匹配"; else -> "$index/$count" },
                modifier = Modifier.widthIn(max = 76.dp).padding(start = 4.dp).semantics { liveRegion = LiveRegionMode.Polite },
                maxLines = 1, overflow = TextOverflow.Ellipsis, style = ToolBoxThemeTokens.textStyles.metadata,
            )
        }
        BrowserGlassCircle(ToolBoxIconKey.ChevronDown, "上一个匹配", Modifier.rotate(180f), size = 44.dp, enabled = count > 0) { page.findNext(false) }
        BrowserGlassCircle(ToolBoxIconKey.ChevronDown, "下一个匹配", size = 44.dp, enabled = count > 0) { page.findNext(true) }
        BrowserGlassCircle(ToolBoxIconKey.Close, "退出查找", size = 44.dp, onClick = close)
    }
}
