package io.toolbox.host.update

import android.app.Application
import android.content.Context
import androidx.lifecycle.viewModelScope
import io.toolbox.core.data.BundleLocator
import io.toolbox.core.data.CatalogEntry
import io.toolbox.core.data.CatalogRepository
import io.toolbox.core.data.InstalledTool
import io.toolbox.core.data.SecurityProfile
import io.toolbox.core.data.ToolMetadata
import io.toolbox.core.data.ToolVersion
import io.toolbox.host.HostImportCancellationResult
import io.toolbox.host.HostImportConfirmation
import io.toolbox.host.HostImportConfirmationKind
import io.toolbox.host.HostImportResult
import io.toolbox.host.HostPackageOperations
import io.toolbox.tool.packagekit.PackageInput
import io.toolbox.tool.packagekit.lifecycle.PackageImportControl
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], application = Application::class)
class UpdateViewModelTest {
    private val dispatcher = StandardTestDispatcher()
    private val models = mutableListOf<UpdateViewModel>()
    private val releases = ControlledReleases()

    @Before fun setUp() { Dispatchers.setMain(dispatcher) }

    @After fun tearDown() {
        models.forEach { it.viewModelScope.cancel() }
        releases.finishPending()
        dispatcher.scheduler.runCurrent()
        Dispatchers.resetMain()
    }

    @Test fun preferencesAreNotEditableUntilInitialReadCompletes() = runTest(dispatcher) {
        val model = model()
        assertFalse(model.state.value.preferencesReady)
        assertFalse(model.state.value.canSwitchChannel)
        model.selectChannel(UpdateChannel.TEST)
        model.setCheckOnLaunch(false)
        assertEquals(UpdateChannel.STABLE, model.state.value.channel)
        assertTrue(model.state.value.checkOnLaunch)
        releases.attempts.receive().succeed("1.0.0")
        assertTrue(model.state.first { it.completedChecks == 1L }.canSwitchChannel)
    }

    @Test fun refreshImmediatelyShowsLoadingAndIgnoresDuplicateClicksWithCachedFeed() = runTest(dispatcher) {
        val model = model()
        releases.attempts.receive().succeed("99.0.0")
        val cached = model.state.first { it.completedChecks == 1L }
        assertNotNull(cached.feed)
        assertTrue(cached.tools.isNotEmpty())
        assertNotNull(cached.lastCheckedAt)
        assertEquals("检查完成，发现ToolBox 新版本。", cached.checkSummary)

        model.refresh()
        model.refresh()
        model.refresh()
        val checking = model.state.value
        assertTrue(checking.loading)
        assertSame(cached.feed, checking.feed)
        assertSame(cached.tools, checking.tools)
        assertNull(checking.checkSummary)
        assertEquals(1L, checking.completedChecks)

        releases.attempts.receive().succeed("99.0.0")
        val complete = model.state.first { it.completedChecks == 2L }
        assertFalse(complete.loading)
        assertNull(complete.error)
        assertEquals(cached.feed, complete.feed)
        assertEquals(cached.checkSummary, complete.checkSummary)
        // The completion identity changes even when all fetched data and its result text are identical.
        assertEquals(2, releases.requestCount)
    }

    @Test fun aFailedCheckKeepsOldResultsAndRetryFeedbackIsIndependentOfInstallationMessages() = runTest(dispatcher) {
        val model = model()
        releases.attempts.receive().succeed("99.0.0")
        val cached = model.state.first { it.completedChecks == 1L }
        model.apkHandOffFailed()
        val installationMessage = model.state.value.message

        model.refresh()
        releases.attempts.receive().fail(503)
        val failed = model.state.first { it.completedChecks == 2L }
        assertFalse(failed.loading)
        assertSame(cached.feed, failed.feed)
        assertSame(cached.tools, failed.tools)
        assertEquals("检查更新失败（HTTP 503）。", failed.error)
        assertNull(failed.checkSummary)
        assertEquals(installationMessage, failed.message)
        assertNotNull(failed.lastCheckedAt)

        model.refresh()
        assertTrue(model.state.value.loading)
        assertNull(model.state.value.error)
        assertSame(cached.feed, model.state.value.feed)
        releases.attempts.receive().succeed("0.0.1")
        val retried = model.state.first { it.completedChecks == 3L }
        assertFalse(retried.loading)
        assertNull(retried.error)
        assertEquals("检查完成，未发现可用更新。", retried.checkSummary)
        assertEquals(installationMessage, retried.message)
    }

    @Test fun switchingChannelsDoesNotAnnounceALateResultFromTheOldChannel() = runTest(dispatcher) {
        val model = model()
        val oldCheck = releases.attempts.receive()
        model.selectChannel(UpdateChannel.TEST)
        oldCheck.succeed("99.0.0")

        val newStableCheck = releases.attempts.receive()
        val checking = model.state.value
        assertEquals(UpdateChannel.TEST, checking.channel)
        assertTrue(checking.loading)
        assertNull(checking.feed)
        assertNull(checking.checkSummary)
        assertNull(checking.lastCheckedAt)
        assertEquals(0L, checking.completedChecks)

        newStableCheck.succeed("0.0.1")
        val newTestCheck = releases.attempts.receive()
        assertTrue(newTestCheck.path.endsWith("/releases/tags/dev"))
        newTestCheck.succeed("99.0.0")
        val complete = model.state.first { it.completedChecks == 1L }
        assertFalse(complete.loading)
        assertEquals(UpdateChannel.TEST, complete.feed?.channel)
        assertEquals("99.0.0", complete.feed?.app?.versionName)
        assertNotNull(complete.lastCheckedAt)
        assertEquals("检查完成，发现ToolBox 新版本。", complete.checkSummary)
    }

    @Test fun failedAutomaticCheckRetriesAfterShortCooldownAndSuccessKeepsSixHours() = runTest(dispatcher) {
        val repository = repository()
        val start = 1_000_000_000L
        val failed = async { runCatching { repository.launchCheck(start) } }
        releases.attempts.receive().fail(503)
        assertTrue(failed.await().exceptionOrNull() is UpdateCheckException)

        assertNull(repository.launchCheck(start + 4 * 60_000))
        assertEquals(1, releases.requestCount)

        val retryAt = start + 5 * 60_000
        val recovered = async { repository.launchCheck(retryAt) }
        val concurrent = async { repository.launchCheck(retryAt) }
        releases.attempts.receive().succeed("99.0.0")
        val successfulFeeds = listOfNotNull(recovered.await(), concurrent.await())
        assertEquals(listOf("99.0.0"), successfulFeeds.map { it.app?.versionName })
        assertEquals(2, releases.requestCount)

        // Recreating the repository still observes the successful check's timestamp.
        val reopened = repository()
        val nextCheckAt = retryAt + 6 * 60 * 60_000
        assertNull(reopened.launchCheck(nextCheckAt - 1))
        assertEquals(2, releases.requestCount)
        val due = async { reopened.launchCheck(nextCheckAt) }
        releases.attempts.receive().succeed("99.0.1")
        assertEquals("99.0.1", due.await()?.app?.versionName)
    }

    @Test fun legacyAttemptDoesNotDelayAutomaticChecksForSixHoursAndManualCheckBypassesCooldown() = runTest(dispatcher) {
        val application = RuntimeEnvironment.getApplication()
        val prefs = application.getSharedPreferences("toolbox_updates", Context.MODE_PRIVATE)
        val start = 1_000_000_000L
        prefs.edit().putLong("last_launch_check", start).commit()
        val repository = repository()
        assertNull(repository.launchCheck(start + 4 * 60_000))

        val manual = async { repository.fetch(UpdateChannel.STABLE) }
        releases.attempts.receive().succeed("99.0.0")
        assertEquals("99.0.0", manual.await().app?.versionName)

        repository.setCheckOnLaunch(false)
        assertNull(repository.launchCheck(start + 5 * 60_000))
        assertEquals(1, releases.requestCount)
        repository.setCheckOnLaunch(true)
        // The manual check does not consume the automatic check's own scheduling slot.
        val due = async { repository.launchCheck(start + 5 * 60_000) }
        releases.attempts.receive().succeed("99.0.1")
        assertEquals("99.0.1", due.await()?.app?.versionName)
    }

    @Test fun batchOverlapsTwoDownloadsButSerializesImportAndConfirmation() = runTest(dispatcher) {
        val packages = ControlledImports()
        val slugs = listOf("alpha", "beta", "gamma")
        val model = model(slugs, packages)
        releases.attempts.receive().offerTools(slugs)
        model.state.first { it.updatableTools.size == 3 }
        model.updateAllTools()
        model.updateAllTools()
        model.installTool("alpha")
        assertEquals(slugs.toSet(), model.state.value.progress.keys)
        assertFalse(model.state.value.canSwitchChannel)

        val first = releases.attempts.receive()
        val second = releases.attempts.receive()
        assertEquals(setOf("/alpha", "/beta"), setOf(first.path, second.path))
        assertEquals(3, releases.requestCount) // feed plus two downloads
        first.sendFile()
        second.sendFile()
        packages.confirming.receive()
        packages.proceed.send(Unit)
        val third = releases.attempts.receive()
        assertEquals("/gamma", third.path)
        third.sendFile()
        repeat(2) {
            packages.confirming.receive()
            packages.proceed.send(Unit)
        }
        val complete = model.state.first { it.message != null }
        assertEquals(UpdateMessage("已更新 3 个小工具", success = true), complete.message)
        assertTrue(complete.canSwitchChannel)
        assertEquals(1, packages.maximumConcurrent)
        assertEquals(4, releases.requestCount)
        assertEquals(3, packages.files.size)
        assertTrue(packages.files.none { it.exists() })
    }

    @Test fun cancelledConfirmationClearsStagingAndProgress() = runTest(dispatcher) {
        val packages = ControlledImports()
        val model = model(listOf("alpha"), packages)
        releases.attempts.receive().offerTools(listOf("alpha"))
        model.state.first { it.updatableTools.isNotEmpty() }
        model.installTool("alpha")
        releases.attempts.receive().sendFile()
        packages.confirming.receive()
        model.viewModelScope.cancel()
        model.state.first { it.progress.isEmpty() }
        assertEquals(0, packages.concurrent)
        assertFalse(packages.files.single().exists())
        assertNull(model.state.value.message)
    }

    @Test fun retryNeverFallsBackBehindTheMostRecentAcceptedVersion() = runTest(dispatcher) {
        val tools = listOf("alpha")
        val model = model(tools)
        releases.attempts.receive().offerTools(tools, "2.0.0")
        model.state.first { it.updatableTools.isNotEmpty() }
        model.installTool("alpha")
        releases.attempts.receive().fail(404)
        releases.attempts.receive().offerTools(tools, "3.0.0")
        releases.attempts.receive().fail(404)
        repeat(2) {
            val feed = releases.attempts.receive()
            assertTrue(feed.path.endsWith("/releases/latest"))
            feed.offerTools(tools, "2.0.0")
        }
        val done = model.state.first { it.message != null }
        assertEquals("3.0.0", done.tools.single().available.version)
        assertFalse(done.message!!.success)
        assertTrue(done.progress.isEmpty())
    }

    private fun repository() = UpdateRepository(
        RuntimeEnvironment.getApplication(),
        OkHttpClient.Builder().addInterceptor(releases).build(),
    )

    private fun model(slugs: List<String> = emptyList(), packages: HostPackageOperations = unusedPackages): UpdateViewModel {
        val repository = repository()
        val installed = slugs.map { slug ->
            val id = "io.toolbox.$slug"
            InstalledTool(
                ToolMetadata(id, slug, SecurityProfile.STRICT, 1L),
                ToolVersion(id, 1, "1.0.0", BundleLocator(slug), 1L, "hash", 1L),
                null,
            )
        }
        val catalog = object : CatalogRepository {
            override fun observeCatalogProjection(): Flow<List<CatalogEntry>> = flowOf(emptyList())
            override fun observeTools(): Flow<List<InstalledTool>> = flowOf(installed)
            override fun observeTool(toolId: String): Flow<InstalledTool?> = flowOf(null)
        }
        return UpdateViewModel(repository, catalog, packages).also(models::add)
    }
}

/** Uses the production repository and parser; only its synchronous HTTP boundary is controlled. */
private class ControlledReleases : Interceptor {
    val attempts = Channel<Attempt>(Channel.UNLIMITED)
    private val requested = CopyOnWriteArrayList<Attempt>()
    val requestCount: Int get() = requested.size

    class Attempt(val path: String) {
        val reply = CompletableDeferred<Pair<Int, String>>()

        fun succeed(version: String) {
            reply.complete(200 to """
                {"tag_name":"v$version","assets":[
                  {"name":"toolbox-v$version-release.apk","size":100,"browser_download_url":"https://example.test/app.apk","digest":"sha256:${"a".repeat(64)}"},
                  {"name":"nextflux-v1.4.3.tbx","size":100,"browser_download_url":"https://example.test/tool.tbx","digest":"sha256:${"b".repeat(64)}"}
                ]}
            """.trimIndent())
        }

        fun offerTools(slugs: List<String>, version: String = "2.0.0") {
            val assets = slugs.joinToString(",") { slug ->
                val hash = java.security.MessageDigest.getInstance("SHA-256").digest(slug.toByteArray())
                    .joinToString("") { "%02x".format(it) }
                """{"name":"$slug-v$version.tbx","digest":"sha256:$hash","size":${slug.length},"browser_download_url":"https://example.test/$slug"}"""
            }
            reply.complete(200 to """{"tag_name":"v1","assets":[$assets]}""")
        }

        fun sendFile() { reply.complete(200 to path.removePrefix("/")) }

        fun fail(code: Int) { reply.complete(code to "{}") }
    }

    override fun intercept(chain: Interceptor.Chain): Response {
        val attempt = Attempt(chain.request().url.encodedPath)
        requested += attempt
        check(attempts.trySend(attempt).isSuccess)
        val (code, body) = runBlocking { attempt.reply.await() }
        return Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1)
            .code(code).message("controlled release").body(body.toResponseBody()).build()
    }

    fun finishPending() { requested.forEach { it.fail(503) } }
}

private val unusedPackages = object : HostPackageOperations {
    override suspend fun importPackage(input: PackageInput, control: PackageImportControl): Nothing = error("unused")
    override suspend fun confirmImport(confirmationId: String, control: PackageImportControl): Nothing = error("unused")
    override suspend fun cancelImport(confirmationId: String): Nothing = error("unused")
    override suspend fun installedManifest(toolId: String): Nothing = error("unused")
    override suspend fun deleteTool(toolId: String): Nothing = error("unused")
    override suspend fun installBundledExamples(): Nothing = error("unused")
}

private class ControlledImports : HostPackageOperations by unusedPackages {
    val confirming = Channel<String>(Channel.UNLIMITED)
    val proceed = Channel<Unit>(Channel.UNLIMITED)
    val files = mutableListOf<File>()
    var concurrent = 0
    var maximumConcurrent = 0

    override suspend fun importPackage(input: PackageInput, control: PackageImportControl): HostImportResult {
        concurrent++
        maximumConcurrent = maxOf(maximumConcurrent, concurrent)
        files += File(RuntimeEnvironment.getApplication().cacheDir, "updates/${input.displayName}")
        val slug = input.openStream().bufferedReader().use { it.readText() }
        return HostImportResult.ConfirmationRequired(
            HostImportConfirmation(slug, "io.toolbox.$slug", slug, "1.0.0", 1, "2.0.0", 2, HostImportConfirmationKind.UPDATE),
        )
    }

    override suspend fun confirmImport(confirmationId: String, control: PackageImportControl): HostImportResult {
        confirming.send(confirmationId)
        proceed.receive()
        return HostImportResult.Installed("io.toolbox.$confirmationId", confirmationId)
    }

    override suspend fun cancelImport(confirmationId: String): HostImportCancellationResult {
        concurrent--
        return HostImportCancellationResult.Cancelled
    }
}
