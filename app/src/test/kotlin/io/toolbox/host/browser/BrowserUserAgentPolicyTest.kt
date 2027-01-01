package io.toolbox.host.browser

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BrowserUserAgentPolicyTest {
    private val defaultWebView =
        "Mozilla/5.0 (Linux; Android 10; K; wv) AppleWebKit/537.36 " +
            "(KHTML, like Gecko) Version/4.0 Chrome/125.0.6422.147 Mobile Safari/537.36"

    @Test fun defaultModeIsAndroidWebViewAndLegacyChromeMigrates() {
        assertEquals(BrowserUserAgentMode.AndroidWebView, BrowserUserAgentMode.fromStored(null))
        assertEquals(BrowserUserAgentMode.AndroidWebView, BrowserUserAgentMode.fromStored("unknown"))
        // Chrome Mobile spoofing was removed; both stored legacy values migrate to WebView.
        assertEquals(BrowserUserAgentMode.AndroidWebView, BrowserUserAgentMode.fromStored("chrome_mobile"))
        assertEquals(BrowserUserAgentMode.AndroidWebView, BrowserUserAgentMode.fromStored("chrome_mobile_v2"))
        assertEquals(BrowserUserAgentMode.AndroidWebView, BrowserUserAgentMode.fromStored("android_webview"))
        assertEquals(BrowserUserAgentMode.DesktopChrome, BrowserUserAgentMode.fromStored("desktop_chrome"))
        assertEquals(
            listOf(BrowserUserAgentMode.AndroidWebView, BrowserUserAgentMode.DesktopChrome),
            BrowserUserAgentMode.entries,
        )
    }

    @Test fun webViewModePreservesSystemIdentity() {
        val profile = BrowserUserAgentPolicy.profile(BrowserUserAgentMode.AndroidWebView, defaultWebView)

        assertEquals(defaultWebView, profile.userAgent)
        assertFalse(profile.overrideMetadata)
    }

    @Test fun desktopModeUsesCurrentChromiumVersionAndDropsMobileIdentity() {
        val profile = BrowserUserAgentPolicy.profile(BrowserUserAgentMode.DesktopChrome, defaultWebView)

        assertEquals(
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 " +
                "(KHTML, like Gecko) Chrome/125.0.6422.147 Safari/537.36",
            profile.userAgent,
        )
        assertFalse(profile.mobile)
        assertEquals("Linux", profile.platform)
        assertTrue(profile.overrideMetadata)
    }
}
