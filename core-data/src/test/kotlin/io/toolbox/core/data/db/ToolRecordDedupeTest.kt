package io.toolbox.core.data.db

import io.toolbox.core.data.ToolRecordDedupe
import org.junit.Assert.assertEquals
import org.junit.Test

class ToolRecordDedupeTest {
    @Test
    fun `either mode hides later copies matching key1 or key2 and ignores empty keys`() {
        val rows = listOf(
            ToolRecordIndexRow("10", "1", "read", "0", "Same Title", "https://a.test/1"),
            ToolRecordIndexRow("9", "2", "unread", "0", "Same Title", "https://a.test/2"),
            ToolRecordIndexRow("8", "1", "unread", "0", "Other Title", "https://a.test/1"),
            ToolRecordIndexRow("7", "1", "unread", "0", "", ""),
            ToolRecordIndexRow("6", "1", "unread", "0", "", ""),
            ToolRecordIndexRow("5", "2", "unread", "0", "Different", "https://a.test/2"),
        )
        // Row 9 was hidden by key1, so its url (a.test/2) must NOT hide row 5.
        assertEquals(setOf("9", "8"), RoomToolRecordRepository.computeHiddenDuplicateIds(rows, ToolRecordDedupe.EITHER))
        assertEquals(setOf("9"), RoomToolRecordRepository.computeHiddenDuplicateIds(rows, ToolRecordDedupe.KEY1))
        assertEquals(setOf("8", "5"), RoomToolRecordRepository.computeHiddenDuplicateIds(rows, ToolRecordDedupe.KEY2))
        assertEquals(emptySet<String>(), RoomToolRecordRepository.computeHiddenDuplicateIds(rows, ToolRecordDedupe.NONE))
    }
}
