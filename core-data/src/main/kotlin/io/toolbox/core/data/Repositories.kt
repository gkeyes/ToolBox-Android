package io.toolbox.core.data

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map

interface CatalogRepository {
    fun observeCatalogProjection(): Flow<List<CatalogEntry>>
    fun observeTools(): Flow<List<InstalledTool>>
    fun observeTool(toolId: String): Flow<InstalledTool?>
}

interface CatalogLifecycleRepository {
    suspend fun findCommittedInstall(transactionId: String): DataResult<CommittedInstall?>
    suspend fun commitInstall(attempt: CatalogInstallAttempt): DataResult<CommitInstallOutcome>
    suspend fun deleteToolCatalog(toolId: String): DataResult<DeleteToolCatalogOutcome>
}

interface CatalogOrganizationRepository {
    suspend fun recordOpened(toolId: String, timestamp: Long): DataResult<Unit>
}

interface PermissionGrantRepository {
    fun observeGrants(toolId: String): Flow<List<PermissionGrant>>
    suspend fun put(grant: PermissionGrant): DataResult<Unit>
    /** Version check and grant write share the same transaction as package updates. */
    suspend fun putForVersion(grant: PermissionGrant, expectedVersionCode: Int): DataResult<Unit>
}

/** Reads bounded groups of rows from one pinned database snapshot. */
interface ToolKvSnapshot {
    suspend fun getMany(keys: Set<String>): Map<String, ToolKvValue>
}

interface ToolKvRepository {
    /** The snapshot belongs to this tool and is valid only for the duration of action. */
    suspend fun <T> readSnapshot(toolId: String, action: suspend (ToolKvSnapshot) -> T): T
    fun observe(toolId: String, key: String): Flow<ToolKvValue?>
    suspend fun put(
        toolId: String,
        key: String,
        valueJson: String,
        updatedAt: Long,
    ): DataResult<Unit>
    /** Lists keys without loading their values. */
    suspend fun keys(toolId: String): List<String>
    /** Atomically removes and replaces rows without imposing a per-tool total storage limit. */
    suspend fun replace(
        toolId: String,
        removeKeys: Set<String>,
        values: Map<String, String>,
        updatedAt: Long,
    ): DataResult<Unit>
    suspend fun remove(toolId: String, key: String): DataResult<Unit>
    suspend fun bytesUsed(toolId: String): Long
}

interface InstallTransactionRepository {
    fun observeIncomplete(): Flow<List<InstallTransaction>>
    suspend fun get(transactionId: String): DataResult<InstallTransaction?>
    suspend fun begin(transaction: InstallTransaction): DataResult<Unit>
    suspend fun markCommitting(transactionId: String, updatedAt: Long): DataResult<Unit>
    suspend fun fail(transactionId: String, updatedAt: Long, failureCode: String): DataResult<Unit>
}

interface BackgroundTaskRepository {
    /** Small per-tool projections. Session writes must not cause a scan of scheduled work. */
    fun observeSessionHistory(): Flow<List<SessionHistory>> = kotlinx.coroutines.flow.flowOf(emptyList())
    fun observeScheduledHistory(): Flow<List<ScheduledHistory>> = kotlinx.coroutines.flow.flowOf(emptyList())

    fun observeTasks(toolId: String): Flow<List<BackgroundTask>>
    fun observeActiveTasks(toolId: String): Flow<List<BackgroundTask>>

    /**
     * One pass in caller order, preserving the active list's order within each tool.
     * Backends may read in batches. Never hold a transaction over [visit], which can
     * requeue a task. A failed read or visitor stops the pass, including cancellation.
     */
    suspend fun forEachActiveTask(toolIds: Collection<String>, visit: suspend (BackgroundTask) -> Unit) {
        for (toolId in toolIds) observeActiveTasks(toolId).first().forEach { visit(it) }
    }

    fun observeRecentHistory(toolId: String): Flow<BackgroundTaskHistoryPage>
    fun observeHistoryThrough(toolId: String, createdAt: Long, taskId: String): Flow<List<BackgroundTask>>
    suspend fun historyBefore(toolId: String, createdAt: Long, taskId: String): BackgroundTaskHistoryPage
    /** The whole result, payload included; for callers that need all of it (getResult, export). */
    fun observeResult(taskId: String): Flow<TaskRunResult?>
    /**
     * The result with only the start of its payload, for list rows. Storage-backed implementations
     * override this to read just that prefix; the default reads the whole result first.
     */
    fun observeResultPreview(taskId: String): Flow<TaskRunResultPreview?> =
        observeResult(taskId).map { it?.preview() }
    suspend fun getTask(taskId: String): DataResult<BackgroundTask?>
    suspend fun create(task: BackgroundTask): DataResult<Unit>
    suspend fun claimExecution(taskId: String, versionCode: Int, previousToken: String?, executionToken: String, updatedAt: Long, runAttempt: Int): DataResult<Unit>
    suspend fun deferRetry(
        taskId: String,
        updatedAt: Long,
        nextRunAt: Long,
        runAttempt: Int,
        executionToken: String? = null,
    ): DataResult<Unit>
    suspend fun requeueInterruptedRun(taskId: String, updatedAt: Long): DataResult<Unit>
    suspend fun finishRun(
        taskId: String,
        result: TaskRunResult,
        nextState: TaskState,
        nextRunAt: Long?,
        executionToken: String? = null,
    ): DataResult<Unit>
    suspend fun finishCancelled(taskId: String, result: TaskRunResult, executionToken: String? = null): DataResult<Unit>
    suspend fun cancel(taskId: String, updatedAt: Long): DataResult<Unit>
    suspend fun deleteForTool(toolId: String): DataResult<Unit>
}

data class BackgroundTaskHistoryPage(val tasks: List<BackgroundTask>, val hasMore: Boolean)

interface HostSettingsRepository {
    val settings: Flow<HostSettings>
    suspend fun update(transform: (HostSettings) -> HostSettings): DataResult<Unit>
}

data class CoreDataRepositories(
    val catalog: CatalogRepository,
    val lifecycle: CatalogLifecycleRepository,
    val organization: CatalogOrganizationRepository,
    val grants: PermissionGrantRepository,
    val keyValues: ToolKvRepository,
    val installs: InstallTransactionRepository,
    val backgroundTasks: BackgroundTaskRepository,
    val settings: HostSettingsRepository,
    /** Inner repository write lock. CoreDataFactory creates the single process instance. */
    val mutations: DataMutationLock,
    val records: ToolRecordRepository = EmptyToolRecordRepository,
)
