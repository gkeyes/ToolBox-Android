package io.toolbox.host.ui

import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HostWidthLayoutTest {
    @Test fun routeGuttersAndColumnsAdaptAcrossTheWidthMatrix() {
        val widths = listOf(320, 420, 720, 1040)
        val layouts = widths.map { hostRouteLayoutFor(it.dp) }
        assertEquals(16f, layouts[0].horizontalContentPadding.value, 0.01f)
        assertEquals(16f, layouts[1].horizontalContentPadding.value, 0.01f)
        assertEquals(28f, layouts[2].horizontalContentPadding.value, 0.01f)
        assertEquals(40f, layouts[3].horizontalContentPadding.value, 0.01f)
        assertEquals(listOf(true, true, false, false), layouts.map { it.isCompact })
        assertEquals(listOf(16f, 16f, 16f, 24f), layouts.map { it.verticalContentPadding.value })

        // Home grid earns more columns with width but stays capped for readable tiles.
        assertTrue(homeGridColumnCount(288f, 1f) in 1..8)
        assertTrue(homeGridColumnCount(388f, 1f) in 1..8)
        assertTrue(homeGridColumnCount(664f, 1f) > 4)
        assertEquals(8, homeGridColumnCount(960f, 1f))
        assertTrue(homeGridColumnCount(960f, 2f) < homeGridColumnCount(960f, 1f))
        assertEquals(4, homeFolderColumnCount(960f, 1f))
    }

    @Test fun singleRunningCardFillsAvailableWidthAtEveryBreakpoint() {
        for (width in listOf(320, 420, 720, 1040)) {
            val layout = hostRouteLayoutFor(width.dp)
            val available = width.dp - layout.horizontalContentPadding * 2f
            assertEquals(
                "single running card should fill width $width",
                available.value,
                runningToolsCardWidth(available, 1).value,
                0.01f,
            )
        }
    }

    @Test fun multipleRunningCardsShareWideRowsWithoutOverflow() {
        // 720dp route: two 328dp cards fill the row; three cards fit two plus a peek.
        val width720 = 720.dp - hostRouteLayoutFor(720.dp).horizontalContentPadding * 2f
        assertEquals(328f, runningToolsCardWidth(width720, 2).value, 0.01f)
        assertEquals(318f, runningToolsCardWidth(width720, 3).value, 0.01f)

        // 1040dp route: two 476dp cards; three ~315dp cards; four 308dp cards with a 20dp peek.
        val width1040 = 1040.dp - hostRouteLayoutFor(1040.dp).horizontalContentPadding * 2f
        assertEquals(476f, runningToolsCardWidth(width1040, 2).value, 0.01f)
        assertEquals(314.66f, runningToolsCardWidth(width1040, 3).value, 0.5f)
        assertEquals(308f, runningToolsCardWidth(width1040, 4).value, 0.01f)

        for (count in 2..6) {
            val card = runningToolsCardWidth(width1040, count)
            assertTrue("card $card should stay in 160..520 for count $count", card.value in 160f..520f)
            val visible = ((width1040 + 8.dp) / (276.dp + 8.dp)).toInt().coerceIn(1, count)
            val row = card * visible.toFloat() + 8.dp * (visible - 1).toFloat()
            assertTrue("count $count row $row must not overflow $width1040", row <= width1040)
        }
        assertFalse(runningToolsCardWidth(320.dp, 0).value.isNaN())
    }
}
