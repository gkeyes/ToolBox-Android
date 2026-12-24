package io.toolbox.host.runtime

import io.toolbox.core.data.DataResult
import io.toolbox.core.data.ToolRecord
import io.toolbox.core.data.ToolRecordCountQuery
import io.toolbox.core.data.ToolRecordDedupe
import io.toolbox.core.data.ToolRecordDelete
import io.toolbox.core.data.ToolRecordPatch
import io.toolbox.core.data.ToolRecordQuery
import io.toolbox.core.data.ToolRecordRepository
import io.toolbox.core.data.ToolRecordSortBy
import io.toolbox.core.data.ToolRecordWrite
import io.toolbox.tool.runtime.RpcValue
import io.toolbox.tool.runtime.RuntimeHandlerException
import io.toolbox.tool.runtime.RuntimeRecordCountRequest
import io.toolbox.tool.runtime.RuntimeRecordCountResult
import io.toolbox.tool.runtime.RuntimeRecordDeleteRequest
import io.toolbox.tool.runtime.RuntimeRecordItem
import io.toolbox.tool.runtime.RuntimeRecordPatchItem
import io.toolbox.tool.runtime.RuntimeRecordQueryRequest
import io.toolbox.tool.runtime.RuntimeRecordQueryResult
import io.toolbox.tool.runtime.RuntimeRecordStorageHandler
import io.toolbox.tool.runtime.RuntimeRpcErrorCode
import io.toolbox.tool.runtime.RuntimeRpcJson
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Indexed record storage sharing the tool's ordinary `storage` capability and quiescence lock. */
internal class StandardToolRecordStorageHandler(
    private val toolId: String,
    private val repository: ToolRecordRepository,
    private val nowMillis: () -> Long,
    private val canAccess: suspend () -> Boolean = { true },
) : RuntimeRecordStorageHandler {
    private val maxResponseBytes: Int
        get() = (io.toolbox.core.data.ResourceCapacity.availableHeapBytes() / Char.SIZE_BYTES)
            .coerceAtMost(Int.MAX_VALUE.toLong()).toInt()

    override suspend fun get(collection: String, ids: List<String>): List<RuntimeRecordItem> = withAccess {
        decodeRecordsBounded(repository.get(toolId, collection, ids))
    }

    override suspend fun put(collection: String, items: List<RuntimeRecordItem>) = withAccess {
        val writes = items.map { item ->
            ToolRecordWrite(
                recordId = item.id,
                groupKey = item.groupKey,
                tag1 = item.tag1,
                tag2 = item.tag2,
                sortPrimary = item.sortPrimary,
                sortSecondary = item.sortSecondary,
                searchText = item.searchText,
                dedupeKey1 = item.dedupeKey1,
                dedupeKey2 = item.dedupeKey2,
                payloadJson = RuntimeValueJson.encode(item.value),
            )
        }
        if (!canAccess()) throw RuntimeHandlerException(RuntimeRpcErrorCode.PERMISSION_DENIED, "Storage permission is disabled")
        checkResult(repository.putAll(toolId, collection, writes, nowMillis()))
    }

    override suspend fun patch(
        collection: String,
        patches: List<RuntimeRecordPatchItem>,
    ): List<RuntimeRecordItem> = withAccess {
        val domainPatches = patches.map { patch ->
            ToolRecordPatch(
                recordId = patch.id,
                groupKey = patch.groupKey,
                tag1 = patch.tag1,
                tag2 = patch.tag2,
                sortPrimary = patch.sortPrimary,
                sortSecondary = patch.sortSecondary,
                searchText = patch.searchText,
                dedupeKey1 = patch.dedupeKey1,
                dedupeKey2 = patch.dedupeKey2,
                payloadJson = patch.value?.let(RuntimeValueJson::encode),
            )
        }
        if (!canAccess()) throw RuntimeHandlerException(RuntimeRpcErrorCode.PERMISSION_DENIED, "Storage permission is disabled")
        val updated = when (val result = repository.patch(toolId, collection, domainPatches, nowMillis())) {
            is DataResult.Success -> result.value
            is DataResult.Failure.NotFound -> throw RuntimeHandlerException(RuntimeRpcErrorCode.NOT_FOUND, "Tool was removed")
            is DataResult.Failure.InvalidInput -> throw RuntimeHandlerException(RuntimeRpcErrorCode.INVALID_REQUEST, "Invalid record patch")
            is DataResult.Failure -> throw RuntimeHandlerException(RuntimeRpcErrorCode.INTERNAL_ERROR, "无法写入工具数据，请检查手机剩余空间后重试")
        }
        decodeRecordsBounded(updated)
    }

    override suspend fun delete(request: RuntimeRecordDeleteRequest): Int = withAccess {
        if (!canAccess()) throw RuntimeHandlerException(RuntimeRpcErrorCode.PERMISSION_DENIED, "Storage permission is disabled")
        val spec = ToolRecordDelete(
            collection = request.collection,
            ids = request.ids,
            groupKeys = request.groupKeys,
            tag1 = request.tag1,
            tag2 = request.tag2,
            all = request.all,
        )
        when (val result = repository.delete(toolId, spec)) {
            is DataResult.Success -> result.value
            is DataResult.Failure.NotFound -> throw RuntimeHandlerException(RuntimeRpcErrorCode.NOT_FOUND, "Tool was removed")
            is DataResult.Failure.InvalidInput -> throw RuntimeHandlerException(RuntimeRpcErrorCode.INVALID_REQUEST, "Invalid delete request")
            is DataResult.Failure -> throw RuntimeHandlerException(RuntimeRpcErrorCode.INTERNAL_ERROR, "无法删除工具数据，请稍后重试")
        }
    }

    override suspend fun query(request: RuntimeRecordQueryRequest): RuntimeRecordQueryResult = withAccess {
        val page = repository.query(
            toolId,
            ToolRecordQuery(
                collection = request.collection,
                ids = request.ids,
                groupKeys = request.groupKeys,
                tag1 = request.tag1,
                tag1Not = request.tag1Not,
                tag2 = request.tag2,
                search = request.search,
                sortBy = parseSortBy(request.sortBy),
                descending = request.descending,
                sortMin = request.sortMin,
                sortMax = request.sortMax,
                dedupe = parseDedupe(request.dedupe),
                dedupeGroupKeys = request.dedupeGroupKeys,
                dedupeTag2Only = request.dedupeTag2Only,
                limit = request.limit,
                offset = request.offset,
                idsOnly = request.idsOnly,
            ),
        )
        RuntimeRecordQueryResult(
            items = if (request.idsOnly) emptyList() else decodeRecordsBounded(page.items),
            ids = page.ids,
            total = page.total,
            hasMore = page.hasMore,
        )
    }

    override suspend fun counts(request: RuntimeRecordCountRequest): RuntimeRecordCountResult = withAccess {
        val result = repository.counts(
            toolId,
            ToolRecordCountQuery(
                collection = request.collection,
                groupKeys = request.groupKeys,
                tag1 = request.tag1,
                tag1Not = request.tag1Not,
                tag2 = request.tag2,
                dedupe = parseDedupe(request.dedupe),
                dedupeGroupKeys = request.dedupeGroupKeys,
                sortBy = parseSortBy(request.sortBy),
                descending = request.descending,
            ),
        )
        RuntimeRecordCountResult(byGroup = result.byGroup, total = result.total)
    }

    override suspend fun clear(collection: String?) = withAccess {
        if (!canAccess()) throw RuntimeHandlerException(RuntimeRpcErrorCode.PERMISSION_DENIED, "Storage permission is disabled")
        if (collection == null) {
            checkResult(repository.clearTool(toolId))
        } else {
            when (val result = repository.delete(toolId, ToolRecordDelete(collection = collection, all = true))) {
                is DataResult.Success -> Unit
                is DataResult.Failure.NotFound -> throw RuntimeHandlerException(RuntimeRpcErrorCode.NOT_FOUND, "Tool was removed")
                is DataResult.Failure.InvalidInput -> throw RuntimeHandlerException(RuntimeRpcErrorCode.INVALID_REQUEST, "Invalid collection")
                is DataResult.Failure -> throw RuntimeHandlerException(RuntimeRpcErrorCode.INTERNAL_ERROR, "无法清除工具数据，请稍后重试")
            }
        }
    }

    private suspend fun <T> withAccess(action: suspend () -> T): T = withContext(Dispatchers.IO) {
        withRuntimeStorageAccess(toolId, ToolStorageNamespace.Standard, canAccess, action)
    }

    private fun decodeRecordsBounded(records: List<ToolRecord>): List<RuntimeRecordItem> {
        val budget = maxResponseBytes.toLong()
        var used = 2L
        val result = ArrayList<RuntimeRecordItem>(records.size)
        for (record in records) {
            val decoded = RuntimeValueJson.decode(record.payloadJson)
                ?: throw RuntimeHandlerException(RuntimeRpcErrorCode.INTERNAL_ERROR, "Stored record cannot be read")
            val entryBytes = RuntimeRpcJson.encodedValueBytes(decoded) + 128L
            used += entryBytes
            if (used > budget) {
                throw RuntimeHandlerException(RuntimeRpcErrorCode.QUOTA_EXCEEDED, "Record query response is too large; request fewer items")
            }
            result += RuntimeRecordItem(
                id = record.recordId,
                groupKey = record.groupKey,
                tag1 = record.tag1,
                tag2 = record.tag2,
                sortPrimary = record.sortPrimary,
                sortSecondary = record.sortSecondary,
                searchText = record.searchText,
                dedupeKey1 = record.dedupeKey1,
                dedupeKey2 = record.dedupeKey2,
                value = decoded,
                updatedAt = record.updatedAt,
            )
        }
        return result
    }

    private fun parseSortBy(value: String): ToolRecordSortBy = when (value) {
        "secondary" -> ToolRecordSortBy.SECONDARY
        else -> ToolRecordSortBy.PRIMARY
    }

    private fun parseDedupe(value: String): ToolRecordDedupe = when (value) {
        "key1" -> ToolRecordDedupe.KEY1
        "key2" -> ToolRecordDedupe.KEY2
        "either" -> ToolRecordDedupe.EITHER
        else -> ToolRecordDedupe.NONE
    }

    private fun checkResult(result: DataResult<Unit>) {
        when (result) {
            is DataResult.Success -> Unit
            is DataResult.Failure.NotFound -> throw RuntimeHandlerException(RuntimeRpcErrorCode.NOT_FOUND, "Tool was removed")
            is DataResult.Failure.InvalidInput -> throw RuntimeHandlerException(RuntimeRpcErrorCode.INVALID_REQUEST, "Invalid storage record request")
            is DataResult.Failure -> throw RuntimeHandlerException(RuntimeRpcErrorCode.INTERNAL_ERROR, "无法写入工具数据，请检查手机剩余空间后重试")
        }
    }
}
