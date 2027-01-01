package io.toolbox.host.browser

import android.net.Uri
import androidx.compose.animation.Crossfade
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.toolbox.core.ui.component.ToolBoxIcon
import io.toolbox.core.ui.component.ToolBoxIconKey
import io.toolbox.core.ui.component.ToolBoxMotion
import io.toolbox.core.ui.component.ToolBoxText
import io.toolbox.core.ui.theme.ToolBoxThemeTokens
import io.toolbox.core.ui.component.toolBoxGlassPress
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.runtime.getValue

/**
 * The browser's controls float over the page with or without live glass, so a hairline in
 * textPrimary at this alpha is their edge: at least 3:1 (a control boundary) against a page the
 * colour of the opaque reduced-transparency fill, in both themes.
 */
internal const val BrowserControlEdgeAlpha = 0.5f

@Composable
private fun browserControlEdge(): Color = ToolBoxThemeTokens.colors.textPrimary.copy(alpha = BrowserControlEdgeAlpha)

/**
 * The browser controls float over a live WebView in their own process, so there is no page
 * backdrop to blur. Instead of an opaque pill, draw the floating glass tint straight over the
 * page: dark chrome is roughly 0.36 opaque, light chrome 0.24, while reduced transparency keeps
 * the opaque surface token. The hairline rim, soft shadow and opposite-tone text/icon shadow
 * carry the contrast on white, black and coloured pages.
 */
internal const val BrowserChromeDarkAlpha = 0.36f
internal const val BrowserChromeLightAlpha = 0.24f

internal fun browserChromeTint(glassTint: Color, realBlurEnabled: Boolean, dark: Boolean): Color =
    if (!realBlurEnabled) glassTint
    else glassTint.copy(alpha = if (dark) BrowserChromeDarkAlpha else BrowserChromeLightAlpha)

@Composable
internal fun browserChromeTint(): Color {
    val materials = ToolBoxThemeTokens.materials
    return browserChromeTint(
        glassTint = materials.glassTint,
        realBlurEnabled = materials.realBlurEnabled,
        dark = ToolBoxThemeTokens.colors.surface.luminance() < 0.5f,
    )
}

@Composable
internal fun browserChromeTextShadow(): Shadow {
    val dark = ToolBoxThemeTokens.colors.surface.luminance() < 0.5f
    return remember(dark) {
        Shadow(
            color = if (dark) Color.Black.copy(alpha = 0.65f) else Color.White.copy(alpha = 0.85f),
            offset = Offset(0f, 1f),
            blurRadius = 3f,
        )
    }
}

/**
 * Browser controls draw their own clear glass instead of `toolBoxClearGlass`:
 * the browser process has no page backdrop (`LocalToolBoxButtonBackdrop`
 * is null), so there is nothing to refract or blur. Plain tint, rim and a soft shadow over the live
 * page avoid an empty backdrop draw (and any black fallback), and work even without hardware layers.
 */
@Composable
internal fun Modifier.browserChromeGlass(
    shape: Shape,
    tint: Color = browserChromeTint(),
    edge: Color = browserControlEdge(),
): Modifier {
    val materials = ToolBoxThemeTokens.materials
    val glass = if (materials.realBlurEnabled && materials.shadowsEnabled) {
        Modifier.shadow(
            elevation = 8.dp,
            shape = shape,
            clip = false,
            ambientColor = Color.Black.copy(alpha = 0.22f),
            spotColor = Color.Black.copy(alpha = 0.30f),
        )
    } else {
        Modifier
    }
    return glass.clip(shape).background(tint, shape).border(1.dp, edge, shape)
}

/** Glyph with a one-pixel opposite-tone shadow, matching the address text on arbitrary pages. */
@Composable
internal fun BrowserChromeIcon(icon: ToolBoxIconKey, tint: Color, size: Dp) {
    val shadow = browserChromeTextShadow()
    Box(Modifier.size(size), contentAlignment = Alignment.Center) {
        ToolBoxIcon(
            icon,
            contentDescription = null,
            modifier = Modifier.size(size).graphicsLayer {
                translationX = 1f
                translationY = 2f
            },
            tint = shadow.color,
        )
        ToolBoxIcon(icon, contentDescription = null, modifier = Modifier.size(size), tint = tint)
    }
}

/** Round glass close button placed beside the back button in [BrowserBottomBar]. */
@Composable
internal fun BrowserCloseButton(
    actions: BrowserScreenActions,
    modifier: Modifier = Modifier,
    size: androidx.compose.ui.unit.Dp = 44.dp,
) {
    BrowserGlassCircle(ToolBoxIconKey.Close, "关闭浏览器", modifier.testTag("browser_close"), size = size, onClick = actions::close)
}

@Composable
private fun BrowserRefreshButton(
    label: String,
    enabled: Boolean,
    loading: Boolean,
    narrow: Boolean = false,
    onClick: () -> Unit,
) {
    val tint = if (enabled) ToolBoxThemeTokens.colors.textSecondary else ToolBoxThemeTokens.disabledContent
    val interactionSource = remember { MutableInteractionSource() }
    val pressed by interactionSource.collectIsPressedAsState()
    Box(
        Modifier.size(if (narrow) 36.dp else 40.dp)
            // iOS borderless glyph: it dims under the finger.
            .graphicsLayer { alpha = if (pressed) 0.35f else 1f }
            .clickable(
                enabled = enabled,
                interactionSource = interactionSource,
                indication = null,
                role = Role.Button,
                onClick = onClick,
            )
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Crossfade(loading, animationSpec = ToolBoxMotion.effects(), label = "browser load action") { stopping ->
            BrowserChromeIcon(
                if (stopping) ToolBoxIconKey.Stop else ToolBoxIconKey.Refresh,
                tint = tint,
                size = if (narrow) 18.dp else 20.dp,
            )
        }
    }
}

/**
 * Floating glass toolbar: a back circle, a close circle to its right, the address capsule
 * (ad filter shield with the blocked count, connection icon and host, reload) and a "more" circle.
 * Wide layouts also expose forward, find and share.
 */
@Composable
internal fun BrowserBottomBar(state: BrowserUiState, filters: BrowserFilterController, actions: BrowserScreenActions) {
    // The bar can be narrower than the Activity in split windows or beside a cutout.
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val wide = maxWidth >= 600.dp
        val narrow = maxWidth < 360.dp
        val inset = when {
            narrow -> 6.dp
            wide -> 16.dp
            else -> 12.dp
        }
        val controlSize = when {
            narrow -> 44.dp
            wide -> 52.dp
            else -> 48.dp
        }
        val gap = when {
            narrow -> 4.dp
            wide -> 8.dp
            else -> 6.dp
        }
        val canInteract = state.canInteract
        Row(
            Modifier.fillMaxWidth().padding(start = inset, end = inset, top = 8.dp, bottom = 12.dp).height(controlSize)
                .testTag("browser_toolbar"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(gap),
        ) {
            BrowserGlassCircle(
                ToolBoxIconKey.Back,
                "后退",
                size = controlSize,
                enabled = (state.canBack || filters.picker.active) && canInteract,
            ) {
                if (filters.picker.active) filters.stopPicker() else actions.traverseHistory(forward = false)
            }
            BrowserCloseButton(actions, size = controlSize)
            if (wide) {
                BrowserGlassCircle(ToolBoxIconKey.ChevronRight, "前进", size = controlSize, enabled = state.canForward && canInteract && !filters.picker.active) {
                    actions.traverseHistory(forward = true)
                }
            }
            BrowserAddressCapsule(state, filters, actions, canInteract, narrow, Modifier.weight(1f))
            if (wide) {
                BrowserGlassCircle(ToolBoxIconKey.Search, "在页面中查找", size = controlSize, enabled = state.canFind && !filters.picker.active) {
                    state.finding = true
                }
                BrowserGlassCircle(ToolBoxIconKey.Share, "分享", size = controlSize, enabled = canInteract, onClick = actions::share)
            }
            BrowserGlassCircle(ToolBoxIconKey.More, "更多", size = controlSize, enabled = canInteract && !filters.picker.active) { state.menu = true }
        }
    }
}

@Composable
private fun BrowserAddressCapsule(
    state: BrowserUiState,
    filters: BrowserFilterController,
    actions: BrowserScreenActions,
    canInteract: Boolean,
    narrow: Boolean,
    modifier: Modifier = Modifier,
) {
    val colors = ToolBoxThemeTokens.colors
    val uri = remember(state.address) { Uri.parse(state.address) }
    val unencrypted = uri.scheme == "http"
    val action = state.interaction.loadAction(state.clearing)
    val filtering = filters.snapshot.active(filters.site)
    val blocked = filters.blockedCount
    val hostColor = if (state.interaction.unresponsive) colors.danger else colors.textPrimary
    Row(
        // Clear glass rim and soft shadow over the page; there is no backdrop to blur here, so
        // the low-opacity glass tint lets the page show through under the text shadow and edge.
        modifier.fillMaxHeight()
            .testTag("browser_address")
            .browserChromeGlass(
                RoundedCornerShape(26.dp),
                tint = browserChromeTint(),
                edge = browserControlEdge(),
            )
            .padding(horizontal = if (narrow) 2.dp else 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val shieldInteraction = remember { MutableInteractionSource() }
        // The badge sits outside the clipped circle so the circle can't cut it off.
        Box(Modifier.size(if (narrow) 36.dp else 42.dp)) {
            Box(
                Modifier.matchParentSize()
                    .toolBoxGlassPress(shieldInteraction, enabled = canInteract, shape = CircleShape)
                    .clip(CircleShape)
                    .background(if (filtering && canInteract) colors.primary.copy(alpha = 0.12f) else Color.Transparent)
                    .clickable(enabled = canInteract, interactionSource = shieldInteraction, indication = null, role = Role.Button) {
                        filters.stopPicker()
                        filters.refresh()
                        filters.sheet = true
                    }
                    .semantics { contentDescription = if (blocked > 0) "屏蔽 $blocked" else "屏蔽" },
                contentAlignment = Alignment.Center,
            ) {
                BrowserChromeIcon(
                    ToolBoxIconKey.Shield,
                    tint = when {
                        !canInteract -> ToolBoxThemeTokens.disabledContent
                        filtering -> colors.primary
                        else -> colors.textSecondary
                    },
                    size = if (narrow) 18.dp else 20.dp,
                )
            }
            if (blocked > 0) {
                Box(
                    Modifier.align(Alignment.TopEnd).clearAndSetSemantics {}.offset(x = 1.dp, y = 3.dp).heightIn(min = 16.dp).widthIn(min = 18.dp)
                        .clip(RoundedCornerShape(8.dp)).background(colors.primary).padding(horizontal = 4.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    ToolBoxText(
                        if (blocked > 99) "99+" else blocked.toString(),
                        maxLines = 1,
                        style = ToolBoxThemeTokens.textStyles.label.copy(
                            fontSize = 10.sp, lineHeight = 12.sp, fontWeight = FontWeight.Bold, color = Color.White,
                        ),
                    )
                }
            }
        }
        val addressTouch = remember { MutableInteractionSource() }
        Row(
            Modifier.weight(1f).fillMaxHeight()
                .toolBoxGlassPress(addressTouch, shape = RoundedCornerShape(18.dp))
                .clickable(
                    interactionSource = addressTouch, indication = null, role = Role.Button,
                    onClickLabel = "查看完整地址", onClick = { state.fullAddress = true },
                )
                .padding(horizontal = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.Center,
        ) {
            // On narrow phones the lock gives its room to the domain; plain HTTP keeps its globe.
            if (unencrypted || !narrow) {
                Box(Modifier.size(14.dp).semantics {
                    contentDescription = if (unencrypted) "HTTP 页面" else "HTTPS 页面"
                }) {
                    BrowserChromeIcon(
                        if (unencrypted) ToolBoxIconKey.Globe else ToolBoxIconKey.Lock,
                        tint = colors.textSecondary,
                        size = 14.dp,
                    )
                }
                Spacer(Modifier.width(4.dp))
            }
            // The domain shrinks to fit rather than being cut, down to a floor that ignores the system
            // font scale so "example.com" stays whole at 320dp; tapping shows the full address. Anything
            // still too long is cut from the start, so the end of the domain is what stays visible.
            val hostStyle = ToolBoxThemeTokens.textStyles.body.copy(
                lineHeight = 20.sp,
                fontWeight = FontWeight.SemiBold,
                color = hostColor,
                shadow = browserChromeTextShadow(),
            )
            // Below a 0.67 font scale the 10dp floor would exceed the 15sp maximum, which StepBased rejects.
            val minHostSize = with(LocalDensity.current) { 10.dp.toSp() }.let { if (it.value > 15f) 15.sp else it }
            // Its own text, so cutting the domain from the start can never hide the status. It follows the
            // system font scale up to 13sp and shrinks to the same floor as the domain when space runs out.
            if (state.interaction.unresponsive) {
                // Its own width, capped so it never takes the domain's room at large font scales; only
                // the domain is weighted, so it gets everything the label leaves.
                BasicText(
                    "未响应 · ",
                    modifier = Modifier.widthIn(max = 44.dp).testTag("browser_address_status"),
                    maxLines = 1,
                    autoSize = TextAutoSize.StepBased(minFontSize = if (minHostSize.value > 13f) 13.sp else minHostSize, maxFontSize = 13.sp, stepSize = 0.5.sp),
                    style = hostStyle,
                )
            }
            BasicText(
                // Checked first: a lookup before the list loads would latch OkHttp's failure for the process.
                if (BrowserPublicSuffix.ready) browserDisplayHost(uri.host.orEmpty()) else uri.host.orEmpty(),
                modifier = Modifier.weight(1f, fill = false).testTag("browser_address_host"),
                maxLines = 1,
                overflow = TextOverflow.StartEllipsis,
                autoSize = TextAutoSize.StepBased(minFontSize = minHostSize, maxFontSize = 15.sp, stepSize = 0.5.sp),
                style = hostStyle,
            )
        }
        BrowserRefreshButton(
            label = when (action) {
                BrowserLoadAction.Stop -> "停止加载"
                BrowserLoadAction.Recover -> "查看网页恢复选项"
                else -> "重新加载"
            },
            enabled = action != BrowserLoadAction.Disabled,
            loading = action == BrowserLoadAction.Stop,
            narrow = narrow,
            onClick = actions::performLoadAction,
        )
    }
}

@Composable
internal fun BrowserGlassCircle(
    icon: ToolBoxIconKey,
    label: String,
    modifier: Modifier = Modifier,
    size: androidx.compose.ui.unit.Dp = 52.dp,
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    val tint = if (enabled) ToolBoxThemeTokens.colors.textPrimary else ToolBoxThemeTokens.disabledContent
    val interaction = remember { MutableInteractionSource() }
    Box(
        modifier.size(size)
            .toolBoxGlassPress(interaction, enabled = enabled)
            .browserChromeGlass(
                CircleShape,
                tint = browserChromeTint(),
                edge = browserControlEdge(),
            )
            .clickable(enabled = enabled, interactionSource = interaction, indication = null, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        BrowserChromeIcon(icon, tint = tint, size = 22.dp)
    }
}
