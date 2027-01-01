package io.toolbox.host.browser

import android.app.DownloadManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Environment
import android.os.SystemClock
import android.webkit.CookieManager
import android.webkit.SafeBrowsingResponse
import android.webkit.URLUtil
import android.webkit.WebResourceRequest
import android.webkit.WebView

/** Plain-browser navigation: links open directly and downloads start without host confirmations. */
internal class BrowserNavigationController(
    private val context: Context,
    private val isCurrentPage: (WebView) -> Boolean,
    private val navigate: (WebView, String) -> Unit,
    private val notify: (String) -> Unit,
) {
    val hasPrompt: Boolean get() = false
    /** When the page was last tapped; WebView may report no gesture for a request a tap started. */
    private var lastTapAt = Long.MIN_VALUE / 2

    fun pageTapped() { lastTapAt = SystemClock.uptimeMillis() }

    /** Returns false for navigations that the engine should perform without host rewriting. */
    fun handle(page: WebView, request: WebResourceRequest): Boolean {
        if (!isCurrentPage(page)) return true
        val url = request.url.toString()
        return when (BrowserLinkPolicy.classify(url)) {
            BrowserLinkKind.Web -> false
            BrowserLinkKind.External -> {
                val userTap = request.hasGesture() || SystemClock.uptimeMillis() - lastTapAt < RecentTapMillis
                if (request.isForMainFrame || userTap) openExternal(page, url)
                true
            }
            BrowserLinkKind.Unsupported -> {
                if (request.isForMainFrame) notify("此链接不是可浏览的网页地址。")
                true
            }
        }
    }

    private fun openExternal(page: WebView, url: String) {
        val parsed = runCatching { Intent.parseUri(url, Intent.URI_INTENT_SCHEME) }.getOrNull()
        val target = parsed?.data ?: Uri.parse(url)
        val fallback = parsed?.getStringExtra("browser_fallback_url")?.let {
            BrowserWebUrl.valid(it)
        }
        val kind = BrowserLinkPolicy.classify(target.toString())
        if (kind == BrowserLinkKind.Unsupported || target.scheme == "intent") {
            if (fallback != null) navigate(page, fallback)
            else notify("此应用链接没有有效的目标地址。")
            return
        }
        try {
            val intent = Intent(Intent.ACTION_VIEW, target).addCategory(Intent.CATEGORY_BROWSABLE)
            parsed?.`package`?.let(intent::setPackage)
            context.startActivity(intent)
        } catch (_: android.content.ActivityNotFoundException) {
            if (fallback != null) navigate(page, fallback)
            else notify("未安装能够打开此链接的应用。")
        } catch (_: SecurityException) {
            if (fallback != null) navigate(page, fallback)
            else notify("系统未允许打开此应用链接。")
        }
    }

    fun safeBrowsing(page: WebView, request: WebResourceRequest, response: SafeBrowsingResponse) {
        response.proceed(false)
    }

    fun download(page: WebView, url: String, userAgent: String, disposition: String?, mime: String?) {
        if (!isCurrentPage(page)) return
        if (BrowserWebUrl.host(url) == null) {
            notify("此下载由网页临时生成，系统下载器无法接管；可在系统浏览器中完成。")
            return
        }
        val filename = URLUtil.guessFileName(url, disposition, mime)
            .replace('/', '_').replace('\\', '_').filterNot(Char::isISOControl).take(180).ifBlank { "download" }
        runCatching {
            val request = DownloadManager.Request(Uri.parse(url))
                .setTitle(filename)
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, filename)
            if (!mime.isNullOrBlank()) request.setMimeType(mime)
            if (userAgent.isNotBlank()) request.addRequestHeader("User-Agent", userAgent)
            CookieManager.getInstance().getCookie(url)?.takeIf { it.isNotBlank() }?.let {
                request.addRequestHeader("Cookie", it)
            }
            context.getSystemService(DownloadManager::class.java).enqueue(request)
        }.onFailure { notify("系统下载器未能开始下载，可从菜单使用系统浏览器。") }
    }

    fun cancelPage(page: WebView) = Unit

    @Suppress("unused")
    @androidx.compose.runtime.Composable
    fun Prompt() = Unit
}

/** One key per app a page can hand off to: the intent's package when it names one, else its scheme. */
internal fun externalTargetKey(scheme: String?, packageName: String?): String =
    packageName?.takeIf { it.isNotBlank() }?.let { "package:$it" } ?: "scheme:${scheme.orEmpty().lowercase()}"

/** How long after a tap on the page an app-link request still counts as the user's. */
private const val RecentTapMillis = 2_000L
