package io.toolbox.host.background

import io.toolbox.core.data.ScheduledHistory
import io.toolbox.core.data.SessionHistory
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TaskCenterTest {
    private val feed = SessionHistory("feed", "阅读器", 15, 10, null, null)
    private val build = SessionHistory("build", "构建守望", null, 30, 40, null)
    private val queue = ScheduledHistory("feed", "阅读器", 12, 20, null, 70, 2)

    @Test fun mergesLatestOutcomesByToolAndKeepsTheEarliestEstimate() {
        val rows = taskCenterRows(
            listOf(feed, build), listOf(queue), listOf("feed" to 80L, "feed" to 60L, "feed" to null),
        )
        assertEquals(listOf("build", "feed"), rows.map { it.toolId })
        assertEquals(listOf(RunStamp(RunKind.FAILURE, 20), RunStamp(RunKind.SUCCESS, 15)), rows.last().events)
        assertEquals(60L, rows.last().nextRunAt)
        assertEquals(5, rows.last().activeCount)
        assertEquals(RunKind.MANUAL_STOP, rows.first().events.first().kind)
        assertNull(rows.first().nextRunAt)
    }

    @Test fun toolDetailsDoNotMixOtherToolsOrResurrectTimers() {
        val rows = taskCenterRows(listOf(build, feed), listOf(queue), listOf("feed" to 33L), "build")
        assertEquals("build", rows.single().toolId)
        assertNull(rows.single().nextRunAt)
        assertEquals(0, rows.single().activeCount)
        assertTrue(taskCenterRows(emptyList(), emptyList(), listOf("removed" to 42L)).isEmpty())
    }

    @Test fun aScheduledTaskWithoutASessionHasItsOwnHistory() {
        val row = taskCenterRows(emptyList(), listOf(queue.copy(cancelledAt = 50, nextRunAt = null, activeCount = 0)), emptyList()).single()
        assertEquals("阅读器", row.name)
        assertEquals(RunKind.CANCELLED, row.events.first().kind)
        assertNull(row.nextRunAt)
    }

    @Test fun aLaterSuccessDoesNotEraseThePreviousFailureOrManualStop() {
        val row = taskCenterRows(listOf(build.copy(succeededAt = 60, endedAt = 50)), emptyList(), emptyList()).single()
        assertEquals(listOf(RunKind.SUCCESS, RunKind.ENDED, RunKind.MANUAL_STOP, RunKind.FAILURE), row.events.map { it.kind })
    }
}
