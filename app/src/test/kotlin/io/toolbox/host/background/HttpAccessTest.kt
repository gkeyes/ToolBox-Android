package io.toolbox.host.background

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

class HttpAccessTest {
    private val local = "http://127.0.0.1:3018/"
    private fun request(url: String) = RuntimeNetworkRequest(url, RuntimeNetworkMethod.GET, timeoutMillis = 3000)

    @Test fun allHostsAndPortsFollowOneSwitch() {
        for (url in listOf(local, "http://10.0.0.2:4000/data", "http://remote.test", "http://[::1]:1111")) {
            assertEquals("HTTPS_REQUIRED", NetworkPolicy.validateEndpoint(url.toHttpUrl()))
            assertNull(NetworkPolicy.validateEndpoint(url.toHttpUrl(), true))
        }
        assertNull(NetworkPolicy.validateEndpoint("https://example.org".toHttpUrl()))
        assertNotNull(NetworkPolicy.validateEndpoint("http://user:key@remote.test".toHttpUrl(), true))
    }

    @Test fun backgroundUsesTheSameSwitch() {
        assertEquals("HTTPS_REQUIRED", backgroundHttpEndpointError(local, false))
        assertNull(backgroundHttpEndpointError(local, true))
        assertNull(backgroundHttpEndpointError("http://other.test:4567/data", true))
        assertNotNull(backgroundHttpEndpointError("file:///data", true))
    }

    @Test fun enablingHttpDoesNotGrantTheToolNetworkPermission() = runBlocking {
        val proxy = ToolNetworkProxy(ToolNetworkTransport { _, _ -> error("must not connect") }, allowHttp = { true })
        val gateway = RuntimeNetworkGateway(proxy, null, validateNetworkAccess = {
            throw RuntimeHandlerException(RuntimeRpcErrorCode.PERMISSION_DENIED, "disabled")
        })
        try {
            gateway.request(request(local))
            fail("missing tool grant should block HTTP")
        } catch (e: RuntimeHandlerException) {
            assertEquals(RuntimeRpcErrorCode.PERMISSION_DENIED, e.errorCode)
        } finally { gateway.close() }
    }

    @Test fun permissionIsCheckedForEachRequestStreamAndRedirect() = runBlocking {
        var enabled = false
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
        }, resources = resources, allowHttp = { enabled })
        val gateway = RuntimeNetworkGateway(proxy, null)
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
            gateway.request(request(local + "cross")).release()
            assertEquals("http://127.0.0.1:13018/", calls.last())
            blocked { gateway.request(request("https://example.org/secure")) }
            assertEquals(5, calls.size)
            val stream = gateway.openStream("stream-test", request(local))
            assertEquals(200, stream.status)
            gateway.cancelStream(stream.streamId)
            enabled = false
            blocked { gateway.openStream("stream-disabled", request(local)) }
            blocked { gateway.request(request(local)) }
            assertEquals(6, calls.size)
        } finally { gateway.close() }
        assertEquals(0L, resources.reservedBytes)
    }
}
