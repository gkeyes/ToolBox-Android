package io.toolbox.host.browser

import java.net.IDN
import java.util.Locale
import java.util.UUID
import java.util.concurrent.CountDownLatch

enum class BrowserFilterKind { Cosmetic, NetworkHost }
enum class BrowserFilterSource { Picker, Manual }

data class BrowserFilterRule(
    val id: String = UUID.randomUUID().toString(),
    val site: String,
    val value: String,
    val kind: BrowserFilterKind = BrowserFilterKind.Cosmetic,
    val source: BrowserFilterSource = BrowserFilterSource.Manual,
    val enabled: Boolean = true,
)

/** Immutable snapshots are read on WebView's request threads without disk I/O. */
data class BrowserFilterSnapshot(
    val enabled: Boolean = true,
    val builtIn: Boolean = true,
    val exceptions: Set<String> = emptySet(),
    val rules: List<BrowserFilterRule> = emptyList(),
) {
    private val networkHostsBySite: Map<String, Set<String>> = rules.asSequence()
        .filter { it.enabled && it.kind == BrowserFilterKind.NetworkHost }
        .groupBy(BrowserFilterRule::site, BrowserFilterRule::value)
        .mapValues { (_, hosts) -> hosts.toSet() }

    private val selectorsBySite = rules.asSequence()
        .filter { it.enabled && it.kind == BrowserFilterKind.Cosmetic }
        .groupBy(BrowserFilterRule::site, BrowserFilterRule::value)

    fun active(site: String) = site.isNotEmpty() && enabled && site !in exceptions
    fun selectors(site: String): List<String> = if (!active(site)) emptyList() else
        selectorsBySite[site].orEmpty()

    fun blocks(site: String, requestUrl: String, mainFrame: Boolean): Boolean {
        if (mainFrame || !active(site)) return false
        val custom = networkHostsBySite[site].orEmpty()
        if (!builtIn && custom.isEmpty()) return false
        val host = BrowserFilterValidation.urlHost(requestUrl) ?: return false
        return (builtIn && containsHostOrParent(BUILT_IN_HOSTS, host)) ||
            containsHostOrParent(custom, host)
    }

    companion object {
        // Deliberately small first-party-maintained baseline, not an EasyList compatibility claim.
        private val BUILT_IN_HOSTS = setOf("doubleclick.net", "googlesyndication.com", "googleadservices.com", "adservice.google.com")
        val builtInRuleCount: Int get() = BUILT_IN_HOSTS.size

        private fun containsHostOrParent(blocked: Set<String>, host: String): Boolean {
            if (blocked.isEmpty()) return false
            if (host in blocked) return true
            var dot = host.indexOf('.')
            while (dot >= 0) {
                if (host.substring(dot + 1) in blocked) return true
                dot = host.indexOf('.', dot + 1)
            }
            return false
        }
    }
}

object BrowserFilterValidation {
    const val MAX_RULES = 500
    const val MAX_SELECTOR_LENGTH = 1024

    /** Site and blocked-request hosts may contain underscores like the pages they belong to, so no STD3 rules. */
    fun host(value: String): String? = runCatching {
        val raw = value.trim().trimEnd('.')
        if (raw.isEmpty() || raw.any { it in "/:?#@*\\" || it.isWhitespace() }) return null
        val normalized = IDN.toASCII(raw).lowercase(Locale.ROOT)
            .takeIf { name -> name.all { it in 'a'..'z' || it in '0'..'9' || it in "-._" } } ?: return null
        if (normalized.length > 253 || normalized.split('.').any { it.isEmpty() || it.length > 63 }) null else normalized
    }.getOrNull()

    /** IPv6-literal pages can't be written as filter sites, so they stay outside filtering rather than offer an editor that can't save. */
    fun urlHost(value: String): String? = BrowserWebUrl.host(value)?.takeUnless { it.startsWith('[') }?.let { raw ->
        runCatching { IDN.toASCII(raw.trimEnd('.')).lowercase(Locale.ROOT) }.getOrNull()
    }

    /** CSS is emitted into a style sheet, so reject declaration/rule injection before DOM validation. */
    fun selectorAllowed(value: String): Boolean = value.isNotBlank() && value.length <= MAX_SELECTOR_LENGTH &&
        value.none { it in "{};@\u0000\r\n" } &&
        !value.contains("/*") && !value.contains("*/") &&
        value.split(',').none { it.trim().lowercase(Locale.ROOT) in setOf("*", "html", "body", ":root") }

    fun normalize(rule: BrowserFilterRule): BrowserFilterRule? {
        val site = host(rule.site) ?: return null
        val value = when (rule.kind) {
            BrowserFilterKind.Cosmetic -> rule.value.trim().takeIf(::selectorAllowed)
            BrowserFilterKind.NetworkHost -> host(rule.value)
        } ?: return null
        return rule.copy(site = site, value = value)
    }
}

/** Filter state shared with WebView network threads. A background read applies only when no local
 * change happened since it started; request interception waits for the first stored snapshot. */
internal class BrowserFilterEngine {
    private val lock = Any()
    private val loaded = CountDownLatch(1)
    private var revision = 0L
    @Volatile private var value = BrowserFilterSnapshot()

    fun revision(): Long = synchronized(lock) { revision }
    fun isCurrent(token: Long): Boolean = synchronized(lock) { revision == token }

    /** Applies [read] if nothing changed since [token]; returns the new revision, or null when it was dropped. */
    fun offer(token: Long, read: BrowserFilterSnapshot?): Long? {
        try {
            synchronized(lock) {
                if (read == null || revision != token) return null
                value = read
                return ++revision
            }
        } finally {
            loaded.countDown()
        }
    }

    fun replace(snapshot: BrowserFilterSnapshot) {
        synchronized(lock) { value = snapshot; revision++ }
        loaded.countDown()
    }

    /** Releases waiting network threads even if a read was canceled before it ran. */
    fun release() = loaded.countDown()

    fun awaitLoaded(): BrowserFilterSnapshot { loaded.await(); return value }
}
