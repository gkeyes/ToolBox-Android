package io.toolbox.host.browser

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BrowserHistoryTest {
    @Test fun jumpKeepsStackOffsetAndOmitsNonPages() {
        val entries = browserHistoryEntries(7, 3, "https://news.example/current") {
            when (it) {
                1 -> null
                4 -> "about:blank" to ""
                5 -> "https://new.example/story?id=42" to "https://new.example/story?id=42"
                else -> "https://news.example/$it" to "Article $it"
            }
        }
        assertEquals(listOf(-1, -3, 2, 3), entries.map { it.steps })
        assertEquals("new.example", entries[2].title)
        assertEquals("Article 2", entries.first().title)
    }

    @Test fun staleHistoryCannotNavigateToDifferentEntry() {
        val entry = browserHistoryEntries(2, 0, "https://news.example/a") {
            "https://news.example/b" to "B"
        }.single()
        assertTrue(entry.matches(0, entry.currentUrl, entry.url))
        assertFalse(entry.matches(1, entry.currentUrl, entry.url))
        assertFalse(entry.matches(0, "https://news.example/c", entry.url))
        assertFalse(entry.matches(0, entry.currentUrl, "https://news.example/other"))
        assertFalse(entry.matches(0, entry.currentUrl, null))
    }

    @Test fun largeHistoriesStayBoundedAndMissingStacksAreIgnored() {
        var requests = 0
        val entries = browserHistoryEntries(5000, 300, "https://news.example/300") {
            requests++
            "https://news.example/$it" to ""
        }
        assertEquals(16, requests)
        assertEquals(16, entries.size)
        assertTrue(browserHistoryEntries(0, -1, null) { error("Unexpected read") }.isEmpty())
    }
}
