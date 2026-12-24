package io.toolbox.core.data.db

import androidx.room.testing.MigrationTestHelper
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.toolbox.core.data.CoreDataFactory
import io.toolbox.core.data.DataResult
import io.toolbox.core.data.SecurityProfile
import io.toolbox.core.data.ToolRecordCountQuery
import io.toolbox.core.data.ToolRecordDedupe
import io.toolbox.core.data.ToolRecordDelete
import io.toolbox.core.data.ToolRecordPatch
import io.toolbox.core.data.ToolRecordQuery
import io.toolbox.core.data.ToolRecordSortBy
import io.toolbox.core.data.ToolRecordWrite
import java.io.File
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Exercises [RoomToolRecordRepository] against a real Android SQLite database: CursorWindow-safe
 * multi-megabyte reads, >999 SQL bind chunking, numeric tie-breaking, dedupe/counts parity,
 * ON DELETE CASCADE, checkpoint/restore, and SQLite memory trimming.
 */
@RunWith(AndroidJUnit4::class)
class ToolRecordRepositoryTest {
    @get:Rule
    val helper = MigrationTestHelper(InstrumentationRegistry.getInstrumentation(), ToolBoxDatabase::class.java)

    @Test
    fun recordsSupportLargePayloadsQueryDedupeCountsChunkingAndMemoryTrim() = runBlocking(Dispatchers.IO) {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val name = "tool-records-${UUID.randomUUID()}.db"
        val checkpoint = File(context.cacheDir, "$name.checkpoint")
        val largePayload = buildString {
            append("{\"content\":\"")
            repeat(LARGE_PAYLOAD_CHARS) { append(if (it % 3 == 0) '中' else 'x') }
            append("\"}")
        }
        try {
            helper.createDatabase(name, 2).use { db ->
                db.execSQL(
                    "INSERT INTO tools (id, name, securityProfile, installedAt) VALUES ('nextflux', 'NextFlux', ?, 1)",
                    arrayOf<Any?>(SecurityProfile.STRICT.name),
                )
            }
            CoreDataFactory.create(context, name, "settings-$name").use { stores ->
                val records = stores.repositories.records

                // 1. Put normal & oversized (>2 MiB CursorWindow) records and read them together.
                val putBodies = records.putAll(
                    toolId = "nextflux",
                    collection = "bodies",
                    items = listOf(
                        ToolRecordWrite(recordId = "1", groupKey = "10", payloadJson = "{\"content\":\"small-1\"}"),
                        ToolRecordWrite(recordId = "2", groupKey = "10", payloadJson = largePayload),
                        ToolRecordWrite(recordId = "3", groupKey = "20", payloadJson = "{\"content\":\"small-3\"}"),
                    ),
                    updatedAt = 100L,
                )
                assertTrue(putBodies is DataResult.Success)
                val loadedBodies = records.get("nextflux", "bodies", listOf("1", "2", "3"))
                assertEquals(listOf("1", "2", "3"), loadedBodies.map { it.recordId })
                assertEquals(largePayload, loadedBodies[1].payloadJson)
                assertEquals("{\"content\":\"small-3\"}", loadedBodies[2].payloadJson)

                // 2. Numeric tie-break, dedupe, read-copy suppression, and starred isolation.
                val articles = listOf(
                    ToolRecordWrite(
                        recordId = "2", groupKey = "10", tag1 = "unread", tag2 = "0",
                        sortPrimary = "2026-12-24T10:00:00Z", sortSecondary = "2026-12-24T10:00:00Z",
                        searchText = "same story alpha", dedupeKey1 = "same story", dedupeKey2 = "https://a/1",
                        payloadJson = "{\"id\":2}",
                    ),
                    ToolRecordWrite(
                        recordId = "10", groupKey = "20", tag1 = "read", tag2 = "1",
                        sortPrimary = "2026-12-24T10:00:00Z", sortSecondary = "2026-12-24T10:00:00Z",
                        searchText = "same story beta", dedupeKey1 = "same story", dedupeKey2 = "https://a/2",
                        payloadJson = "{\"id\":10}",
                    ),
                    ToolRecordWrite(
                        recordId = "11", groupKey = "10", tag1 = "unread", tag2 = "1",
                        sortPrimary = "2026-12-24T09:00:00Z", sortSecondary = "2026-12-24T11:00:00Z",
                        searchText = "unique gamma", dedupeKey1 = "unique gamma", dedupeKey2 = "https://a/3",
                        payloadJson = "{\"id\":11}",
                    ),
                )
                assertTrue(records.putAll("nextflux", "articles", articles, 200L) is DataResult.Success)
                assertEquals(listOf("articles", "bodies"), records.collections("nextflux").sorted())
                assertTrue(records.bytesUsed("nextflux") > largePayload.length)

                // Tie-break descending: numeric 10 > 2 (even though "10" < "2" lexicographically).
                val allDesc = records.query("nextflux", ToolRecordQuery(collection = "articles", sortBy = ToolRecordSortBy.PRIMARY, descending = true))
                assertEquals(listOf("10", "2", "11"), allDesc.ids)

                // Secondary sort descending puts 11 (11:00) first.
                val secDesc = records.query("nextflux", ToolRecordQuery(collection = "articles", sortBy = ToolRecordSortBy.SECONDARY, descending = true, idsOnly = true))
                assertEquals(listOf("11", "10", "2"), secDesc.ids)
                assertTrue(secDesc.items.isEmpty())

                // Dedupe EITHER hides unread id=2 behind newer read id=10!
                val unreadCounts = records.counts(
                    "nextflux",
                    ToolRecordCountQuery(
                        collection = "articles",
                        groupKeys = listOf("10", "20"),
                        tag1 = "unread",
                        tag1Not = "removed",
                        dedupe = ToolRecordDedupe.EITHER,
                    ),
                )
                assertEquals(mapOf("10" to 1), unreadCounts.byGroup)
                assertEquals(1, unreadCounts.total)

                // Starred counts only compare starred rows (id=10 and id=11 are both starred and unique).
                val starredCounts = records.counts(
                    "nextflux",
                    ToolRecordCountQuery(
                        collection = "articles",
                        groupKeys = listOf("10", "20"),
                        tag2 = "1",
                        dedupe = ToolRecordDedupe.EITHER,
                    ),
                )
                assertEquals(2, starredCounts.total)

                // 3. Patch multiple fields and verify last-write-wins for duplicate patch ids.
                val patched = records.patch(
                    "nextflux",
                    "articles",
                    listOf(
                        ToolRecordPatch(recordId = "11", tag1 = "read", payloadJson = "{\"id\":11,\"s\":1}"),
                        ToolRecordPatch(recordId = "11", tag2 = "0", payloadJson = "{\"id\":11,\"s\":2}"),
                    ),
                    300L,
                )
                assertTrue(patched is DataResult.Success)
                val updated11 = (patched as DataResult.Success).value.single()
                assertEquals("read", updated11.tag1)
                assertEquals("0", updated11.tag2)
                assertEquals("{\"id\":11,\"s\":2}", updated11.payloadJson)

                // 4. Checkpoint & restore preserves both normal and >2 MiB records.
                stores.backup.checkpoint(checkpoint)
                stores.backup.restoreCheckpoint(checkpoint)
                assertEquals(largePayload, records.get("nextflux", "bodies", listOf("2")).single().payloadJson)

                // 5. > 400 bind parameters chunking for putAll, query, and bulk delete + SQLite trim.
                val bulkItems = (1..450).map { i ->
                    ToolRecordWrite(
                        recordId = (1000 + i).toString(),
                        groupKey = "bulk",
                        tag1 = "unread",
                        sortPrimary = "2026-12-24T00:00:%02dZ".format(i % 60),
                        searchText = "bulk item $i",
                        payloadJson = "{\"n\":$i}",
                    )
                }
                assertTrue(records.putAll("nextflux", "bulk", bulkItems, 400L) is DataResult.Success)
                val bulkIds = bulkItems.map { it.recordId }
                val bulkQuery = records.query("nextflux", ToolRecordQuery(collection = "bulk", ids = bulkIds, limit = 500, idsOnly = true))
                assertEquals(450, bulkQuery.total)
                assertEquals(450, bulkQuery.ids.size)
                assertFalse(bulkQuery.hasMore)

                val deleted = records.delete("nextflux", ToolRecordDelete(collection = "bulk", ids = bulkIds))
                assertEquals(DataResult.Success(450), deleted)
                stores.trimMemory(aggressive = false)
                stores.trimMemory(aggressive = true)

                // 6. ON DELETE CASCADE removes tool_records when the owning tool is deleted.
                assertTrue(stores.repositories.lifecycle.deleteToolCatalog("nextflux") is DataResult.Success)
                assertTrue(records.collections("nextflux").isEmpty())
                assertEquals(0L, records.bytesUsed("nextflux"))
            }
        } finally {
            checkpoint.delete()
            context.deleteDatabase(name)
        }
    }

    private companion object {
        // ~2.6 MB of UTF-8 (Chinese + ASCII), safely exceeding Android's ~2 MiB CursorWindow.
        const val LARGE_PAYLOAD_CHARS = 1_600_000
    }
}
