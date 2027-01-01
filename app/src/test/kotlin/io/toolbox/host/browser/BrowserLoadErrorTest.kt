package io.toolbox.host.browser

import android.webkit.WebViewClient
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BrowserLoadErrorTest {
    @Test fun abortedNavigationsAreNotLoadFailures() {
        assertTrue(BrowserLoadError.isAborted("net::ERR_ABORTED"))
        assertTrue(BrowserLoadError.isAborted("net::err_aborted (-3)"))
        assertFalse(BrowserLoadError.isAborted("net::ERR_NAME_NOT_RESOLVED"))
        assertFalse(BrowserLoadError.isAborted("net::ERR_CONNECTION_RESET"))
        assertFalse(BrowserLoadError.isAborted(null))
    }

    @Test fun descriptionShowsReasonHostAndRawErrorCode() {
        val dns = BrowserLoadError.describe(
            WebViewClient.ERROR_HOST_LOOKUP,
            "net::ERR_NAME_NOT_RESOLVED",
            "https://missing.example.test/a",
        )
        assertTrue(dns.contains("无法解析网站域名"))
        assertTrue(dns.contains("missing.example.test"))
        assertTrue(dns.contains("net::ERR_NAME_NOT_RESOLVED"))
        assertTrue(dns.contains("-2"))

        val reset = BrowserLoadError.describe(
            WebViewClient.ERROR_CONNECT,
            "net::ERR_CONNECTION_RESET",
            "https://blocked.example/",
        )
        assertTrue(reset.contains("服务器拒绝或中断了连接"))
        assertTrue(reset.contains("blocked.example"))
        assertTrue(reset.contains("ERR_CONNECTION_RESET"))

        val timeout = BrowserLoadError.describe(WebViewClient.ERROR_TIMEOUT, "net::ERR_TIMED_OUT", null)
        assertTrue(timeout.contains("连接超时"))
        assertTrue(timeout.contains("ERR_TIMED_OUT"))

        val unknown = BrowserLoadError.describe(WebViewClient.ERROR_UNKNOWN, null, "not a url")
        assertTrue(unknown.contains("网页加载失败"))
        assertTrue(unknown.contains("错误码 -1"))
    }

    @Test fun onlyConnectionStyleFailuresMayRetryWithWebViewIdentity() {
        assertTrue(BrowserLoadError.canRetryWithWebViewUserAgent(WebViewClient.ERROR_CONNECT, "net::ERR_CONNECTION_RESET"))
        assertTrue(BrowserLoadError.canRetryWithWebViewUserAgent(WebViewClient.ERROR_IO, "net::ERR_EMPTY_RESPONSE"))
        assertTrue(BrowserLoadError.canRetryWithWebViewUserAgent(WebViewClient.ERROR_UNKNOWN, "net::ERR_HTTP2_PROTOCOL_ERROR"))
        assertTrue(BrowserLoadError.canRetryWithWebViewUserAgent(WebViewClient.ERROR_CONNECT, null))
        assertFalse(BrowserLoadError.canRetryWithWebViewUserAgent(WebViewClient.ERROR_HOST_LOOKUP, "net::ERR_NAME_NOT_RESOLVED"))
        assertFalse(BrowserLoadError.canRetryWithWebViewUserAgent(WebViewClient.ERROR_TIMEOUT, "net::ERR_TIMED_OUT"))
        assertFalse(BrowserLoadError.canRetryWithWebViewUserAgent(WebViewClient.ERROR_UNSUPPORTED_SCHEME, "net::ERR_UNSUPPORTED_SCHEME"))
        assertFalse(BrowserLoadError.canRetryWithWebViewUserAgent(WebViewClient.ERROR_FAILED_SSL_HANDSHAKE, "net::ERR_SSL_PROTOCOL_ERROR"))
    }
}
