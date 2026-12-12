package io.toolbox.host.browser

/** A short-lived menu selection, never a second history store or a URL to reload. */
internal data class BrowserHistoryEntry(
    val index: Int,
    val currentIndex: Int,
    val currentUrl: String,
    val url: String,
    val host: String,
    val title: String,
) {
    val steps: Int get() = index - currentIndex

    // A redirect or history.replaceState can change the stack while the menu is open.
    fun matches(position: Int, origin: String?, target: String?): Boolean =
        position == currentIndex && origin == currentUrl && target == url
}

/** Request only the nearest entries. Preserve their real offsets even if intervening URLs are skipped. */
internal fun browserHistoryEntries(
    size: Int,
    currentIndex: Int,
    currentUrl: String?,
    item: (Int) -> Pair<String, String>?,
): List<BrowserHistoryEntry> {
    if (currentIndex !in 0 until size || currentUrl == null) return emptyList()
    return buildList {
        for (direction in listOf(-1, 1)) {
            for (distance in 1..8) {
                val index = currentIndex + distance * direction
                if (index !in 0 until size) break
                val (url, title) = item(index) ?: continue
                val host = BrowserWebUrl.host(url) ?: continue
                // Avoid displaying long raw URLs as titles. Include the actual host on every row.
                val label = title.trim().takeUnless { it.isBlank() || it == url }?.take(160) ?: host
                add(BrowserHistoryEntry(index, currentIndex, currentUrl, url, host, label))
            }
        }
    }
}
