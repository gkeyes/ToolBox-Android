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
        assertEquals("full", coordinator.state().performanceTier)
        assertEquals(RpcValue.Bool(false), coordinator.stateValue().value["performanceMode"])
        assertEquals(RpcValue.StringValue("full"), coordinator.stateValue().value["performanceTier"])

        assertFalse(coordinator.setPerformanceMode(false))
        assertEquals(0L, coordinator.state().revision)

        assertTrue(coordinator.setPerformanceMode(true))
        assertTrue(coordinator.state().performanceMode)
        assertEquals("light", coordinator.state().performanceTier)
        assertEquals(1L, coordinator.state().revision)
        assertEquals(RpcValue.Bool(true), coordinator.stateValue().value["performanceMode"])
        assertEquals(RpcValue.StringValue("light"), coordinator.stateValue().value["performanceTier"])

        assertTrue(coordinator.setPerformanceMode(false))
        assertFalse(coordinator.state().performanceMode)
        assertEquals("full", coordinator.state().performanceTier)
        assertEquals(2L, coordinator.state().revision)
        assertEquals(RpcValue.Bool(false), coordinator.stateValue().value["performanceMode"])
        assertEquals(RpcValue.StringValue("full"), coordinator.stateValue().value["performanceTier"])
    }

    @Test
    fun fourTierPerformanceUpdatesSyncLegacyFlagAndNormalizeUnknownValues() {
        val coordinator = RuntimePresentationCoordinator("gen-2") { 2_000L }

        assertTrue(coordinator.setPerformanceTier("frosted"))
        assertEquals("frosted", coordinator.state().performanceTier)
        assertFalse(coordinator.state().performanceMode)
        assertEquals(1L, coordinator.state().revision)
        assertFalse(coordinator.setPerformanceTier("FROSTED"))
        assertEquals(1L, coordinator.state().revision)

        assertTrue(coordinator.setPerformanceTier("extreme"))
        assertEquals("extreme", coordinator.state().performanceTier)
        assertTrue(coordinator.state().performanceMode)
        assertEquals(2L, coordinator.state().revision)
        assertEquals(RpcValue.StringValue("extreme"), coordinator.stateValue().value["performanceTier"])
        assertEquals(RpcValue.Bool(true), coordinator.stateValue().value["performanceMode"])

        assertTrue(coordinator.setPerformanceTier("unknown-tier"))
        assertEquals("full", coordinator.state().performanceTier)
        assertFalse(coordinator.state().performanceMode)
        assertEquals(3L, coordinator.state().revision)
    }
}
