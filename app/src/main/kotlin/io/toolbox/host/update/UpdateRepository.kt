package io.toolbox.host.update

import android.content.Context
import io.toolbox.host.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.File
import java.io.IOException
import java.security.MessageDigest

internal open class UpdateCheckException(message: String) : IOException(message)

/** CI replaced the asset after the feed was read: it is gone or has new content, so read the feed again. */
internal class StaleAssetException(message: String) : UpdateCheckException(message)

/**
 * Reads the public GitHub releases of the host repository: the latest release is the stable
 * channel and the rolling [TestReleaseTag] prerelease is the test channel. No token is needed
 * for a public repository; all network and preference I/O runs on [Dispatchers.IO].
 */
internal class UpdateRepository(
    private val context: Context,
    client: OkHttpClient = OkHttpClient(),
    private val repository: String = BuildConfig.UPDATE_REPOSITORY,
) {
    // Keep release metadata and downloads HTTPS-only even when the standalone
    // browser needs to support legacy HTTP pages.
    private val client = client.newBuilder().followSslRedirects(false).build()

    private fun releaseRequest(url: String): Request {
        val endpoint = url.toHttpUrlOrNull()?.takeIf { it.isHttps }
            ?: throw UpdateCheckException("更新地址必须使用 HTTPS。")
        return Request.Builder().url(endpoint).build()
    }

    private val launchCheckMutex = Mutex()
    private val preferences by lazy { context.getSharedPreferences("toolbox_updates", Context.MODE_PRIVATE) }

    val installedBuild = InstalledBuild(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE, BuildConfig.BUILD_RUN_ID)

    suspend fun channel(): UpdateChannel = withContext(Dispatchers.IO) {
        preferences.getString(KeyChannel, null)?.let { saved -> UpdateChannel.entries.firstOrNull { it.name == saved } }
            ?: UpdateChannel.STABLE
    }

    suspend fun setChannel(channel: UpdateChannel) = withContext(Dispatchers.IO) {
        preferences.edit().putString(KeyChannel, channel.name).apply()
    }

    suspend fun checkOnLaunch(): Boolean = withContext(Dispatchers.IO) { preferences.getBoolean(KeyCheckOnLaunch, true) }

    suspend fun setCheckOnLaunch(enabled: Boolean) = withContext(Dispatchers.IO) {
        preferences.edit().putBoolean(KeyCheckOnLaunch, enabled).apply()
    }

    /** A failed automatic request has a shorter retry window than a successful check. */
    suspend fun launchCheck(now: Long? = null): ChannelFeed? = withContext(Dispatchers.IO) {
        launchCheckMutex.withLock {
            val attemptedAt = now ?: System.currentTimeMillis()
            if (!preferences.getBoolean(KeyCheckOnLaunch, true)) return@withLock null
            val selectedChannel = channel()
            val successKey = "$KeyLastSuccessfulLaunchCheck:${selectedChannel.name}"
            val lastSuccess = preferences.getLong(successKey, 0L)
            if (isRecentCheck(lastSuccess, attemptedAt, LaunchCheckIntervalMs)) return@withLock null
            val lastAttempt = preferences.getLong(KeyLastLaunchAttempt, 0L)
            if (isRecentCheck(lastAttempt, attemptedAt, LaunchRetryIntervalMs)) return@withLock null

            preferences.edit().putLong(KeyLastLaunchAttempt, attemptedAt).apply()
            val feed = fetch(selectedChannel)
            preferences.edit().putLong(successKey, attemptedAt).apply()
            feed.takeIf { preferences.getBoolean(KeyCheckOnLaunch, true) && channel() == selectedChannel }
        }
    }

    private fun isRecentCheck(timestamp: Long, now: Long, interval: Long): Boolean =
        timestamp > 0L && timestamp <= now && now - timestamp < interval

    suspend fun fetch(channel: UpdateChannel): ChannelFeed = withContext(Dispatchers.IO) {
        val stable = release("releases/latest")
        val test = if (channel == UpdateChannel.TEST) release("releases/tags/$TestReleaseTag") else null
        if (stable == null && test == null) throw UpdateCheckException("没有找到可用的发布版本。")
        val stableApp = stable?.let { UpdateFeedParser.app(it, receipt(it)) }
        val testApp = test?.let { UpdateFeedParser.app(it, receipt(it)) }
        val stableTools = stable?.let(UpdateFeedParser::tools).orEmpty()
        ChannelFeed(
            channel = channel,
            app = if (channel == UpdateChannel.TEST) testApp ?: stableApp else stableApp,
            tools = if (channel == UpdateChannel.TEST) {
                UpdateFeedParser.mergeTools(stableTools, test?.let(UpdateFeedParser::tools).orEmpty())
            } else {
                stableTools.sortedBy { it.slug }
            },
        )
    }

    /** Downloads [asset] into the private update cache and verifies its published SHA-256 before handing it off. */
    suspend fun download(asset: ReleaseAsset, onProgress: (Float?) -> Unit = {}): File {
        val expected = asset.sha256 ?: throw UpdateCheckException("缺少文件校验值，请重新检查更新后再试。")
        // Own the file until withContext has delivered it to the caller. Cancellation
        // during the return dispatch can otherwise discard an already verified file.
        var pending: File? = null
        try {
            return withContext(Dispatchers.IO) {
                val directory = File(context.cacheDir, UpdateCacheDirectory).apply { mkdirs() }
                val target = File.createTempFile("download-", "-${asset.name}", directory)
                pending = target
                val digest = MessageDigest.getInstance("SHA-256")
                client.newCall(releaseRequest(asset.url)).downloadCancellable { response ->
                    if (response.code == 404) throw StaleAssetException("文件已被新构建替换，请重新检查更新。")
                    if (!response.isSuccessful) throw UpdateCheckException("下载失败（HTTP ${response.code}）。")
                    val body = response.body
                    val total = body.contentLength().takeIf { it > 0 } ?: asset.size.takeIf { it > 0 }
                    body.byteStream().use { input ->
                        target.outputStream().use { output ->
                            val buffer = ByteArray(64 * 1024)
                            var received = 0L
                            var lastPercent: Int? = null
                            while (true) {
                                ensureActive()
                                val read = input.read(buffer)
                                if (read < 0) break
                                output.write(buffer, 0, read)
                                digest.update(buffer, 0, read)
                                received += read
                                val fraction = total?.let { (received.toFloat() / it).coerceIn(0f, 1f) }
                                val percent = fraction?.let { (it * 100).toInt() } ?: -1
                                if (percent != lastPercent) {
                                    lastPercent = percent
                                    onProgress(fraction)
                                }
                            }
                        }
                    }
                }
                if (asset.size > 0 && target.length() != asset.size) {
                    throw StaleAssetException("文件大小与发布记录不符，请重新检查更新。")
                }
                val actual = digest.digest().joinToString("") { "%02x".format(it) }
                if (expected != actual) {
                    throw StaleAssetException("文件校验失败，请重新检查更新后再试。")
                }
                ensureActive()
                target
            }
        } catch (failure: Throwable) {
            pending?.discardUpdateDownload()
            throw failure
        }
    }

    /** APKs from the last hour stay: the system installer may still be reading one it was handed. */
    suspend fun clearDownloads() = withContext(Dispatchers.IO) {
        val cutoff = System.currentTimeMillis() - HandedOffApkGraceMillis
        File(context.cacheDir, UpdateCacheDirectory).listFiles()?.forEach { if (it.lastModified() < cutoff) it.delete() }
    }

    private fun release(path: String): ParsedRelease? {
        val request = Request.Builder()
            .url("https://api.github.com/repos/$repository/$path")
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .build()
        val parsed = client.newCall(request).execute().use { response ->
            when {
                response.code == 404 -> return null
                response.code == 403 || response.code == 429 -> throw UpdateCheckException("GitHub 请求过于频繁，请稍后再试。")
                !response.isSuccessful -> throw UpdateCheckException("检查更新失败（HTTP ${response.code}）。")
                else -> UpdateFeedParser.release(response.body.string())
            }
        }
        if (parsed.assets.all { it.sha256 != null }) return parsed
        val sums = parsed.assets.firstOrNull { it.name == "SHA256SUMS.txt" } ?: return parsed
        return text(sums.url)?.let { UpdateFeedParser.withChecksums(parsed, it) } ?: parsed
    }

    private fun receipt(release: ParsedRelease): BuildReceipt? =
        release.assets.firstOrNull { it.name == "BUILD_RECEIPT.txt" }?.let { text(it.url) }?.let(UpdateFeedParser::receipt)

    private fun text(url: String): String? = runCatching {
        client.newCall(releaseRequest(url)).execute().use { response ->
            if (response.isSuccessful) response.body.string() else null
        }
    }.getOrNull()

    private companion object {
        const val KeyChannel = "channel"
        const val KeyCheckOnLaunch = "check_on_launch"
        // Older installs stored every attempt under this key, regardless of its result.
        const val KeyLastLaunchAttempt = "last_launch_check"
        const val KeyLastSuccessfulLaunchCheck = "last_successful_launch_check"
        const val LaunchCheckIntervalMs = 6L * 60 * 60 * 1000
        const val LaunchRetryIntervalMs = 5L * 60 * 1000
        const val UpdateCacheDirectory = "updates"
    }
}

/** Startup hint when a due launch check finds updates; never throws, so startup is unaffected by network state. */
internal suspend fun UpdateRepository.launchUpdateHint(catalog: io.toolbox.core.data.CatalogRepository): String? = try {
    launchCheck()?.let { feed ->
        val appNewer = feed.app?.let { UpdateFeedParser.appState(it, installedBuild) } == AppUpdateState.NEWER
        val tools = toolRows(feed, catalog.observeTools().first())
            .count { it.state == ToolRowState.UPDATE }
        when {
            appNewer && tools > 0 -> "ToolBox 和 $tools 个小工具有更新，可在 设置 › 软件更新 中安装"
            appNewer -> "ToolBox 有新${feed.channel.label}，可在 设置 › 软件更新 中安装"
            tools > 0 -> "$tools 个小工具有更新，可在 设置 › 软件更新 中安装"
            else -> null
        }
    }
} catch (cancelled: kotlinx.coroutines.CancellationException) {
    throw cancelled
} catch (_: Exception) {
    null
}

private const val HandedOffApkGraceMillis = 60 * 60 * 1000L

/** Runs on IO. Cancelling a blocked socket read must also free the download permit. */
private suspend fun Call.downloadCancellable(consume: (Response) -> Unit) =
    suspendCancellableCoroutine<Unit> { continuation ->
        continuation.invokeOnCancellation { cancel() }
        continuation.resumeWith(runCatching { execute().use(consume) })
    }

internal suspend fun File.discardUpdateDownload() {
    withContext(NonCancellable) { withContext(Dispatchers.IO) { delete() } }
}
