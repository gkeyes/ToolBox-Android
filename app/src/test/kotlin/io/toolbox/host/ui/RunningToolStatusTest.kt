package io.toolbox.host.ui

import io.toolbox.host.runtime.RuntimeBackgroundSessionUi
import org.junit.Assert.assertEquals
import org.junit.Test

class RunningToolStatusTest {
    private val session = RuntimeBackgroundSessionUi(
        "session", "reader", "阅读器", 1L, 12,
        activityPrimaryText = "11:34 已同步 · 新增 12 条", activitySecondaryText = "未读 102 条", activityUpdatedAt = 12L,
        livePrimaryText = "同步中", liveSecondaryText = "第 2 批", liveUpdatedAt = 10L, liveProgress = 20,
    )

    @Test fun latestReportWinsWithoutMixingCounts() {
        assertEquals(RunningToolStatusLines("11:34 已同步 · 新增 12 条", "未读 102 条"), runningToolStatusLines(session, false))
        assertEquals(RunningToolStatusLines("同步中", "第 2 批"), runningToolStatusLines(session.copy(liveUpdatedAt = 14L), false))
        assertEquals(RunningToolStatusLines("同步中"), runningToolStatusLines(session.copy(liveUpdatedAt = 14L, liveSecondaryText = " "), false))
    }

    @Test fun failureTintBelongsOnlyToTheReportBeingDisplayed() {
        val failed = session.copy(activityFailed = true, activityPrimaryText = "同步失败", activitySecondaryText = null)
        assertEquals(RunningToolStatusLines("同步失败", failed = true), runningToolStatusLines(failed, false))
        assertEquals(false, runningToolStatusLines(failed.copy(liveUpdatedAt = 15L), false).failed)
        assertEquals(false, runningToolStatusLines(failed.copy(statusText = "正在恢复"), false).failed)
        assertEquals(false, runningToolStatusLines(failed, true).failed)
    }

    @Test fun stoppingAndRecoveryOverrideSavedResults() {
        val recovering = session.copy(statusText = "正在恢复 · 网络中断 · 稍后重试")
        assertEquals(RunningToolStatusLines("正在恢复 · 网络中断", "稍后重试"), runningToolStatusLines(recovering, false))
        assertEquals(RunningToolStatusLines("正在停止后台会话"), runningToolStatusLines(recovering, true))
    }
}
