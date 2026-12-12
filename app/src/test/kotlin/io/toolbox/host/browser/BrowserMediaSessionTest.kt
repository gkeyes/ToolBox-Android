package io.toolbox.host.browser

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class BrowserMediaSessionTest {
    @Test fun closingTheSheetCancelsDelayedCollectionAndDropsLateReplies() = runTest {
        val session = BrowserMediaSession()
        session.start(this)
        session.pageFinished(this) { error("dismissed page was collected") }
        session.dismiss()
        advanceTimeBy(2_600)
        assertFalse(session.visible)
        assertFalse(session.running)
        assertFalse(session.capturing)
        assertEquals("", session.report)

        session.start(this)
        var previous = -1
        session.pageFinished(this) { previous = it }
        advanceTimeBy(2_600)
        assertTrue(previous >= 0)
        session.dismiss()
        session.publish(previous) { error("stale DOM reply decoded") }
        assertEquals("", session.report)
    }

    @Test fun navigationAndDuplicateFinishEventsCollectOnlyTheLatestDocument() = runTest {
        val session = BrowserMediaSession()
        session.start(this)
        session.record("old page")
        session.pageFinished(this) { error("obsolete document collected") }
        session.documentStarted()
        session.record("new page")
        session.pageFinished(this) { error("duplicate collection") }
        var request = -1
        session.pageFinished(this) { request = it }
        advanceTimeBy(2_600)
        assertTrue(request >= 0)
        session.publish(request) { it.joinToString() }
        assertEquals("new page", session.report)
        assertFalse(session.running)
        session.documentStarted()
        assertFalse(session.visible)
        assertEquals("", session.report)
    }

    @Test fun rendererSilenceEndsCaptureAndAllowsRetry() = runTest {
        val session = BrowserMediaSession()
        session.start(this)
        var request = -1
        session.pageFinished(this) { request = it }
        advanceTimeBy(30_001)
        assertTrue(request >= 0)
        assertFalse(session.running)
        assertFalse(session.capturing)
        assertTrue(session.report.contains("重新诊断"))
        session.start(this)
        session.publish(request) { error("old result replaced retry") }
        assertTrue(session.capturing)
        session.dismiss()
    }

    @Test fun boundedEventsAreFrozenDuringDomReadAndClearedAfterPublish() = runTest {
        val session = BrowserMediaSession()
        session.start(this)
        repeat(50) { session.record("event-$it") }
        var request = -1
        session.pageFinished(this) { request = it }
        advanceTimeBy(2_600)
        session.record("late")
        session.publish(request) { events ->
            assertEquals(30, events.size)
            assertEquals("event-20", events.first())
            assertEquals("event-49", events.last())
            "complete"
        }
        assertEquals("complete", session.report)
        session.publish(request) { error("duplicate DOM reply") }
        session.dismiss()
        assertEquals("", session.report)
    }
}
