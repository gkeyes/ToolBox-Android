package io.toolbox.host.browser

internal enum class BrowserUserAgentMode(
    val storageValue: String,
    val shortLabel: String,
) {
    AndroidWebView("android_webview", "Android WebView"),
    DesktopChrome("desktop_chrome", "Desktop Chrome");

    companion object {
        // Chrome Mobile spoofing was removed: it paired a fake Chrome UA/Client Hints with a
        // WebView JS fingerprint, which WAF/Cloudflare sites reject. Legacy "chrome_mobile"
        // and "chrome_mobile_v2" values fall through to the honest Android WebView identity.
        fun fromStored(value: String?): BrowserUserAgentMode =
            entries.firstOrNull { it.storageValue == value } ?: AndroidWebView
    }
}

internal data class BrowserUserAgentProfile(
    val userAgent: String,
    val mobile: Boolean,
    val platform: String,
    val chromeVersion: String?,
    val overrideMetadata: Boolean,
)

internal object BrowserUserAgentPolicy {
    private val chromeVersionPattern = Regex("""Chrome/([^\s]+)""")

    fun profile(mode: BrowserUserAgentMode, defaultUserAgent: String): BrowserUserAgentProfile {
        val chromeVersion = chromeVersion(defaultUserAgent)
        return when (mode) {
            BrowserUserAgentMode.AndroidWebView -> BrowserUserAgentProfile(
                userAgent = defaultUserAgent,
                mobile = true,
                platform = "Android",
                chromeVersion = chromeVersion,
                overrideMetadata = false,
            )
            BrowserUserAgentMode.DesktopChrome -> BrowserUserAgentProfile(
                userAgent = desktopChrome(chromeVersion),
                mobile = false,
                platform = "Linux",
                chromeVersion = chromeVersion,
                overrideMetadata = true,
            )
        }
    }

    fun desktopChrome(chromeVersion: String?): String {
        val version = chromeVersion?.takeIf { it.isNotBlank() } ?: "125.0.0.0"
        return "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 " +
            "(KHTML, like Gecko) Chrome/$version Safari/537.36"
    }

    fun chromeVersion(userAgent: String): String? =
        chromeVersionPattern.find(userAgent)?.groupValues?.getOrNull(1)?.takeIf { it.isNotBlank() }
}
