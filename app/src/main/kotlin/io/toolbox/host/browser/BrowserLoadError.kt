package io.toolbox.host.browser

import android.webkit.WebViewClient

/**
 * Turns Chromium/WebView main-frame load failures into a readable reason while keeping
 * the raw WebView error code and description available on the error page.
 */
internal object BrowserLoadError {
    /**
     * Chromium reports a provisional main-frame load that a newer navigation replaced
     * (redirect, script navigation, external scheme handoff) as ERR_ABORTED. It is not
     * a load failure and must never replace the page with the error overlay.
     */
    fun isAborted(description: CharSequence?): Boolean =
        description?.toString()?.contains("ERR_ABORTED", ignoreCase = true) == true

    /**
     * True for connection failures a WAF/Cloudflare-style fingerprint rejection can
     * produce (reset/closed/empty/HTTP2/QUIC/blocked). DNS, timeout, offline and TLS
     * failures are excluded so a retry can never double a long wait.
     */
    fun canRetryWithWebViewUserAgent(errorCode: Int, description: CharSequence?): Boolean {
        val text = description?.toString().orEmpty()
        if (text.isNotEmpty()) return CONNECTION_REJECTION.containsMatchIn(text)
        return errorCode == WebViewClient.ERROR_CONNECT || errorCode == WebViewClient.ERROR_IO
    }

    fun describe(errorCode: Int, description: CharSequence?, url: String?): String {
        val raw = description?.toString()?.trim().orEmpty()
        val lower = raw.lowercase()
        val reason = when {
            "err_name_not_resolved" in lower || errorCode == WebViewClient.ERROR_HOST_LOOKUP ->
                "无法解析网站域名，请检查网络或网址。"
            "err_timed_out" in lower || "err_connection_timed_out" in lower || errorCode == WebViewClient.ERROR_TIMEOUT ->
                "连接超时，请稍后重试。"
            "err_connection_refused" in lower || "err_connection_reset" in lower ||
                "err_connection_closed" in lower || errorCode == WebViewClient.ERROR_CONNECT ->
                "服务器拒绝或中断了连接。"
            "err_ssl" in lower || "err_cert" in lower || "err_bad_ssl" in lower ||
                errorCode == WebViewClient.ERROR_FAILED_SSL_HANDSHAKE ->
                "安全连接（TLS/证书）失败。"
            "err_too_many_redirects" in lower || "err_redirect" in lower ||
                errorCode == WebViewClient.ERROR_REDIRECT_LOOP ->
                "重定向次数过多，网页无法打开。"
            "err_unsupported_scheme" in lower || errorCode == WebViewClient.ERROR_UNSUPPORTED_SCHEME ->
                "不支持此链接协议。"
            "err_bad_url" in lower || errorCode == WebViewClient.ERROR_BAD_URL ->
                "网址格式无效。"
            "err_proxy" in lower -> "系统代理连接失败，请检查代理设置。"
            "err_internet_disconnected" in lower || "err_network_changed" in lower ||
                "err_address_unreachable" in lower -> "网络不可用或连接已中断。"
            "err_blocked_by" in lower || "err_http2" in lower || "err_quic" in lower ||
                "err_failed" in lower || "err_empty_response" in lower ||
                "err_content_length_mismatch" in lower || "err_invalid_http_response" in lower ->
                "连接被网站或网络中断（可能被安全策略拦截）。"
            else -> "网页加载失败，请检查网络后重试。"
        }
        val host = url?.let { BrowserWebUrl.host(it) }.orEmpty()
        val code = if (raw.isNotEmpty()) "$raw（错误码 $errorCode）" else "错误码 $errorCode"
        return buildString {
            append(reason)
            append('\n')
            if (host.isNotEmpty()) {
                append(host)
                append(" · ")
            }
            append(code)
        }
    }

    private val CONNECTION_REJECTION = Regex(
        "err_connection_reset|err_connection_closed|err_connection_refused|err_empty_response|" +
            "err_http2_protocol_error|err_quic_protocol_error|err_blocked_by|err_failed|" +
            "err_content_length_mismatch|err_invalid_http_response",
        RegexOption.IGNORE_CASE,
    )
}
