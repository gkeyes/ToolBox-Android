package io.toolbox.core.data.db

import androidx.room.withTransaction
import androidx.sqlite.db.SimpleSQLiteQuery
import io.toolbox.core.data.DataResult
import io.toolbox.core.data.ToolRecord
import io.toolbox.core.data.ToolRecordCountQuery
import io.toolbox.core.data.ToolRecordCounts
import io.toolbox.core.data.ToolRecordDedupe
import io.toolbox.core.data.ToolRecordDelete
import io.toolbox.core.data.ToolRecordPage
import io.toolbox.core.data.ToolRecordPatch
import io.toolbox.core.data.ToolRecordQuery
import io.toolbox.core.data.ToolRecordRepository
import io.toolbox.core.data.ToolRecordSortBy
import io.toolbox.core.data.ToolRecordWrite
import java.nio.charset.StandardCharsets
import java.util.Locale
import kotlinx.coroutines.CancellationException

internal class RoomToolRecordRepository(
    private val database: ToolBoxDatabase,
) : ToolRecordRepository {
    private val dao get() = database.records()

    override suspend fun get(toolId: String, collection: String, ids: List<String>): List<ToolRecord> {
        if (!isValidKey(collection) || ids.isEmpty()) return emptyList()
        return loadRecordsByIds(toolId, collection, ids)
    }

    override suspend fun putAll(
        toolId: String,
        collection: String,
        items: List<ToolRecordWrite>,
        updatedAt: Long,
    ): DataResult<Unit> {
        if (!isValidKey(collection)) return DataResult.Failure.InvalidInput("collection")
        if (items.isEmpty()) return DataResult.Success(Unit)
        if (items.any { !isValidKey(it.recordId) }) return DataResult.Failure.InvalidInput("recordId")
        return try {
            val entities = items.map { item ->
                ToolRecordEntity(
                    toolId = toolId,
                    collection = collection,
                    recordId = item.recordId,
                    groupKey = item.groupKey,
                    tag1 = item.tag1,
                    tag2 = item.tag2,
                    sortPrimary = item.sortPrimary,
                    sortSecondary = item.sortSecondary,
                    searchText = item.searchText,
                    dedupeKey1 = item.dedupeKey1,
                    dedupeKey2 = item.dedupeKey2,
                    payloadJson = item.payloadJson,
                    updatedAt = updatedAt,
                    bytes = recordBytes(item.payloadJson, item.searchText, item.dedupeKey1, item.dedupeKey2),
                )
            }
            database.withTransaction {
                if (database.tools().get(toolId) == null) return@withTransaction DataResult.Failure.NotFound("tool")
                for (chunk in entities.chunked(WRITE_BATCH_SIZE)) dao.putAll(chunk)
                DataResult.Success(Unit)
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            DataResult.Failure.StorageFailure("putToolRecords")
        }
    }

    override suspend fun patch(
        toolId: String,
        collection: String,
        patches: List<ToolRecordPatch>,
        updatedAt: Long,
    ): DataResult<List<ToolRecord>> {
        if (!isValidKey(collection)) return DataResult.Failure.InvalidInput("collection")
        if (patches.isEmpty()) return DataResult.Success(emptyList())
        if (patches.any { !isValidKey(it.recordId) }) return DataResult.Failure.InvalidInput("recordId")
        return try {
            database.withTransaction {
                if (database.tools().get(toolId) == null) return@withTransaction DataResult.Failure.NotFound("tool")
                val existingById = loadRecordsByIds(toolId, collection, patches.map { it.recordId })
                    .associateBy { it.recordId }
                val updatedEntities = ArrayList<ToolRecordEntity>(patches.size)
                val updatedRecords = ArrayList<ToolRecord>(patches.size)
                // If multiple patches target the same id, apply them in order.
                val working = existingById.toMutableMap()
                for (patch in patches) {
                    val current = working[patch.recordId] ?: continue
                    val nextPayload = patch.payloadJson ?: current.payloadJson
                    val nextSearch = patch.searchText ?: current.searchText
                    val nextDedupe1 = patch.dedupeKey1 ?: current.dedupeKey1
                    val nextDedupe2 = patch.dedupeKey2 ?: current.dedupeKey2
                    val nextBytes = recordBytes(nextPayload, nextSearch, nextDedupe1, nextDedupe2)
                    val merged = current.copy(
                        groupKey = patch.groupKey ?: current.groupKey,
                        tag1 = patch.tag1 ?: current.tag1,
                        tag2 = patch.tag2 ?: current.tag2,
                        sortPrimary = patch.sortPrimary ?: current.sortPrimary,
                        sortSecondary = patch.sortSecondary ?: current.sortSecondary,
                        searchText = nextSearch,
                        dedupeKey1 = nextDedupe1,
                        dedupeKey2 = nextDedupe2,
                        payloadJson = nextPayload,
                        updatedAt = updatedAt,
                        bytes = nextBytes,
                    )
                    working[patch.recordId] = merged
                }
                val touchedIds = LinkedHashSet<String>(patches.size)
                for (patch in patches) {
                    if (patch.recordId in existingById) touchedIds += patch.recordId
                }
                for (id in touchedIds) {
                    val record = working.getValue(id)
                    updatedRecords += record
                    updatedEntities += record.toEntity()
                }
                for (chunk in updatedEntities.chunked(WRITE_BATCH_SIZE)) dao.putAll(chunk)
                DataResult.Success(updatedRecords)
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            DataResult.Failure.StorageFailure("patchToolRecords")
        }
    }

    override suspend fun delete(toolId: String, spec: ToolRecordDelete): DataResult<Int> {
        if (!isValidKey(spec.collection)) return DataResult.Failure.InvalidInput("collection")
        return try {
            val result = database.withTransaction {
                if (database.tools().get(toolId) == null) return@withTransaction DataResult.Failure.NotFound("tool")
                val deleted = when {
                    spec.all -> dao.clearCollection(toolId, spec.collection)
                    spec.ids != null -> {
                        if (spec.ids.isEmpty()) 0
                        else spec.ids.distinct().chunked(SQL_IN_CHUNK).sumOf { chunk ->
                            dao.deleteByIds(toolId, spec.collection, chunk)
                        }
                    }
                    else -> {
                        val sql = database.openHelper.writableDatabase
                        val groupKeys = spec.groupKeys
                        if (groupKeys != null && groupKeys.isEmpty()) {
                            0
                        } else if (groupKeys != null) {
                            groupKeys.distinct().chunked(SQL_IN_CHUNK).sumOf { chunk ->
                                val clauses = ArrayList<String>()
                                val args = ArrayList<Any?>()
                                clauses += "toolId = ?"; args += toolId
                                clauses += "collection = ?"; args += spec.collection
                                clauses += "groupKey IN (${placeholders(chunk.size)})"; args.addAll(chunk)
                                spec.tag1?.let { clauses += "tag1 = ?"; args += it }
                                spec.tag2?.let { clauses += "tag2 = ?"; args += it }
                                sql.delete("tool_records", clauses.joinToString(" AND "), args.toTypedArray())
                            }
                        } else {
                            val clauses = ArrayList<String>()
                            val args = ArrayList<Any?>()
                            clauses += "toolId = ?"; args += toolId
                            clauses += "collection = ?"; args += spec.collection
                            spec.tag1?.let { clauses += "tag1 = ?"; args += it }
                            spec.tag2?.let { clauses += "tag2 = ?"; args += it }
                            sql.delete("tool_records", clauses.joinToString(" AND "), args.toTypedArray())
                        }
                    }
                }
                DataResult.Success(deleted)
            }
            if (result is DataResult.Success && result.value >= 64) {
                database.trimSqliteMemory(checkpointWal = result.value >= 256)
            }
            result
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            DataResult.Failure.StorageFailure("deleteToolRecords")
        }
    }

    override suspend fun query(toolId: String, query: ToolRecordQuery): ToolRecordPage {
        if (!isValidKey(query.collection)) return ToolRecordPage(emptyList(), emptyList(), 0, false)
        val limit = query.limit.coerceAtLeast(0)
        val offset = query.offset.coerceAtLeast(0)
        if (query.ids != null && query.ids.isEmpty()) return ToolRecordPage(emptyList(), emptyList(), 0, false)
        if (query.groupKeys != null && query.groupKeys.isEmpty()) return ToolRecordPage(emptyList(), emptyList(), 0, false)

        val sortCol = sortColumn(query.sortBy)
        val orderBy = orderByClause(sortCol, query.descending)
        val normalizedSearch = query.search?.trim()?.lowercase(Locale.ROOT)?.takeIf { it.isNotEmpty() }

        val idsTooLarge = (query.ids?.size ?: 0) > SQL_IN_CHUNK
        val groupsTooLarge = (query.groupKeys?.size ?: 0) > SQL_IN_CHUNK

        // Pure SQL fast path: no dedupe and all IN lists fit in SQLite parameter limits.
        if (query.dedupe == ToolRecordDedupe.NONE && !idsTooLarge && !groupsTooLarge) {
            val (where, args) = buildFilterWhere(
                toolId = toolId,
                collection = query.collection,
                ids = query.ids,
                groupKeys = query.groupKeys,
                tag1 = query.tag1,
                tag1Not = query.tag1Not,
                tag2 = query.tag2,
                search = normalizedSearch,
                sortCol = sortCol,
                sortMin = query.sortMin,
                sortMax = query.sortMax,
            )
            val total = dao.rawCount(SimpleSQLiteQuery("SELECT COUNT(*) FROM tool_records WHERE $where", args.toTypedArray()))
            if (total == 0 || offset >= total || limit == 0) {
                return ToolRecordPage(emptyList(), emptyList(), total, hasMore = offset < total)
            }
            val pageArgs = ArrayList<Any?>(args.size + 2).apply {
                addAll(args)
                add(limit)
                add(offset)
            }
            val pageIds = dao.rawIds(
                SimpleSQLiteQuery(
                    "SELECT recordId FROM tool_records WHERE $where ORDER BY $orderBy LIMIT ? OFFSET ?",
                    pageArgs.toTypedArray(),
                ),
            )
            val items = if (query.idsOnly) emptyList() else loadRecordsByIds(toolId, query.collection, pageIds)
            return ToolRecordPage(items = items, ids = pageIds, total = total, hasMore = offset + pageIds.size < total)
        }

        // Index-only dedupe / large-IN path: never reads payloadJson for non-page rows.
        val hiddenIds: Set<String>
        val preloadedRows: List<ToolRecordIndexRow>?
        if (query.dedupe != ToolRecordDedupe.NONE) {
            val scopeGroups = query.dedupeGroupKeys ?: query.groupKeys
            if (scopeGroups != null && scopeGroups.isEmpty()) {
                return ToolRecordPage(emptyList(), emptyList(), 0, false)
            }
            val sqlScopeGroups = scopeGroups?.takeIf { it.size <= SQL_IN_CHUNK }
            val scopeGroupSet = scopeGroups?.takeIf { it.size > SQL_IN_CHUNK }?.toHashSet()
            val (scopeWhere, scopeArgs) = buildFilterWhere(
                toolId = toolId,
                collection = query.collection,
                ids = null,
                groupKeys = sqlScopeGroups,
                tag1 = null,
                tag1Not = query.tag1Not,
                tag2 = query.dedupeTag2Only,
                search = null,
                sortCol = sortCol,
                sortMin = null,
                sortMax = null,
            )
            val rawScope = dao.rawIndexRows(
                SimpleSQLiteQuery(
                    "SELECT recordId, groupKey, tag1, tag2, dedupeKey1, dedupeKey2 FROM tool_records WHERE $scopeWhere ORDER BY $orderBy",
                    scopeArgs.toTypedArray(),
                ),
            )
            val scopeRows = if (scopeGroupSet != null) rawScope.filter { it.groupKey in scopeGroupSet } else rawScope
            hiddenIds = computeHiddenDuplicateIds(scopeRows, query.dedupe)
            preloadedRows = if (normalizedSearch == null && query.sortMin == null && query.sortMax == null && query.ids == null) {
                scopeRows
            } else {
                null
            }
        } else {
            hiddenIds = emptySet()
            preloadedRows = null
        }

        val groupFilterSet = query.groupKeys?.toHashSet()
        val matchingIds: List<String> = if (preloadedRows != null) {
            val result = ArrayList<String>(preloadedRows.size)
            for (row in preloadedRows) {
                if (row.recordId in hiddenIds) continue
                if (groupFilterSet != null && row.groupKey !in groupFilterSet) continue
                if (query.tag1 != null && row.tag1 != query.tag1) continue
                if (query.tag1Not != null && row.tag1 == query.tag1Not) continue
                if (query.tag2 != null && row.tag2 != query.tag2) continue
                result += row.recordId
            }
            result
        } else {
            val sqlIds = query.ids?.takeIf { it.size <= SQL_IN_CHUNK }
            val idFilterSet = query.ids?.takeIf { it.size > SQL_IN_CHUNK }?.toHashSet()
            val sqlGroups = query.groupKeys?.takeIf { it.size <= SQL_IN_CHUNK }
            val kotlinGroupSet = query.groupKeys?.takeIf { it.size > SQL_IN_CHUNK }?.toHashSet()
            val (where, args) = buildFilterWhere(
                toolId = toolId,
                collection = query.collection,
                ids = sqlIds,
                groupKeys = sqlGroups,
                tag1 = query.tag1,
                tag1Not = query.tag1Not,
                tag2 = query.tag2,
                search = normalizedSearch,
                sortCol = sortCol,
                sortMin = query.sortMin,
                sortMax = query.sortMax,
            )
            if (kotlinGroupSet != null) {
                val rows = dao.rawIndexRows(
                    SimpleSQLiteQuery(
                        "SELECT recordId, groupKey, tag1, tag2, dedupeKey1, dedupeKey2 FROM tool_records WHERE $where ORDER BY $orderBy",
                        args.toTypedArray(),
                    ),
                )
                rows.mapNotNull { row ->
                    if (row.recordId in hiddenIds) null
                    else if (row.groupKey !in kotlinGroupSet) null
                    else if (idFilterSet != null && row.recordId !in idFilterSet) null
                    else row.recordId
                }
            } else {
                val ids = dao.rawIds(
                    SimpleSQLiteQuery(
                        "SELECT recordId FROM tool_records WHERE $where ORDER BY $orderBy",
                        args.toTypedArray(),
                    ),
                )
                if (hiddenIds.isEmpty() && idFilterSet == null) ids
                else ids.filter { id ->
                    id !in hiddenIds && (idFilterSet == null || id in idFilterSet)
                }
            }
        }

        val total = matchingIds.size
        if (total == 0 || offset >= total || limit == 0) {
            return ToolRecordPage(emptyList(), emptyList(), total, hasMore = offset < total)
        }
        val end = minOf(total, offset + limit)
        val pageIds = matchingIds.subList(offset, end)
        val items = if (query.idsOnly) emptyList() else loadRecordsByIds(toolId, query.collection, pageIds)
        return ToolRecordPage(items = items, ids = pageIds, total = total, hasMore = end < total)
    }

    override suspend fun counts(toolId: String, query: ToolRecordCountQuery): ToolRecordCounts {
        if (!isValidKey(query.collection)) return ToolRecordCounts(emptyMap(), 0)
        if (query.groupKeys != null && query.groupKeys.isEmpty()) return ToolRecordCounts(emptyMap(), 0)

        val groupsTooLarge = (query.groupKeys?.size ?: 0) > SQL_IN_CHUNK
        if (query.dedupe == ToolRecordDedupe.NONE && !groupsTooLarge) {
            val (where, args) = buildFilterWhere(
                toolId = toolId,
                collection = query.collection,
                ids = null,
                groupKeys = query.groupKeys,
                tag1 = query.tag1,
                tag1Not = query.tag1Not,
                tag2 = query.tag2,
                search = null,
                sortCol = sortColumn(query.sortBy),
                sortMin = null,
                sortMax = null,
            )
            val rows = dao.rawGroupCounts(
                SimpleSQLiteQuery(
                    "SELECT groupKey, COUNT(*) AS count FROM tool_records WHERE $where GROUP BY groupKey",
                    args.toTypedArray(),
                ),
            )
            val byGroup = LinkedHashMap<String, Int>(rows.size)
            var total = 0
            for (row in rows) {
                byGroup[row.groupKey] = row.count
                total += row.count
            }
            return ToolRecordCounts(byGroup, total)
        }

        val sortCol = sortColumn(query.sortBy)
        val orderBy = orderByClause(sortCol, query.descending)
        val scopeGroups = query.dedupeGroupKeys ?: query.groupKeys
        if (scopeGroups != null && scopeGroups.isEmpty()) return ToolRecordCounts(emptyMap(), 0)
        val sqlScopeGroups = scopeGroups?.takeIf { it.size <= SQL_IN_CHUNK }
        val scopeGroupSet = scopeGroups?.takeIf { it.size > SQL_IN_CHUNK }?.toHashSet()

        val (scopeWhere, scopeArgs) = buildFilterWhere(
            toolId = toolId,
            collection = query.collection,
            ids = null,
            groupKeys = sqlScopeGroups,
            tag1 = if (query.dedupe == ToolRecordDedupe.NONE) query.tag1 else null,
            tag1Not = query.tag1Not,
            tag2 = query.tag2,
            search = null,
            sortCol = sortCol,
            sortMin = null,
            sortMax = null,
        )
        val rawRows = dao.rawIndexRows(
            SimpleSQLiteQuery(
                "SELECT recordId, groupKey, tag1, tag2, dedupeKey1, dedupeKey2 FROM tool_records WHERE $scopeWhere ORDER BY $orderBy",
                scopeArgs.toTypedArray(),
            ),
        )
        val scopeRows = if (scopeGroupSet != null) rawRows.filter { it.groupKey in scopeGroupSet } else rawRows
        val hiddenIds = if (query.dedupe != ToolRecordDedupe.NONE) {
            computeHiddenDuplicateIds(scopeRows, query.dedupe)
        } else {
            emptySet()
        }
        val targetGroupSet = query.groupKeys?.toHashSet()
        val byGroup = LinkedHashMap<String, Int>()
        var total = 0
        for (row in scopeRows) {
            if (row.recordId in hiddenIds) continue
            if (targetGroupSet != null && row.groupKey !in targetGroupSet) continue
            if (query.tag1 != null && row.tag1 != query.tag1) continue
            if (query.tag1Not != null && row.tag1 == query.tag1Not) continue
            if (query.tag2 != null && row.tag2 != query.tag2) continue
            byGroup[row.groupKey] = (byGroup[row.groupKey] ?: 0) + 1
            total += 1
        }
        return ToolRecordCounts(byGroup, total)
    }

    override suspend fun collections(toolId: String): List<String> = dao.collections(toolId)

    override suspend fun clearTool(toolId: String): DataResult<Unit> = try {
        val result = database.withTransaction {
            dao.clearTool(toolId)
            DataResult.Success(Unit)
        }
        database.trimSqliteMemory(checkpointWal = true)
        result
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        DataResult.Failure.StorageFailure("clearToolRecords")
    }

    override suspend fun bytesUsed(toolId: String): Long = dao.bytesUsed(toolId)

    /**
     * CursorWindow-safe batch loader: reads lightweight headers first, batches normal payloads under
     * the ~2 MiB CursorWindow budget, and slices any oversized payload individually via SQLite substr.
     */
    private suspend fun loadRecordsByIds(
        toolId: String,
        collection: String,
        ids: List<String>,
    ): List<ToolRecord> {
        if (ids.isEmpty()) return emptyList()
        val uniqueIds = ids.distinct()
        val headers = ArrayList<ToolRecordHeaderRow>(uniqueIds.size)
        for (chunk in uniqueIds.chunked(SQL_IN_CHUNK)) {
            headers.addAll(dao.headersByIds(toolId, collection, chunk))
        }
        if (headers.isEmpty()) return emptyList()

        val loadedById = HashMap<String, ToolRecord>(headers.size)
        val batchIds = ArrayList<String>()
        var batchChars = 0
        val largeHeaders = ArrayList<ToolRecordHeaderRow>()

        suspend fun flushBatch() {
            if (batchIds.isEmpty()) return
            for (entity in dao.getByIds(toolId, collection, batchIds)) {
                loadedById[entity.recordId] = entity.toDomain()
            }
            batchIds.clear()
            batchChars = 0
        }

        for (header in headers) {
            if (header.payloadLength > SMALL_PAYLOAD_CHARS) {
                largeHeaders += header
                continue
            }
            if (batchIds.size >= READ_BATCH_ROWS || (batchIds.isNotEmpty() && batchChars + header.payloadLength > READ_BATCH_CHARS)) {
                flushBatch()
            }
            batchIds += header.recordId
            batchChars += header.payloadLength
        }
        flushBatch()

        for (header in largeHeaders) {
            val payload = readLargePayload(toolId, collection, header.recordId, header.payloadLength)
            loadedById[header.recordId] = ToolRecord(
                toolId = header.toolId,
                collection = header.collection,
                recordId = header.recordId,
                groupKey = header.groupKey,
                tag1 = header.tag1,
                tag2 = header.tag2,
                sortPrimary = header.sortPrimary,
                sortSecondary = header.sortSecondary,
                searchText = header.searchText,
                dedupeKey1 = header.dedupeKey1,
                dedupeKey2 = header.dedupeKey2,
                payloadJson = payload,
                updatedAt = header.updatedAt,
                bytes = header.bytes,
            )
        }

        return ids.mapNotNull { loadedById[it] }
    }

    private suspend fun readLargePayload(
        toolId: String,
        collection: String,
        recordId: String,
        expectedChars: Int,
    ): String {
        val builder = StringBuilder(expectedChars.coerceAtLeast(0))
        var start = 1
        while (start <= expectedChars) {
            val slice = dao.payloadSlice(toolId, collection, recordId, start, SLICE_CHARS) ?: break
            if (slice.isEmpty()) break
            builder.append(slice)
            start += slice.length
        }
        return builder.toString()
    }

    private fun buildFilterWhere(
        toolId: String,
        collection: String,
        ids: List<String>?,
        groupKeys: List<String>?,
        tag1: String?,
        tag1Not: String?,
        tag2: String?,
        search: String?,
        sortCol: String,
        sortMin: String?,
        sortMax: String?,
    ): Pair<String, ArrayList<Any?>> {
        val clauses = ArrayList<String>(10)
        val args = ArrayList<Any?>(16)
        clauses += "toolId = ?"; args += toolId
        clauses += "collection = ?"; args += collection
        if (ids != null) {
            val distinct = ids.distinct()
            clauses += "recordId IN (${placeholders(distinct.size)})"
            args.addAll(distinct)
        }
        if (groupKeys != null) {
            val distinct = groupKeys.distinct()
            clauses += "groupKey IN (${placeholders(distinct.size)})"
            args.addAll(distinct)
        }
        if (tag1 != null) {
            clauses += "tag1 = ?"; args += tag1
        }
        if (tag1Not != null) {
            clauses += "tag1 != ?"; args += tag1Not
        }
        if (tag2 != null) {
            clauses += "tag2 = ?"; args += tag2
        }
        if (search != null) {
            clauses += "instr(searchText, ?) > 0"; args += search
        }
        if (sortMin != null) {
            clauses += "$sortCol >= ?"; args += sortMin
        }
        if (sortMax != null) {
            clauses += "$sortCol <= ?"; args += sortMax
        }
        return clauses.joinToString(" AND ") to args
    }

    private fun sortColumn(sortBy: ToolRecordSortBy): String = when (sortBy) {
        ToolRecordSortBy.PRIMARY -> "sortPrimary"
        ToolRecordSortBy.SECONDARY -> "sortSecondary"
    }

    private fun orderByClause(sortCol: String, descending: Boolean): String {
        val dir = if (descending) "DESC" else "ASC"
        return "$sortCol $dir, CAST(recordId AS INTEGER) $dir, recordId $dir"
    }

    private fun placeholders(count: Int): String = List(count) { "?" }.joinToString(",")

    private fun isValidKey(value: String): Boolean = value.isNotBlank() && value.none(Char::isISOControl)

    private fun recordBytes(
        payloadJson: String,
        searchText: String,
        dedupeKey1: String,
        dedupeKey2: String,
    ): Int =
        payloadJson.toByteArray(StandardCharsets.UTF_8).size +
            searchText.toByteArray(StandardCharsets.UTF_8).size +
            dedupeKey1.toByteArray(StandardCharsets.UTF_8).size +
            dedupeKey2.toByteArray(StandardCharsets.UTF_8).size

    private fun ToolRecordEntity.toDomain(): ToolRecord = ToolRecord(
        toolId = toolId,
        collection = collection,
        recordId = recordId,
        groupKey = groupKey,
        tag1 = tag1,
        tag2 = tag2,
        sortPrimary = sortPrimary,
        sortSecondary = sortSecondary,
        searchText = searchText,
        dedupeKey1 = dedupeKey1,
        dedupeKey2 = dedupeKey2,
        payloadJson = payloadJson,
        updatedAt = updatedAt,
        bytes = bytes,
    )

    private fun ToolRecord.toEntity(): ToolRecordEntity = ToolRecordEntity(
        toolId = toolId,
        collection = collection,
        recordId = recordId,
        groupKey = groupKey,
        tag1 = tag1,
        tag2 = tag2,
        sortPrimary = sortPrimary,
        sortSecondary = sortSecondary,
        searchText = searchText,
        dedupeKey1 = dedupeKey1,
        dedupeKey2 = dedupeKey2,
        payloadJson = payloadJson,
        updatedAt = updatedAt,
        bytes = bytes,
    )

    internal companion object {
        private const val SQL_IN_CHUNK = 400
        private const val WRITE_BATCH_SIZE = 200
        private const val READ_BATCH_ROWS = 64
        private const val READ_BATCH_CHARS = 500_000
        private const val SMALL_PAYLOAD_CHARS = 250_000
        private const val SLICE_CHARS = 250_000

        /**
         * First occurrence in list order wins; later copies matching an already-kept dedupeKey1 or
         * dedupeKey2 (depending on [mode]) are hidden. Empty keys never match.
         */
        internal fun computeHiddenDuplicateIds(
            rows: List<ToolRecordIndexRow>,
            mode: ToolRecordDedupe,
        ): Set<String> {
            if (mode == ToolRecordDedupe.NONE || rows.size < 2) return emptySet()
            val checkKey1 = mode == ToolRecordDedupe.KEY1 || mode == ToolRecordDedupe.EITHER
            val checkKey2 = mode == ToolRecordDedupe.KEY2 || mode == ToolRecordDedupe.EITHER
            val seenKey1 = HashSet<String>()
            val seenKey2 = HashSet<String>()
            val hidden = HashSet<String>()
            for (row in rows) {
                val key1 = if (checkKey1) row.dedupeKey1 else ""
                val key2 = if (checkKey2) row.dedupeKey2 else ""
                val dup = (key1.isNotEmpty() && key1 in seenKey1) || (key2.isNotEmpty() && key2 in seenKey2)
                if (dup) {
                    hidden += row.recordId
                } else {
                    if (key1.isNotEmpty()) seenKey1 += key1
                    if (key2.isNotEmpty()) seenKey2 += key2
                }
            }
            return hidden
        }
    }
}
