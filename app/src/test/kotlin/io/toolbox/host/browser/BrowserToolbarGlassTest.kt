package io.toolbox.host.browser

import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PixelMap
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.dp
import io.toolbox.core.ui.theme.ToolBoxTheme
import io.toolbox.core.ui.theme.ToolBoxThemeMode
import io.toolbox.core.ui.theme.ToolBoxThemeTokens
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import kotlin.math.abs

/** The browser toolbar floats over a live WebView, so its clear glass must really show the page. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w393dp-h852dp-xxhdpi")
class BrowserToolbarGlassTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Before fun loadPublicSuffixes() = BrowserPublicSuffix.load(RuntimeEnvironment.getApplication())

    @Test fun chromeTintsStayInTheGlassRangeAndReducedTransparencyIsOpaque() {
        val dark = browserChromeTint(Color(0xFF28282C), realBlurEnabled = true, dark = true)
        assertEquals(BrowserChromeDarkAlpha, dark.alpha, 0.0001f)
        assertTrue("dark alpha ${dark.alpha}", dark.alpha in 0.28f..0.38f)
        val light = browserChromeTint(Color.White, realBlurEnabled = true, dark = false)
        assertEquals(BrowserChromeLightAlpha, light.alpha, 0.0001f)
        assertTrue("light alpha ${light.alpha}", light.alpha in 0.18f..0.28f)
        val solid = browserChromeTint(Color(0xFF1C1C1E), realBlurEnabled = false, dark = true)
        assertEquals(Color(0xFF1C1C1E), solid)
        assertEquals(1f, solid.alpha, 0f)
    }

    @Test fun chromeGlassShowsWhiteBlackAndColourPagesThroughInBothThemes() {
        var darkTheme by mutableStateOf(false)
        var reduceTransparency by mutableStateOf(false)
        var page by mutableStateOf(Color.White)
        var tint = Color.Unspecified
        var surface = Color.Unspecified
        var textShadow = Shadow(Color.Unspecified, Offset.Zero, 0f)
        compose.setContent {
            ToolBoxTheme(
                mode = if (darkTheme) ToolBoxThemeMode.Dark else ToolBoxThemeMode.Light,
                reduceTransparency = reduceTransparency,
            ) {
                val chromeTint = browserChromeTint()
                val surfaceColor = ToolBoxThemeTokens.colors.surface
                val shadow = browserChromeTextShadow()
                SideEffect {
                    tint = chromeTint
                    surface = surfaceColor
                    textShadow = shadow
                }
                val context = LocalContext.current
                val scope = rememberCoroutineScope()
                val state = remember { BrowserUiState().apply { address = "https://example.com/"; canBack = true } }
                val filters = remember { BrowserFilterController(context, scope) }
                Box(Modifier.fillMaxSize().background(page)) {
                    Column(
                        Modifier.fillMaxSize().padding(horizontal = 12.dp, vertical = 12.dp),
                        verticalArrangement = Arrangement.Bottom,
                    ) { BrowserBottomBar(state, filters, NoActions) }
                }
            }
        }

        val pages = listOf(
            "white" to Color.White,
            "black" to Color(0xFF0B0B0F),
            "colour" to Color(0xFF2563EB),
        )
        for (dark in listOf(false, true)) {
            for ((name, pageColor) in pages) {
                compose.runOnIdle {
                    darkTheme = dark
                    reduceTransparency = false
                    page = pageColor
                }
                compose.waitForIdle()
                val label = "${if (dark) "dark" else "light"} on $name"
                val expected = tint.compositeOver(pageColor)
                assertTrue("$label tint alpha ${tint.alpha}", tint.alpha in 0.18f..0.38f)

                val address = compose.onNodeWithTag("browser_address").captureToImage().toPixelMap()
                val addressFill = average(address, left = 0.30f, right = 0.70f, top = 0.10f, bottom = 0.20f)
                assertColorNear("$label address capsule", addressFill, expected, 26f)
                val close = compose.onNodeWithTag("browser_close").captureToImage().toPixelMap()
                val closeFill = average(close, left = 0.40f, right = 0.60f, top = 0.10f, bottom = 0.20f)
                assertColorNear("$label close circle", closeFill, expected, 30f)

                // An 88% overlay would still be far away from the new composite on these pages.
                val oldOverlay = (if (dark) Color(0xFF242428) else Color.White).copy(alpha = 0.88f)
                    .compositeOver(pageColor)
                if (distance(expected, oldOverlay) > 60f) {
                    assertTrue(
                        "$label kept the old opaque tint: fill=$addressFill expected=$expected old=$oldOverlay",
                        distance(addressFill, expected) < distance(addressFill, oldOverlay),
                    )
                }

                // Matching-tone pages keep full glyph contrast; on opposite-tone pages the text
                // carries an opposite-tone shadow (checked below) so the glyph stays readable.
                val darkest = darkest(address)
                val brightest = brightest(address)
                if ((!dark && name == "white") || (dark && name == "black")) {
                    val contrast = maxOf(contrast(darkest, expected), contrast(brightest, expected))
                    assertTrue("$label glyph contrast $contrast", contrast >= 4.5f)
                }
                if (!dark) {
                    assertTrue("$label dark glyph missing", darkest.luminance() < 0.2f)
                    assertTrue("$label shadow should be light, was ${textShadow.color}", textShadow.color.luminance() > 0.8f)
                    assertTrue("$label shadow alpha ${textShadow.color.alpha}", textShadow.color.alpha >= 0.8f)
                } else {
                    assertTrue("$label bright glyph missing", brightest.luminance() > 0.55f)
                    assertTrue("$label shadow should be dark, was ${textShadow.color}", textShadow.color.luminance() < 0.1f)
                    assertTrue("$label shadow alpha ${textShadow.color.alpha}", textShadow.color.alpha >= 0.55f)
                }
            }
        }

        // Reduce transparency (and low power) falls back to the opaque surface token, not the glass tint.
        for (dark in listOf(false, true)) {
            compose.runOnIdle {
                darkTheme = dark
                reduceTransparency = true
                page = Color(0xFF2563EB)
            }
            compose.waitForIdle()
            val label = "${if (dark) "dark" else "light"} solid fallback"
            assertEquals("$label stays opaque", 1f, tint.alpha, 0f)
            assertEquals("$label uses the surface token", surface, tint)
            val address = compose.onNodeWithTag("browser_address").captureToImage().toPixelMap()
            val fill = average(address, left = 0.30f, right = 0.70f, top = 0.10f, bottom = 0.20f)
            assertColorNear(label, fill, surface, 14f)
        }
    }

    private fun average(pixels: PixelMap, left: Float, right: Float, top: Float, bottom: Float): Color {
        val x0 = (pixels.width * left).toInt()
        val x1 = (pixels.width * right).toInt().coerceAtMost(pixels.width)
        val y0 = (pixels.height * top).toInt()
        val y1 = (pixels.height * bottom).toInt().coerceAtMost(pixels.height)
        var r = 0f
        var g = 0f
        var b = 0f
        var count = 0
        for (y in y0 until y1) {
            for (x in x0 until x1) {
                val color = pixels[x, y]
                r += color.red
                g += color.green
                b += color.blue
                count++
            }
        }
        return Color(r / count, g / count, b / count)
    }

    private fun darkest(pixels: PixelMap): Color {
        var best = pixels[0, 0]
        for (y in 0 until pixels.height) for (x in 0 until pixels.width) {
            val color = pixels[x, y]
            if (color.luminance() < best.luminance()) best = color
        }
        return best
    }

    private fun brightest(pixels: PixelMap): Color {
        var best = pixels[0, 0]
        for (y in 0 until pixels.height) for (x in 0 until pixels.width) {
            val color = pixels[x, y]
            if (color.luminance() > best.luminance()) best = color
        }
        return best
    }

    private fun assertColorNear(label: String, actual: Color, expected: Color, tolerance: Float) {
        assertTrue(
            "$label: actual=$actual expected=$expected distance=${distance(actual, expected)}",
            distance(actual, expected) <= tolerance,
        )
    }

    private fun distance(a: Color, b: Color): Float {
        val dr = abs(a.red - b.red)
        val dg = abs(a.green - b.green)
        val db = abs(a.blue - b.blue)
        return maxOf(dr, dg, db) * 255f
    }

    private fun contrast(a: Color, b: Color): Float {
        val (light, dark) = listOf(a.luminance(), b.luminance()).sortedDescending()
        return (light + 0.05f) / (dark + 0.05f)
    }

    private object NoActions : BrowserScreenActions {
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
