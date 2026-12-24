package io.toolbox.tool.runtime

import io.toolbox.tool.api.MethodDescriptor
import io.toolbox.tool.api.ToolBoxCapabilityId
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class RuntimeRecordStorageRpcTest {
    private val identity = RuntimeSessionIdentity(
        "io.example.records", 1, "generation", "0.42.0", "nonce",
        "https://records.toolbox.invalid", setOf("storage"),
    )
    private var granted = true
    private val stored = linkedMapOf<String, MutableMap<String, RuntimeRecordItem>>()

    private val handler = object : RuntimeRecordStorageHandler {
        override suspend fun get(collection: String, ids: List<String>): List<RuntimeRecordItem> =
            ids.mapNotNull { stored[collection]?.get(it) }

        override suspend fun put(collection: String, items: List<RuntimeRecordItem>) {
            val map = stored.getOrPut(collection) { linkedMapOf() }
            for (item in items) map[item.id] = item.copy(updatedAt = 123L)
        }

        override suspend fun patch(collection: String, patches: List<RuntimeRecordPatchItem>): List<RuntimeRecordItem> {
            val map = stored[collection] ?: return emptyList()
            return patches.mapNotNull { patch ->
                val current = map[patch.id] ?: return@mapNotNull null
                val next = current.copy(
                    tag1 = patch.tag1 ?: current.tag1,
                    tag2 = patch.tag2 ?: current.tag2,
                    value = patch.value ?: current.value,
                    updatedAt = 456L,
                )
                map[patch.id] = next
                next
            }
        }

        override suspend fun delete(request: RuntimeRecordDeleteRequest): Int {
            val map = stored[request.collection] ?: return 0
            if (request.all) return map.size.also { map.clear() }
            val ids = request.ids?.toSet() ?: return 0
            var count = 0
            for (id in ids) if (map.remove(id) != null) count++
            return count
        }

        override suspend fun query(request: RuntimeRecordQueryRequest): RuntimeRecordQueryResult {
            val rows = stored[request.collection]?.values?.toList().orEmpty()
                .filter { request.tag1 == null || it.tag1 == request.tag1 }
            val ids = rows.map { it.id }
            return RuntimeRecordQueryResult(
                items = if (request.idsOnly) emptyList() else rows,
                ids = ids,
                total = rows.size,
                hasMore = false,
            )
        }

        override suspend fun counts(request: RuntimeRecordCountRequest): RuntimeRecordCountResult {
            val rows = stored[request.collection]?.values?.toList().orEmpty()
                .filter { request.tag1 == null || it.tag1 == request.tag1 }
            val byGroup = rows.groupingBy { it.groupKey }.eachCount()
            return RuntimeRecordCountResult(byGroup, rows.size)
        }

        override suspend fun clear(collection: String?) {
            if (collection == null) stored.clear() else stored.remove(collection)
        }
    }

    private val dispatcher = RuntimeRpcDispatcher(
        identity = identity,
        authorization = object : RuntimeAuthorizationPolicy {
            override suspend fun isCurrent(identity: RuntimeSessionIdentity) = true
            override suspend fun isGranted(identity: RuntimeSessionIdentity, capability: ToolBoxCapabilityId) =
                capability == ToolBoxCapabilityId.STORAGE && granted
            override suspend fun hasSystemPermissions(identity: RuntimeSessionIdentity, permissions: Set<String>) = true
            override suspend fun admit(identity: RuntimeSessionIdentity, method: MethodDescriptor, encodedBytes: Int) =
                RuntimePolicyDecision.Allowed
        },
        handlers = RuntimeCoreHandlers(records = handler),
    )

    @Test
    fun recordsRpcSupportsCrudQueryCountsAndEnforcesStorageGrant() = runBlocking {
        val putRes = call(
            "storage.records.put",
            "collection" to RpcValue.StringValue("articles"),
            "items" to RpcValue.ArrayValue(
                listOf(
                    RpcValue.ObjectValue(
                        mapOf(
                            "id" to RpcValue.StringValue("10"),
                            "groupKey" to RpcValue.StringValue("1"),
                            "tag1" to RpcValue.StringValue("unread"),
                            "value" to RpcValue.ObjectValue(mapOf("title" to RpcValue.StringValue("Hello"))),
                        ),
                    ),
                ),
            ),
        )
        assertTrue(putRes is RuntimeRpcResponse.Success)

        val queryRes = call(
            "storage.records.query",
            "collection" to RpcValue.StringValue("articles"),
            "tag1" to RpcValue.StringValue("unread"),
            "dedupe" to RpcValue.StringValue("either"),
        ) as RuntimeRpcResponse.Success
        val queryObj = queryRes.result as RpcValue.ObjectValue
        assertEquals(RpcValue.Number(1.0), queryObj.value["total"])

        val countsRes = call(
            "storage.records.counts",
            "collection" to RpcValue.StringValue("articles"),
            "tag1" to RpcValue.StringValue("unread"),
        ) as RuntimeRpcResponse.Success
        val countsObj = countsRes.result as RpcValue.ObjectValue
        assertEquals(RpcValue.Number(1.0), countsObj.value["total"])

        val patchRes = call(
            "storage.records.patch",
            "collection" to RpcValue.StringValue("articles"),
            "patches" to RpcValue.ArrayValue(
                listOf(
                    RpcValue.ObjectValue(
                        mapOf(
                            "id" to RpcValue.StringValue("10"),
                            "tag1" to RpcValue.StringValue("read"),
                        ),
                    ),
                ),
            ),
        ) as RuntimeRpcResponse.Success
        assertEquals(1, (patchRes.result as RpcValue.ArrayValue).value.size)

        val invalidDedupe = call(
            "storage.records.query",
            "collection" to RpcValue.StringValue("articles"),
            "dedupe" to RpcValue.StringValue("bogus"),
        ) as RuntimeRpcResponse.Failure
        assertEquals(RuntimeRpcErrorCode.INVALID_REQUEST, invalidDedupe.error.code)

        granted = false
        val denied = call(
            "storage.records.get",
            "collection" to RpcValue.StringValue("articles"),
            "ids" to RpcValue.ArrayValue(listOf(RpcValue.StringValue("10"))),
        ) as RuntimeRpcResponse.Failure
        assertEquals(RuntimeRpcErrorCode.PERMISSION_DENIED, denied.error.code)
    }

    private suspend fun call(method: String, vararg entries: Pair<String, RpcValue>): RuntimeRpcResponse =
        dispatcher.dispatch(
            RuntimeRpcRequest(
                id = "req-1",
                method = method,
                nonce = identity.nonce,
                toolId = identity.toolId,
                versionCode = identity.versionCode,
                generation = identity.generation,
                params = RpcValue.ObjectValue(mapOf(*entries)),
                encodedBytes = 128,
            ),
            RuntimeInboundContext(identity.exactOrigin, isMainFrame = true),
        )
}
