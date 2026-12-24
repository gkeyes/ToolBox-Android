package io.toolbox.core.data

data class ToolRecord(
    val toolId: String,
    val collection: String,
    val recordId: String,
    val groupKey: String,
    val tag1: String,
    val tag2: String,
    val sortPrimary: String,
    val sortSecondary: String,
    val searchText: String,
    val dedupeKey1: String,
    val dedupeKey2: String,
    val payloadJson: String,
    val updatedAt: Long,
    val bytes: Int,
)

data class ToolRecordWrite(
    val recordId: String,
    val groupKey: String = "",
    val tag1: String = "",
    val tag2: String = "",
    val sortPrimary: String = "",
    val sortSecondary: String = "",
    val searchText: String = "",
    val dedupeKey1: String = "",
    val dedupeKey2: String = "",
    val payloadJson: String,
)

data class ToolRecordPatch(
    val recordId: String,
    val groupKey: String? = null,
    val tag1: String? = null,
    val tag2: String? = null,
    val sortPrimary: String? = null,
    val sortSecondary: String? = null,
    val searchText: String? = null,
    val dedupeKey1: String? = null,
    val dedupeKey2: String? = null,
    val payloadJson: String? = null,
)

enum class ToolRecordSortBy { PRIMARY, SECONDARY }

enum class ToolRecordDedupe { NONE, KEY1, KEY2, EITHER }

data class ToolRecordQuery(
    val collection: String,
    val ids: List<String>? = null,
    val groupKeys: List<String>? = null,
    val tag1: String? = null,
    val tag1Not: String? = null,
    val tag2: String? = null,
    val search: String? = null,
    val sortBy: ToolRecordSortBy = ToolRecordSortBy.PRIMARY,
    val descending: Boolean = true,
    val sortMin: String? = null,
    val sortMax: String? = null,
    val dedupe: ToolRecordDedupe = ToolRecordDedupe.NONE,
    val dedupeGroupKeys: List<String>? = null,
    val dedupeTag2Only: String? = null,
    val limit: Int = 50,
    val offset: Int = 0,
    val idsOnly: Boolean = false,
)

data class ToolRecordPage(
    val items: List<ToolRecord>,
    val ids: List<String>,
    val total: Int,
    val hasMore: Boolean,
)

data class ToolRecordCountQuery(
    val collection: String,
    val groupKeys: List<String>? = null,
    val tag1: String? = null,
    val tag1Not: String? = null,
    val tag2: String? = null,
    val dedupe: ToolRecordDedupe = ToolRecordDedupe.NONE,
    val dedupeGroupKeys: List<String>? = null,
    val sortBy: ToolRecordSortBy = ToolRecordSortBy.PRIMARY,
    val descending: Boolean = true,
)

data class ToolRecordCounts(
    val byGroup: Map<String, Int>,
    val total: Int,
)

data class ToolRecordDelete(
    val collection: String,
    val ids: List<String>? = null,
    val groupKeys: List<String>? = null,
    val tag1: String? = null,
    val tag2: String? = null,
    val all: Boolean = false,
)

interface ToolRecordRepository {
    suspend fun get(toolId: String, collection: String, ids: List<String>): List<ToolRecord>
    suspend fun putAll(toolId: String, collection: String, items: List<ToolRecordWrite>, updatedAt: Long): DataResult<Unit>
    suspend fun patch(toolId: String, collection: String, patches: List<ToolRecordPatch>, updatedAt: Long): DataResult<List<ToolRecord>>
    suspend fun delete(toolId: String, spec: ToolRecordDelete): DataResult<Int>
    suspend fun query(toolId: String, query: ToolRecordQuery): ToolRecordPage
    suspend fun counts(toolId: String, query: ToolRecordCountQuery): ToolRecordCounts
    suspend fun collections(toolId: String): List<String>
    suspend fun clearTool(toolId: String): DataResult<Unit>
    suspend fun bytesUsed(toolId: String): Long
}

internal object EmptyToolRecordRepository : ToolRecordRepository {
    override suspend fun get(toolId: String, collection: String, ids: List<String>): List<ToolRecord> = emptyList()
    override suspend fun putAll(toolId: String, collection: String, items: List<ToolRecordWrite>, updatedAt: Long): DataResult<Unit> = DataResult.Success(Unit)
    override suspend fun patch(toolId: String, collection: String, patches: List<ToolRecordPatch>, updatedAt: Long): DataResult<List<ToolRecord>> = DataResult.Success(emptyList())
    override suspend fun delete(toolId: String, spec: ToolRecordDelete): DataResult<Int> = DataResult.Success(0)
    override suspend fun query(toolId: String, query: ToolRecordQuery): ToolRecordPage = ToolRecordPage(emptyList(), emptyList(), 0, false)
    override suspend fun counts(toolId: String, query: ToolRecordCountQuery): ToolRecordCounts = ToolRecordCounts(emptyMap(), 0)
    override suspend fun collections(toolId: String): List<String> = emptyList()
    override suspend fun clearTool(toolId: String): DataResult<Unit> = DataResult.Success(Unit)
    override suspend fun bytesUsed(toolId: String): Long = 0L
}
