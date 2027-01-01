package io.toolbox.host.browser

import android.net.http.SslError
import android.webkit.SslErrorHandler
import android.webkit.WebView

/** Plain-browser TLS behavior: certificate errors continue without a host dialog. */
internal class BrowserSslController {
    fun handle(view: WebView, handler: SslErrorHandler, failure: SslError) {
        handler.proceed()
    }

    fun onNavigationRequested(view: WebView, url: String? = null) = Unit
    fun onDestroyPage(view: WebView) = Unit
}
