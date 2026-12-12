package io.toolbox.core.data.db

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test

class ActiveTaskBatchTest {
    @Test fun emptyCatalogDoesNotQueryOrVisit() = runBlocking {
        visitActiveTaskBatches(emptyList(), { error("unexpected query") }) { error("unexpected visit") }
    }

    @Test fun batchesAreBoundedAndRestoreCallerOrderWithoutReadingAhead() = runBlocking {
        val ids = List(1025) { "tool-$it" }.reversed()
        val sizes = mutableListOf<Int>()
        val visited = mutableListOf<String>()
        visitActiveTaskBatches(ids, { batch ->
            assertEquals(sizes.sum() * 2, visited.size)
            sizes += batch.size
            batch.sorted().flatMap { listOf(row(it, "new"), row(it, "old")) }
        }) { visited += it.taskId }
        assertEquals(listOf(256, 256, 256, 256, 1), sizes)
        assertEquals(ids.flatMap { listOf("$it-new", "$it-old") }, visited)
    }

    @Test fun repeatedIdsAndMissingToolsKeepTheOriginalTraversalOrder() = runBlocking {
        val visited = mutableListOf<String>()
        visitActiveTaskBatches(listOf("b", "missing", "a", "b"), {
            listOf(row("a"), row("b"), row("other"))
        }) { visited += it.toolId }
        assertEquals(listOf("b", "a", "b"), visited)
    }

    @Test fun failedReadAndCancelledVisitorStopAtTheFirstFailure() = runBlocking {
        val failure = IllegalStateException("database unavailable")
        val read = runCatching {
            visitActiveTaskBatches(listOf("a"), { throw failure }) { error("unexpected visit") }
        }
        assertSame(failure, read.exceptionOrNull())

        val cancelled = CancellationException("stopped")
        var reads = 0
        val visit = runCatching {
            visitActiveTaskBatches(List(257) { "tool-$it" }, { batch ->
                reads++
                listOf(row(batch.first()))
            }) { throw cancelled }
        }
        assertSame(cancelled, visit.exceptionOrNull())
        assertEquals(1, reads)
    }

    private fun row(tool: String, key: String = "job") = BackgroundTaskEntity(
        taskId = "$tool-$key", toolId = tool, versionCode = 1, key = key,
        operation = "NOTIFY", specJson = "{}", periodic = false, intervalMinutes = null,
        state = "QUEUED", createdAt = 1, updatedAt = 1, nextRunAt = null, runAttempt = 0,
    )
}
