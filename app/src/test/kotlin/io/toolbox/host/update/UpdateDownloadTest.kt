package io.toolbox.host.update

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.IOException

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class UpdateDownloadTest {
    private fun digest(bytes: ByteArray) = java.security.MessageDigest.getInstance("SHA-256")
        .digest(bytes).joinToString("") { "%02x".format(it) }
    private val asset = ReleaseAsset("sample.apk", "https://example.test/sample.apk", 3, digest("apk".toByteArray()))

    @Test fun updateRejectsCleartextAsset() {
        assertThrows(UpdateCheckException::class.java) {
            runBlocking { repository.download(asset.copy(url = "http://example.test/sample.apk")) }
        }
    }

    @Test fun missingOrIncorrectDigestIsRejected() {
        assertThrows(UpdateCheckException::class.java) { runBlocking { repository.download(asset.copy(sha256 = null)) } }
        assertThrows(StaleAssetException::class.java) { runBlocking { repository.download(asset.copy(sha256 = "0".repeat(64))) } }
    }
    private val repository = UpdateRepository(RuntimeEnvironment.getApplication(), OkHttpClient.Builder()
        .addInterceptor { chain ->
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1)
                .code(200).message("OK").body("apk".toResponseBody()).build()
        }.build())

    @Test fun retryCannotOverwriteAFileAlreadyHandedToTheInstaller() = runBlocking {
        val first = repository.download(asset)
        val second = repository.download(asset)
        assertNotEquals(first, second)
        assertEquals("apk", first.readText())
        assertEquals("apk", second.readText())
        assertTrue(second.name.endsWith(".apk"))
    }

    @Test fun progressIsPublishedAtMostOncePerVisiblePercent() = runBlocking {
        val bytes = ByteArray(10 * 1024 * 1024)
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1)
                .code(200).message("OK").body(bytes.toResponseBody()).build()
        }.build()
        val updates = mutableListOf<Int>()
        val downloaded = UpdateRepository(RuntimeEnvironment.getApplication(), client)
            .download(asset.copy(size = bytes.size.toLong(), sha256 = digest(bytes))) { updates += (it!! * 100).toInt() }
        try {
            assertEquals(updates.distinct().sorted(), updates)
            assertEquals(100, updates.last())
            assertTrue(updates.size <= 101)
        } finally {
            downloaded.delete()
        }
    }

    @Test fun cancellationDuringDownloadDeletesTheUnclaimedFile() = runBlocking {
        val verified = repository.download(asset)
        val previous = verified.parentFile!!.list()!!.toSet()
        val writing = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val worker = launch {
            repository.download(asset) {
                writing.complete(Unit)
                runBlocking { release.await() }
            }
        }
        writing.await()
        worker.cancel()
        release.complete(Unit)
        worker.join()
        assertEquals(previous, verified.parentFile!!.list()!!.toSet())
    }

    @Test fun interruptedOrTruncatedDownloadLeavesOnlyTheVerifiedFile() {
        val verified = runBlocking { repository.download(asset) }
        val previous = verified.parentFile!!.list()!!.toSet()
        assertThrows(IOException::class.java) {
            runBlocking { repository.download(asset) { throw IOException("interrupted") } }
        }
        assertThrows(StaleAssetException::class.java) {
            runBlocking { repository.download(asset.copy(size = 4)) }
        }
        assertEquals(previous, verified.parentFile!!.list()!!.toSet())
        assertEquals("apk", verified.readText())
    }
}
