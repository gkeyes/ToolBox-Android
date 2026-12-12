package io.toolbox.tool.runtime

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class RuntimeBackgroundActivityTest {
    private fun parse(vararg fields: Pair<String, RpcValue>) = RpcValue.ObjectValue(
        mapOf<String, RpcValue>("sessionId" to RpcValue.StringValue("s"), "text" to RpcValue.StringValue("同步失败")) + fields,
    ).toBackgroundActivityRequest()

    @Test fun legacyTextCannotCreateAnOutcome() {
        assertNull(parse().outcome)
        assertNull(parse().nextRunAt)
    }

    @Test fun anExplicitCheckIsIndependentOfItsDisplayText() {
        val request = parse("outcome" to RpcValue.StringValue("success"), "nextRunAt" to RpcValue.Number(42.0))
        assertEquals(RuntimeActivityOutcome.SUCCESS, request.outcome)
        assertEquals(42L, request.nextRunAt)
        assertEquals(RuntimeActivityOutcome.FAILURE, parse("outcome" to RpcValue.StringValue("failure")).outcome)
        assertNull(parse("nextRunAt" to RpcValue.Number(42.0)).outcome)
    }

    @Test fun rejectsInventedOutcomesInvalidTimesAndUnexpectedFields() {
        assertThrows(IllegalArgumentException::class.java) { parse("outcome" to RpcValue.StringValue("manual")) }
        for (value in listOf(-1.0, 0.0, 0.5, 9007199254740992.0)) {
            assertThrows(IllegalArgumentException::class.java) { parse("nextRunAt" to RpcValue.Number(value)) }
        }
        assertThrows(IllegalArgumentException::class.java) { parse("typo" to RpcValue.Number(1.0)) }
    }
}
