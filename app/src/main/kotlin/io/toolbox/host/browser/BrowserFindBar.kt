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
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalWindowInfo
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
import io.toolbox.core.ui.theme.ToolBoxThemeTokens
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first

/** One WebView, one search. Neither the query nor the results survive navigation. */
@Composable
internal fun BrowserFindBar(state: BrowserUiState, page: WebView, close: () -> Unit) {
    val colors = ToolBoxThemeTokens.colors
    val focus = remember { FocusRequester() }
    var query by remember(page) { mutableStateOf("") }
    var index by remember(page, query) { mutableIntStateOf(0) }
    var count by remember(page, query) { mutableIntStateOf(-1) }
    val keyboard = LocalSoftwareKeyboardController.current
    val focusManager = LocalFocusManager.current
    val window = LocalWindowInfo.current
    var inputReady by remember(page) { mutableStateOf(false) }
    LaunchedEffect(page) {
        // The More dialog can still own the input connection when this field first appears.
        // BoxWithConstraints attaches the text field during measurement.
        snapshotFlow { inputReady && window.isWindowFocused }.first { it }
        if (state.webView === page && state.finding) {
            focus.requestFocus()
            keyboard?.show()
        }
    }
    DisposableEffect(page) {
        onDispose {
            if (state.webView === page) {
                page.setFindListener(null)
                page.clearMatches()
            }
        }
    }
    LaunchedEffect(page, query) {
        if (state.webView !== page || !state.finding) return@LaunchedEffect
        val expected = query
        page.setFindListener(null)
        page.clearMatches()
        if (expected.isBlank()) return@LaunchedEffect
        delay(180)
        if (state.webView !== page || !state.finding || query != expected) return@LaunchedEffect
        page.setFindListener { ordinal, total, done ->
            if (done && state.webView === page && state.finding && query == expected) {
                index = if (total > 0) ordinal + 1 else 0
                count = total
            }
        }
        page.findAllAsync(expected)
    }
    fun move(forward: Boolean) {
        if (state.webView === page && state.finding && count > 0) page.findNext(forward)
    }
    fun dismiss() {
        focusManager.clearFocus(force = true)
        keyboard?.hide()
        close()
    }
    Row(
        Modifier.fillMaxWidth().onPreviewKeyEvent { event ->
            if (event.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
            when (event.key) {
                Key.Escape -> { dismiss(); true }
                Key.F3 -> { move(!event.isShiftPressed); true }
                else -> false
            }
        }.padding(start = 12.dp, end = 12.dp, top = 8.dp, bottom = 12.dp)
            .heightIn(min = 52.dp).testTag("browser_find"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        BoxWithConstraints(
            Modifier.weight(1f).heightIn(min = 52.dp)
                .browserChromeGlass(
                    RoundedCornerShape(26.dp),
                    tint = browserChromeTint(),
                    edge = colors.textPrimary.copy(alpha = BrowserControlEdgeAlpha),
                ).padding(horizontal = 12.dp),
            contentAlignment = Alignment.CenterStart,
        ) {
            // Keep the field in the same composition slot when folding or resizing.
            // Allow the counter its own line rather than taking the last few input pixels.
            val stacked = maxWidth < 140.dp * LocalDensity.current.fontScale.coerceAtLeast(1f)
            val result = when (count) { -1 -> "查找中"; 0 -> "无匹配"; else -> "$index/$count" }
            Column(Modifier.fillMaxWidth()) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    BasicTextField(
                        value = query,
                        onValueChange = { query = it },
                        modifier = Modifier.weight(1f).heightIn(min = 44.dp)
                            .onSizeChanged { inputReady = it.width > 0 && it.height > 0 }
                            .focusRequester(focus).semantics { contentDescription = "在页面中查找" },
                        textStyle = ToolBoxThemeTokens.textStyles.body.copy(color = colors.textPrimary, shadow = browserChromeTextShadow()),
                        cursorBrush = SolidColor(colors.primary),
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                        // findAllAsync has already selected the first hit. IME Search must not skip it.
                        keyboardActions = KeyboardActions(onSearch = { keyboard?.hide() }),
                        decorationBox = { field ->
                            Box(contentAlignment = Alignment.CenterStart) {
                                if (query.isEmpty()) ToolBoxText("查找文字", maxLines = 1, overflow = TextOverflow.Ellipsis,
                                    style = ToolBoxThemeTokens.textStyles.body.copy(color = colors.textSecondary, shadow = browserChromeTextShadow()))
                                field()
                            }
                        },
                    )
                    if (!stacked && query.isNotBlank()) {
                        FindCounter(result, Modifier.widthIn(max = 76.dp).padding(start = 4.dp))
                    }
                }
                if (stacked && query.isNotBlank()) FindCounter(result, Modifier.padding(bottom = 6.dp))
            }
        }
        BrowserGlassCircle(ToolBoxIconKey.ChevronDown, "上一个匹配", Modifier.rotate(180f), size = 44.dp, enabled = count > 0) { move(false) }
        BrowserGlassCircle(ToolBoxIconKey.ChevronDown, "下一个匹配", size = 44.dp, enabled = count > 0) { move(true) }
        BrowserGlassCircle(ToolBoxIconKey.Close, "退出查找", size = 44.dp, onClick = ::dismiss)
    }
}

@Composable
private fun FindCounter(result: String, modifier: Modifier) {
    ToolBoxText(
        result, modifier = modifier.testTag("browser_match_count").semantics { liveRegion = LiveRegionMode.Polite },
        maxLines = 1, overflow = TextOverflow.Ellipsis,
        style = ToolBoxThemeTokens.textStyles.metadata.copy(shadow = browserChromeTextShadow()),
    )
}
