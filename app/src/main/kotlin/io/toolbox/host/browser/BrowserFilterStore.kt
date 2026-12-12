package io.toolbox.host.browser

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/** Browser-process-only settings; no tool runtime storage or webpage bridge is exposed. */
class BrowserFilterStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("browser_filters_v1", Context.MODE_PRIVATE)

    // SharedPreferences.apply() changes the in-process value immediately. Compare
    // that exact value, so other browser windows and clearing data invalidate the cache.
    private var lastEncoded: String? = null
    private var lastRules: List<BrowserFilterRule> = emptyList()
    private var indexed: BrowserFilterSnapshot? = null

    private fun decode(encoded: String): List<BrowserFilterRule> {
        if (encoded == lastEncoded) return lastRules
        val rules = runCatching {
            val array = JSONArray(encoded)
            (0 until minOf(array.length(), BrowserFilterValidation.MAX_RULES)).mapNotNull { i ->
                runCatching {
                    val row = array.getJSONObject(i)
                    BrowserFilterValidation.normalize(BrowserFilterRule(
                        id = row.getString("id"), site = row.getString("site"), value = row.getString("value"),
                        kind = BrowserFilterKind.valueOf(row.getString("kind")),
                        source = BrowserFilterSource.valueOf(row.getString("source")), enabled = row.optBoolean("enabled", true),
                    ))
                }.getOrNull()
            }.distinctBy { it.id }
        }.getOrDefault(emptyList())
        lastEncoded = encoded
        lastRules = rules
        return rules
    }

    @Synchronized
    fun read(): BrowserFilterSnapshot {
        val rules = decode(prefs.getString("rules", "[]") ?: "[]")
        val enabled = prefs.getBoolean("enabled", true)
        val builtIn = prefs.getBoolean("builtIn", true)
        val exceptions = prefs.getStringSet("exceptions", emptySet()).orEmpty()
        // Rule indexes are immutable. A save checks the current state several times,
        // so avoid rebuilding the site maps on every check.
        indexed?.let { cached ->
            if (cached.rules === rules && cached.enabled == enabled &&
                cached.builtIn == builtIn && cached.exceptions == exceptions) return cached
        }
        return BrowserFilterSnapshot(enabled, builtIn, exceptions.toSet(), rules).also { indexed = it }
    }

    private fun encode(rules: List<BrowserFilterRule>): String {
        lastEncoded?.let { if (rules == lastRules) return it }
        val rows = JSONArray()
        rules.forEach { rule ->
            rows.put(JSONObject().put("id", rule.id).put("site", rule.site).put("value", rule.value)
                .put("kind", rule.kind.name).put("source", rule.source.name).put("enabled", rule.enabled))
        }
        val encoded = rows.toString()
        lastEncoded = encoded
        lastRules = rules.toList()
        return encoded
    }

    @Synchronized
    fun write(snapshot: BrowserFilterSnapshot) {
        prefs.edit().putBoolean("enabled", snapshot.enabled).putBoolean("builtIn", snapshot.builtIn)
            .putStringSet("exceptions", snapshot.exceptions).putString("rules", encode(snapshot.rules)).apply()
    }
}
