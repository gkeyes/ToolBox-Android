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

    @Synchronized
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
            }
        }.getOrDefault(emptyList())
        lastEncoded = encoded
        lastRules = rules
        return rules
    }

    fun read(): BrowserFilterSnapshot {
        val rules = decode(prefs.getString("rules", "[]") ?: "[]")
        return BrowserFilterSnapshot(
            enabled = prefs.getBoolean("enabled", true), builtIn = prefs.getBoolean("builtIn", true),
            exceptions = prefs.getStringSet("exceptions", emptySet()).orEmpty().toSet(), rules = rules,
        )
    }

    @Synchronized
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

    fun write(snapshot: BrowserFilterSnapshot) {
        prefs.edit().putBoolean("enabled", snapshot.enabled).putBoolean("builtIn", snapshot.builtIn)
            .putStringSet("exceptions", snapshot.exceptions).putString("rules", encode(snapshot.rules)).apply()
    }
}
