package io.toolbox.host.browser

import android.net.http.SslError
import android.webkit.SslErrorHandler
import android.webkit.WebView
import androidx.compose.runtime.Composable

/** Plain-browser TLS behavior: certificate errors continue without a host dialog. */
internal class BrowserSslController {
    val hasPrompt: Boolean get() = false

    fun handle(view: WebView, handler: SslErrorHandler, failure: SslError) {
        handler.proceed()
    }

    fun onNavigationRequested(view: WebView, url: String? = null) = Unit
    fun onNavigationStarted(view: WebView, url: String) = false
    fun onDestroyPage(view: WebView) = Unit

    @Composable
    fun Prompt(visible: Boolean = true) = Unit
}
