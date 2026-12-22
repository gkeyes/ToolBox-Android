package io.toolbox.host.background

import io.toolbox.core.data.BundleLocator
import io.toolbox.core.data.ToolVersion
import io.toolbox.host.permissions.HttpGrants
import io.toolbox.tool.runtime.RuntimeHandlerException
import io.toolbox.tool.runtime.RuntimeNetworkMethod
import io.toolbox.tool.runtime.RuntimeNetworkRequest
import io.toolbox.tool.runtime.RuntimeRpcErrorCode
import kotlinx.coroutines.runBlocking
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okhttp3.MediaType.Companion.toMediaType
import org.junit.Assert.*
import org.junit.Test

class HttpOriginGrantTest {
    private val local = "http://127.0.0.1:3018/"
    private val origin = local.toHttpUrl()
    private fun request(url: String) = RuntimeNetworkRequest(url, RuntimeNetworkMethod.GET, timeoutMillis = 3000)

    @Test fun grantRequiresAnExactHttpOrigin() {
        assertEquals(origin, HttpGrants.parse(local.dropLast(1)))
        assertEquals("http://[::1]:3018/", HttpGrants.parse("http://[::1]:3018")?.toString())
        for (bad in listOf("https://example.com", "http://user@host", "http://a:0", "http://a:",
            "http://a:66000", "http://*", local + "api", local + "?key=abc", local + "#test",
            "http://example.com/../", "file:///x", "http://a\nb", "")) assertNull(bad, HttpGrants.parse(bad))
    }

    @Test fun grantIsIsolatedAcrossToolsUpgradesAndReinstalls() {
        val version = ToolVersion("org.test.a", 1, "1.0.0", BundleLocator("a/1"), 8, "abc", 55)
        val saved = HttpGrants.encode(version, origin)
        assertEquals(origin, HttpGrants.read(version, saved))
        for (other in listOf(version.copy(toolId = "org.test.b"), version.copy(versionCode = 2),
            version.copy(integrityHash = "changed"), version.copy(installedAt = 56))) {
            assertNull(HttpGrants.read(other, saved))
        }
    }

    @Test fun defaultClosedSameHostWrongPortCredentialsAndOtherHostsAreBlocked() {
        assertEquals("HTTPS_REQUIRED", NetworkPolicy.validateEndpoint(origin))
        assertNull(NetworkPolicy.validateEndpoint("https://example.org".toHttpUrl()))
        assertNull(NetworkPolicy.validateEndpoint((local + "api?x=2").toHttpUrl(), origin))
        for (bad in listOf("http://localhost:3018", "http://127.0.0.1:13018", "http://127.0.0.1.example.com:3018",
            "http://user:secret@127.0.0.1:3018", "http://192.168.1.1:3018")) {
            assertNotNull(bad, NetworkPolicy.validateEndpoint(bad.toHttpUrl(), origin))
        }
    }

    @Test fun permissionIsCheckedForEachRequestStreamAndRedirect() = runBlocking {
        val calls = mutableListOf<String>()
        val resources = NetworkResources(availableHeap = { 64L * 1024 * 1024 }, infrastructureAvailable = { true })
        val proxy = ToolNetworkProxy(ToolNetworkTransport { req, _ ->
            calls += req.url.toString()
            val target = when (req.url.encodedPath) {
                "/cross" -> "http://127.0.0.1:13018/"
                "/secure" -> local
                "/same" -> "/ok"
                else -> null
            }
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1)
                .code(if (target == null) 200 else 302).message("fixture")
                .apply { if (target != null) header("Location", target) }
                .body("{}".toResponseBody("application/json".toMediaType())).build()
        }, resources = resources)
        var enabled = false
        val gateway = RuntimeNetworkGateway(proxy, null, allowedHttpOrigin = { if (enabled) origin else null })
        suspend fun blocked(block: suspend () -> Unit) {
            try { block(); fail("request should have been blocked") }
            catch (e: RuntimeHandlerException) { assertEquals(RuntimeRpcErrorCode.NETWORK_BLOCKED, e.errorCode) }
        }
        try {
            blocked { gateway.request(request(local)) }
            assertTrue(calls.isEmpty())
            enabled = true
            val response = gateway.request(request(local + "same"))
            try { assertEquals("{}", response.body) } finally { response.release() }
            assertEquals(listOf(local + "same", local + "ok"), calls)
            blocked { gateway.request(request(local + "cross")) }
            blocked { gateway.request(request("https://example.org/secure")) }
            assertEquals(4, calls.size)
            val stream = gateway.openStream("stream-test", request(local))
            assertEquals(200, stream.status)
            gateway.cancelStream(stream.streamId)
            enabled = false
            blocked { gateway.openStream("stream-disabled", request(local)) }
            blocked { gateway.request(request(local)) }
            assertEquals(5, calls.size)
        } finally { gateway.close() }
        assertEquals(0L, resources.reservedBytes)
    }
}
