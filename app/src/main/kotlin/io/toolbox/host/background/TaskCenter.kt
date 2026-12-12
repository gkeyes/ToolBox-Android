package io.toolbox.host.background

import io.toolbox.core.data.BackgroundTaskRepository
import io.toolbox.core.data.ScheduledHistory
import io.toolbox.core.data.SessionHistory
import io.toolbox.host.runtime.RuntimeBackgroundSessionUi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.map

internal enum class RunKind(val label: String) {
    MANUAL_STOP("手动停止"), ENDED("会话结束"), CANCELLED("任务取消"), FAILURE("最近失败"), SUCCESS("最近成功"),
}

internal data class RunStamp(val kind: RunKind, val time: Long)

internal data class TaskCenterRow(
    val toolId: String,
    val name: String,
    val events: List<RunStamp>,
    val nextRunAt: Long?,
    val activeCount: Int,
)

internal data class TaskCenterState(
    val rows: List<TaskCenterRow> = emptyList(),
    val unavailable: Boolean = false,
)

/** The two sources invalidate independently. Never read payloads or observe one query per tool. */
internal fun observeTaskCenter(
    tasks: BackgroundTaskRepository,
    sessions: Flow<List<RuntimeBackgroundSessionUi>>,
    toolId: String? = null,
): Flow<TaskCenterState> = combine(
    tasks.observeSessionHistory().distinctUntilChanged(),
    tasks.observeScheduledHistory().distinctUntilChanged(),
    sessions.map { active -> active.map { it.toolId to it.nextRunAt } }.distinctUntilChanged(),
) { history, scheduled, estimates ->
    TaskCenterState(taskCenterRows(history, scheduled, estimates, toolId))
}.distinctUntilChanged().catch { emit(TaskCenterState(unavailable = true)) }.flowOn(Dispatchers.Default)

internal fun taskCenterRows(
    history: List<SessionHistory>,
    scheduled: List<ScheduledHistory>,
    estimates: List<Pair<String, Long?>>,
    toolId: String? = null,
): List<TaskCenterRow> {
    val records = history.associateBy(SessionHistory::toolId)
    val work = scheduled.associateBy(ScheduledHistory::toolId)
    val timers = estimates.groupBy({ it.first }, { it.second })
    return (records.keys + work.keys).filter { toolId == null || toolId == it }.map { id ->
        val log = records[id]
        val tasks = work[id]
        val events = listOfNotNull(
            log?.manuallyStoppedAt?.let { RunStamp(RunKind.MANUAL_STOP, it) },
            log?.endedAt?.let { RunStamp(RunKind.ENDED, it) },
            tasks?.cancelledAt?.let { RunStamp(RunKind.CANCELLED, it) },
            listOfNotNull(log?.failedAt, tasks?.failedAt).maxOrNull()?.let { RunStamp(RunKind.FAILURE, it) },
            listOfNotNull(log?.succeededAt, tasks?.succeededAt).maxOrNull()?.let { RunStamp(RunKind.SUCCESS, it) },
        ).sortedByDescending(RunStamp::time)
        val live = timers[id].orEmpty()
        TaskCenterRow(
            toolId = id, name = log?.toolName ?: checkNotNull(tasks).toolName,
            events = events,
            nextRunAt = (live + tasks?.nextRunAt).filterNotNull().minOrNull(),
            activeCount = live.size + (tasks?.activeCount ?: 0),
        )
    }.sortedWith(compareByDescending<TaskCenterRow> { it.events.firstOrNull()?.time }.thenBy { it.toolId })
}
