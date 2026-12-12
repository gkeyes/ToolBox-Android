package io.toolbox.core.data

/** At most four host timestamps per tool. Rows vanish with the tool and are skipped on restore. */
enum class SessionEvent(val storageKey: String) {
    SUCCESS("__toolbox.host.run.success.v1"),
    FAILURE("__toolbox.host.run.failure.v1"),
    MANUAL_STOP("__toolbox.host.run.manual-stop.v1"),
    ENDED("__toolbox.host.run.ended.v1"),
}

data class SessionHistory(
    val toolId: String,
    val toolName: String,
    val succeededAt: Long?,
    val failedAt: Long?,
    val manuallyStoppedAt: Long?,
    val endedAt: Long?,
)

data class ScheduledHistory(
    val toolId: String,
    val toolName: String,
    val succeededAt: Long?,
    val failedAt: Long?,
    val cancelledAt: Long?,
    val nextRunAt: Long?,
    val activeCount: Int,
)
