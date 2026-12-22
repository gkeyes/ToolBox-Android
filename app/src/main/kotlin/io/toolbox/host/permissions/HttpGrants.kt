package io.toolbox.host.permissions

import android.content.Context
import io.toolbox.core.data.ToolVersion
import io.toolbox.host.runtime.NetworkStreamCancellation
import java.net.URI
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/** Store the user's choice outside tool-controlled storage. Reinstalling or replacing
 * a bundle cannot silently extend a previous grant to the new code. */
internal class HttpGrants(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("http_origins", Context.MODE_PRIVATE)

    fun get(version: ToolVersion): HttpUrl? {
        val saved = prefs.getString(version.toolId, null) ?: return null
        return read(version, saved)
    }

    fun allow(version: ToolVersion, origin: HttpUrl) {
        require(parse(origin.toString()) == origin)
        prefs.edit().putString(version.toolId, encode(version, origin)).apply()
        NetworkStreamCancellation.cancel(version.toolId)
    }

    fun remove(toolId: String) {
        prefs.edit().remove(toolId).apply()
        NetworkStreamCancellation.cancel(toolId)
    }

    companion object {
        private fun prefix(v: ToolVersion) = "${v.toolId}|${v.versionCode}|${v.installedAt}|${v.integrityHash}|"
        internal fun encode(v: ToolVersion, url: HttpUrl) = prefix(v) + url
        internal fun read(v: ToolVersion, saved: String): HttpUrl? {
            val key = prefix(v)
            return if (saved.startsWith(key)) parse(saved.substring(key.length)) else null
        }

        fun parse(input: String): HttpUrl? {
            val value = input.trim()
            val uri = runCatching { URI(value) }.getOrNull() ?: return null
            if (!uri.scheme.equals("http", ignoreCase = true) || uri.host.isNullOrBlank() ||
                uri.rawUserInfo != null || uri.rawAuthority.endsWith(':') ||
                uri.rawPath !in listOf("", "/") || uri.rawQuery != null || uri.rawFragment != null
            ) return null
            return value.toHttpUrlOrNull()?.takeIf { it.scheme == "http" && it.port in 1..65535 }
        }
    }
}
