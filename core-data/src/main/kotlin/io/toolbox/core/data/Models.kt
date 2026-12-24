package io.toolbox.core.data

import java.nio.charset.StandardCharsets

@JvmInline
value class BundleLocator(val value: String) {
    init {
        require(value.isNotBlank()) { "Bundle locator must not be blank" }
        require(!value.startsWith('/') && '\\' !in value) { "Bundle locator must be relative" }
        require(value.split('/').none { it.isBlank() || it == "." || it == ".." }) {
            "Bundle locator must use normalized relative segments"
        }
    }
}

enum class SecurityProfile { STRICT, COMPAT }
enum class ThemeMode { SYSTEM, LIGHT, DARK, MONET_SYSTEM, MONET_LIGHT, MONET_DARK }
enum class ThemeStyle { MIUIX, LIQUID_GLASS }
enum class PerformanceTier(val wireValue: String) {
    /** Full iOS 26 liquid refraction, live blur, and motion. */
    FULL("full"),
    /** Classic frosted glass: live blur and highlight rims without refraction lenses. */
    FROSTED("frosted"),
    /** Low-power solid surfaces: disables live blur, refraction, and decorative motion. */
    LIGHT("light"),
    /** Extreme memory saving: flat solid surfaces, no shadows/transitions, aggressive trimming. */
    EXTREME("extreme"),
    ;

    val isLowPower: Boolean get() = this == LIGHT || this == EXTREME
    val isExtreme: Boolean get() = this == EXTREME

    companion object {
        fun fromWire(value: String?): PerformanceTier? =
            value?.let { raw ->
                entries.firstOrNull {
                    it.wireValue.equals(raw, ignoreCase = true) || it.name.equals(raw, ignoreCase = true)
                }
            }
    }
}
enum class InstallTransactionState { PREPARING, COMMITTING, COMPLETED, FAILED }
enum class TaskState { QUEUED, RUNNING, COMPLETED, CANCELLED }
enum class RunOutcome { SUCCEEDED, FAILED, CANCELLED }
enum class BackgroundOperation { HTTP_GET, NOTIFY }

data class ToolMetadata(
    val id: String,
    val name: String,
    val securityProfile: SecurityProfile,
    val installedAt: Long,
    val pinnedOrder: Int? = null,
    val categoryId: String? = null,
)

data class ToolVersion(
    val toolId: String,
    val versionCode: Int,
    val version: String,
    val bundleLocator: BundleLocator,
    val bundleBytes: Long,
    val integrityHash: String,
    val installedAt: Long,
)

data class InstalledTool(
    val metadata: ToolMetadata,
    val currentVersion: ToolVersion,
    val lastOpenedAt: Long?,
)

data class CatalogEntry(
    val toolId: String,
    val name: String,
    val securityProfile: SecurityProfile,
    val installedAt: Long,
    val lastOpenedAt: Long?,
    val pinnedOrder: Int?,
    val categoryId: String?,
    val versionCode: Int,
    val version: String,
    val bundleBytes: Long,
)

data class CatalogInstallAttempt(
    val transactionId: String,
    val metadata: ToolMetadata,
    val version: ToolVersion,
    val initialGrants: List<PermissionGrant>,
)

data class CommittedInstall(val toolId: String, val versionCode: Int)

enum class CommitInstallOutcome { Committed, AlreadyCommitted }
enum class DeleteToolCatalogOutcome { Deleted, AlreadyAbsent }

data class PermissionGrant(
    val toolId: String,
    val capability: String,
    val granted: Boolean,
    val updatedAt: Long,
)

data class ToolKvValue(val key: String, val valueJson: String, val updatedAt: Long) {
    val bytes: Int get() = valueJson.toByteArray(StandardCharsets.UTF_8).size
}

data class InstallTransaction(
    val id: String,
    val toolId: String,
    val versionCode: Int,
    val state: InstallTransactionState,
    val startedAt: Long,
    val updatedAt: Long,
    val failureCode: String? = null,
)

data class BackgroundTask(
    val taskId: String,
    val toolId: String,
    val versionCode: Int,
    val key: String,
    val operation: BackgroundOperation,
    val specJson: String,
    val periodic: Boolean,
    val intervalMinutes: Long?,
    val state: TaskState,
    val createdAt: Long,
    val updatedAt: Long,
    val nextRunAt: Long?,
    val runAttempt: Int,
    /** Host execution identity, never exposed in the tool spec or restored from backups. */
    val executionToken: String? = null,
)

data class TaskRunResult(
    val taskId: String,
    val outcome: RunOutcome,
    val completedAt: Long,
    val payloadJson: String?,
    val errorCode: String?,
    val attemptCount: Int,
)

/**
 * A [TaskRunResult] with only the start of its payload, for lists that show a short preview. A
 * stored payload can be many MB; a preview never reads more than [TASK_RESULT_PREVIEW_CHARS] of it.
 */
data class TaskRunResultPreview(
    val taskId: String,
    val outcome: RunOutcome,
    val completedAt: Long,
    /** At most [TASK_RESULT_PREVIEW_CHARS] leading characters of the payload; null without a payload. */
    val payloadPrefix: String?,
    val errorCode: String?,
    val attemptCount: Int,
)

/** Characters of a payload a [TaskRunResultPreview] carries. Only a read bound; stored results are never limited. */
const val TASK_RESULT_PREVIEW_CHARS = 4096

fun TaskRunResult.preview(): TaskRunResultPreview = TaskRunResultPreview(
    taskId, outcome, completedAt, payloadJson?.take(TASK_RESULT_PREVIEW_CHARS), errorCode, attemptCount,
)

data class HostSettings(
    val theme: ThemeMode = ThemeMode.SYSTEM,
    val backgroundEnabled: Boolean = true,
    val themeStyle: ThemeStyle = ThemeStyle.LIQUID_GLASS,
    val reduceTransparency: Boolean = false,
    val performanceTier: PerformanceTier = PerformanceTier.FULL,
    val catalogLayout: CatalogLayout = CatalogLayout(),
) {
    val performanceMode: Boolean get() = performanceTier.isLowPower
}

internal fun String.isValidTransactionId(): Boolean =
    isNotBlank()

internal fun String.isValidTaskId(): Boolean =
    isNotBlank()

internal fun String.isValidTaskKey(): Boolean =
    isNotBlank()

sealed interface DataResult<out T> {
    data class Success<T>(val value: T) : DataResult<T>

    sealed interface Failure : DataResult<Nothing> {
        data class InvalidInput(val field: String) : Failure
        data class DuplicateTransaction(val transactionId: String) : Failure
        data class DuplicateTaskKey(val toolId: String, val key: String) : Failure
        data class InvalidState(val subject: String) : Failure
        data class NotFound(val subject: String) : Failure
        data class QuotaExceeded(val quotaBytes: Long, val attemptedBytes: Long) : Failure
        data class StorageFailure(val operation: String) : Failure
    }
}
