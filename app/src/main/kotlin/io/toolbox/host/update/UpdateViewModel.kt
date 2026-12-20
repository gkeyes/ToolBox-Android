package io.toolbox.host.update

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.toolbox.core.data.CatalogRepository
import io.toolbox.core.data.InstalledTool
import io.toolbox.host.HostImportConfirmationKind
import io.toolbox.host.HostImportResult
import io.toolbox.host.HostPackageOperations
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import java.io.File

internal enum class ToolRowState { UPDATE, CURRENT, NOT_INSTALLED }

internal data class ToolUpdateRow(
    val available: ToolPackage,
    val toolId: String?,
    val name: String,
    val installedVersion: String?,
    val state: ToolRowState,
)

internal const val AppProgressKey = "toolbox-app"

/** CI swaps a replaced test asset within seconds; read the feed this many times, this far apart. */
private const val StaleRetryAttempts = 3
private const val StaleRetryDelayMs = 5_000L

internal data class UpdateMessage(val text: String, val success: Boolean = false)

internal data class UpdateUiState(
    val installed: InstalledBuild,
    val preferencesReady: Boolean = true,
    val channel: UpdateChannel = UpdateChannel.STABLE,
    val checkOnLaunch: Boolean = true,
    val loading: Boolean = false,
    /** Counts completed checks, including repeated checks whose feed or error text did not change. */
    val completedChecks: Long = 0,
    val lastCheckedAt: Long? = null,
    val error: String? = null,
    val feed: ChannelFeed? = null,
    val tools: List<ToolUpdateRow> = emptyList(),
    /** In-flight downloads/installs by tool slug or [AppProgressKey]; a null value means indeterminate. */
    val progress: Map<String, Float?> = emptyMap(),
    val message: UpdateMessage? = null,
    val pendingApk: File? = null,
) {
    val appState: AppUpdateState? get() = feed?.app?.let { UpdateFeedParser.appState(it, installed) }
    val updatableTools: List<ToolUpdateRow> get() = tools.filter { it.state == ToolRowState.UPDATE }
    val canSwitchChannel: Boolean get() = preferencesReady && progress.isEmpty() && pendingApk == null
    val checkSummary: String? get() {
        if (loading || error != null || feed == null || completedChecks == 0L) return null
        val app = when (appState) {
            AppUpdateState.NEWER -> "ToolBox 新版本"
            AppUpdateState.OTHER_BUILD -> "ToolBox 的同版本其他构建"
            else -> null
        }
        val tools = updatableTools.size.takeIf { it > 0 }?.let { "$it 个小工具更新" }
        val available = listOfNotNull(app, tools)
        return if (available.isEmpty()) "检查完成，未发现可用更新。"
        else "检查完成，发现${available.joinToString("和")}。"
    }
}

internal fun toolRows(feed: ChannelFeed?, installed: List<InstalledTool>): List<ToolUpdateRow> =
    feed?.tools.orEmpty().map { candidate ->
        val tool = installed.firstOrNull { candidate.matches(it.metadata.id) }
        ToolUpdateRow(
            available = candidate,
            toolId = tool?.metadata?.id,
            name = tool?.metadata?.name ?: candidate.slug,
            installedVersion = tool?.currentVersion?.version,
            state = when {
                tool == null -> ToolRowState.NOT_INSTALLED
                compareVersions(candidate.version, tool.currentVersion.version) > 0 -> ToolRowState.UPDATE
                else -> ToolRowState.CURRENT
            },
        )
    }.sortedWith(compareBy<ToolUpdateRow> { it.state.ordinal }.thenBy { it.name })

internal class UpdateViewModel(
    private val repository: UpdateRepository,
    private val catalog: CatalogRepository,
    private val packages: HostPackageOperations,
) : ViewModel() {
    private val mutableState = MutableStateFlow(UpdateUiState(installed = repository.installedBuild, preferencesReady = false))
    val state: StateFlow<UpdateUiState> = mutableState.asStateFlow()
    private var installedTools: List<InstalledTool> = emptyList()
    // Hold a permit through staging and cleanup so a slow installer never leaves a queue of files.
    private val toolSlots = Semaphore(2)
    private val toolMutations = Mutex()
    private val preferenceWrites = Mutex()
    private val feedReads = mutableMapOf<UpdateChannel, Deferred<ChannelFeed>>()

    // All callers run on Main. A manual refresh and stale assets from the same release
    // may need the same feed. Only share overlapping requests, never cache a failed read.
    private suspend fun readFeed(channel: UpdateChannel): ChannelFeed {
        val read = feedReads.getOrPut(channel) { viewModelScope.async { repository.fetch(channel) } }
        return try {
            read.await()
        } finally {
            if (feedReads[channel] === read) feedReads.remove(channel)
        }
    }

    init {
        viewModelScope.launch {
            // APKs left from earlier visits are never reused (each version has its own file name); nothing
            // can be downloading yet, because downloads need the feed that refresh() below reads.
            repository.clearDownloads()
            val channel = repository.channel()
            val enabled = repository.checkOnLaunch()
            mutableState.update { it.copy(channel = channel, checkOnLaunch = enabled, preferencesReady = true) }
            refresh()
        }
        viewModelScope.launch {
            catalog.observeTools().collect { tools ->
                installedTools = tools
                mutableState.update { it.copy(tools = toolRows(it.feed, tools)) }
            }
        }
    }

    fun refresh() {
        if (!mutableState.value.preferencesReady || mutableState.value.loading) return
        val channel = mutableState.value.channel
        mutableState.update { it.copy(loading = true, error = null) }
        viewModelScope.launch {
            val result = try {
                Result.success(readFeed(channel))
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                Result.failure(error)
            }
            val checkedAt = System.currentTimeMillis()
            mutableState.update { current ->
                if (current.channel != channel) return@update current.copy(loading = false)
                result.fold(
                    onSuccess = { feed -> current.copy(
                        loading = false, completedChecks = current.completedChecks + 1,
                        lastCheckedAt = checkedAt,
                        feed = feed, tools = toolRows(feed, installedTools),
                    ) },
                    onFailure = { error -> current.copy(
                        loading = false, completedChecks = current.completedChecks + 1,
                        lastCheckedAt = checkedAt,
                        error = error.userMessage("检查更新失败，请检查网络后重试。"),
                    ) },
                )
            }
            if (mutableState.value.channel != channel) refresh()
        }
    }

    fun selectChannel(channel: UpdateChannel) {
        if (channel == mutableState.value.channel || !mutableState.value.canSwitchChannel) return
        mutableState.update { it.copy(channel = channel, feed = null, tools = emptyList(), error = null, message = null) }
        viewModelScope.launch { preferenceWrites.withLock { repository.setChannel(channel) } }
        refresh()
    }

    fun setCheckOnLaunch(enabled: Boolean) {
        if (!mutableState.value.preferencesReady) return
        mutableState.update { it.copy(checkOnLaunch = enabled) }
        viewModelScope.launch { preferenceWrites.withLock { repository.setCheckOnLaunch(enabled) } }
    }

    fun dismissMessage() = mutableState.update { it.copy(message = null) }

    /** Downloads the channel's APK; the screen then hands [UpdateUiState.pendingApk] to the system installer. */
    fun downloadApp() {
        val feed = mutableState.value.feed ?: return
        val app = feed.app ?: return
        if (AppProgressKey in mutableState.value.progress || mutableState.value.pendingApk != null) return
        if (mutableState.value.appState == AppUpdateState.DOWNGRADE) return
        setProgress(AppProgressKey, 0f)
        viewModelScope.launch {
            try {
                // During CI's swap the test feed falls back to the stable APK, and an older overlapping
                // run can publish last; take neither as the replacement.
                var minimum = app
                val file = downloadCurrent(feed.channel, app.asset, { setProgress(AppProgressKey, it) }) { fresh ->
                    fresh.app?.takeIf { replacement ->
                        (fresh.channel != UpdateChannel.TEST || replacement.asset.name.endsWith("-dev.apk")) &&
                            UpdateFeedParser.isNotOlder(replacement, minimum)
                    }?.also { minimum = it }?.asset
                }
                mutableState.update { it.copy(pendingApk = file) }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                mutableState.update { it.copy(message = UpdateMessage(error.userMessage("下载失败，请重试。"))) }
            } finally {
                clearProgress(AppProgressKey)
            }
        }
    }

    fun apkHandedOff() = mutableState.update { it.copy(pendingApk = null) }

    /** The system installer could not be opened; drop the APK hand-off so it is not retried silently. */
    fun apkHandOffFailed() = mutableState.update { it.copy(pendingApk = null, message = UpdateMessage("无法打开系统安装程序")) }

    fun installSettingsUnavailable() = mutableState.update { it.copy(message = UpdateMessage("无法打开“安装未知应用”设置")) }

    fun installTool(slug: String) {
        val row = mutableState.value.tools.firstOrNull { it.available.slug == slug } ?: return
        val channel = mutableState.value.feed?.channel ?: return
        if (row.state == ToolRowState.CURRENT || slug in mutableState.value.progress) return
        setProgress(slug, null)
        viewModelScope.launch {
            val message = installOne(channel, row)
            mutableState.update {
                it.copy(message = if (message == null) UpdateMessage("${row.name} 已安装", success = true) else UpdateMessage(message))
            }
        }
    }

    fun updateAllTools() {
        val rows = mutableState.value.updatableTools.filter { it.available.slug !in mutableState.value.progress }
        val channel = mutableState.value.feed?.channel ?: return
        if (rows.isEmpty()) return
        val queued = rows.associate { it.available.slug to null }
        mutableState.update { it.copy(progress = it.progress + queued) }
        viewModelScope.launch {
            val failures = rows.map { row ->
                async { installOne(channel, row)?.let { "${row.name}：$it" } }
            }.awaitAll().filterNotNull()
            mutableState.update {
                val result = if (failures.isEmpty()) {
                    UpdateMessage("已更新 ${rows.size} 个小工具", success = true)
                } else {
                    UpdateMessage("已更新 ${rows.size - failures.size}/${rows.size} 个小工具\n" + failures.joinToString("\n"))
                }
                it.copy(message = result)
            }
        }
    }

    /** Returns an error message, or null on success. */
    private suspend fun installOne(channel: UpdateChannel, row: ToolUpdateRow): String? = try {
        toolSlots.withPermit {
            val slug = row.available.slug
            var minimum = row.available.version
            // Tool rows show a busy indicator only. Avoid publishing percentage changes
            // for each in-flight package to the whole update screen.
            val file = downloadCurrent(channel, row.available.asset) { feed ->
                feed.tools.firstOrNull { it.slug == slug && compareVersions(it.version, minimum) >= 0 }
                    ?.also { minimum = it.version }?.asset
            }
            try {
                // A second import invalidates the first pending confirmation. Keep the
                // entire import + decision inside the lock, but no network I/O or backoff.
                toolMutations.withLock {
                    currentCoroutineContext().ensureActive()
                    importTool(file, row.available.toolId)
                }
            } finally {
                file.discardUpdateDownload()
            }
        }
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Exception) {
        error.userMessage("更新失败，请重试。")
    } finally {
        clearProgress(row.available.slug)
    }

    private suspend fun importTool(file: File, expectedId: String): String? =
        when (val result = packages.importPackage(FilePackageInput(file))) {
            is HostImportResult.Installed -> null
            HostImportResult.Cancelled -> "已取消"
            is HostImportResult.Failed -> result.message
            is HostImportResult.ConfirmationRequired -> {
                val confirmation = result.confirmation
                try {
                    when {
                        confirmation.toolId != expectedId -> "工具包与所选工具不符"
                        confirmation.kind != HostImportConfirmationKind.UPDATE ->
                            "已安装版本不低于 ${confirmation.incomingVersionName}"
                        else -> when (val confirmed = packages.confirmImport(confirmation.id)) {
                            is HostImportResult.Installed -> null
                            is HostImportResult.Failed -> confirmed.message
                            else -> "更新未完成"
                        }
                    }
                } finally {
                    // Like installBundledExamples, discard any unconsumed staging area.
                    withContext(NonCancellable) { packages.cancelImport(confirmation.id) }
                }
            }
        }

    /**
     * The test channel is republished on every merge to main, so an asset can be replaced while it
     * downloads. Then read [channel]'s feed again and download what it offers now, up to
     * [StaleRetryAttempts] feed reads in total. [pick] returns null while the replacement is not published yet.
     */
    private suspend fun downloadCurrent(
        channel: UpdateChannel,
        asset: ReleaseAsset,
        onProgress: (Float?) -> Unit = {},
        pick: (ChannelFeed) -> ReleaseAsset?,
    ): File {
        var current = asset
        var reads = 0
        while (true) {
            try {
                return repository.download(current, onProgress)
            } catch (stale: StaleAssetException) {
                var fresh: ReleaseAsset? = null
                while (fresh == null && reads < StaleRetryAttempts) {
                    if (reads > 0) delay(StaleRetryDelayMs)
                    reads++
                    val feed = readFeed(channel)
                    // Do not publish a transient fallback while a newer asset is being replaced.
                    fresh = pick(feed)
                    if (fresh != null) mutableState.update {
                        if (it.channel == channel) it.copy(feed = feed, tools = toolRows(feed, installedTools)) else it
                    }
                }
                current = fresh ?: throw stale
                onProgress(0f)
            }
        }
    }

    private fun setProgress(key: String, value: Float?) = mutableState.update { it.copy(progress = it.progress + (key to value)) }

    private fun clearProgress(key: String) = mutableState.update { it.copy(progress = it.progress - key) }

    private fun Throwable.userMessage(fallback: String): String =
        (this as? UpdateCheckException)?.message ?: fallback
}
