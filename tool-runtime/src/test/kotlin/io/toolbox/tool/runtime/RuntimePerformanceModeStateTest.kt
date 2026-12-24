package io.toolbox.tool.runtime

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RuntimePerformanceModeStateTest {
    @Test
    fun performanceModeDefaultsFalseAndUpdatesStateValueWithRevision() {
        val coordinator = RuntimePresentationCoordinator("gen-1") { 1_000L }
        assertFalse(coordinator.state().performanceMode)
        assertEquals(RpcValue.Bool(false), coordinator.stateValue().value["performanceMode"])

        assertFalse(coordinator.setPerformanceMode(false))
        assertEquals(0L, coordinator.state().revision)

        assertTrue(coordinator.setPerformanceMode(true))
        assertTrue(coordinator.state().performanceMode)
        assertEquals(1L, coordinator.state().revision)
        assertEquals(RpcValue.Bool(true), coordinator.stateValue().value["performanceMode"])

        assertTrue(coordinator.setPerformanceMode(false))
        assertFalse(coordinator.state().performanceMode)
        assertEquals(2L, coordinator.state().revision)
        assertEquals(RpcValue.Bool(false), coordinator.stateValue().value["performanceMode"])
    }
}
