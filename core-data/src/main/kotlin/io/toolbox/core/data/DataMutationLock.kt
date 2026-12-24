package io.toolbox.core.data

import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

class DataRecoveryRequiredException : IllegalStateException("RESTORE_RECOVERY_REQUIRED")

/**
 * A reentrant admission boundary. Production has exactly one instance per level: the inner
 * repository write lock ([CoreDataRepositories.mutations], created by CoreDataFactory) and the
 * outer package lock (HostDependencies.packageMutations). They must stay separate instances,
 * because work drained under the outer lock still writes through the inner one; take outer first.
 * Do not launch detached child writers inside run().
 */
class DataMutationLock {
    private val mutex = Mutex()
    @Volatile private var blocked = false
    private class Owner(val locks: Set<DataMutationLock>) : AbstractCoroutineContextElement(Key) {
        companion object Key : CoroutineContext.Key<Owner>
    }
    suspend fun <T> run(action: suspend () -> T): T {
        val held = currentCoroutineContext()[Owner]?.locks.orEmpty()
        if (this in held) return action()
        return mutex.withLock {
            if (blocked) throw DataRecoveryRequiredException()
            withContext(Owner(held + this)) { action() }
        }
    }
    /** UI package mutations retain the installer's immediate BUSY contract, not a hidden queue. */
    suspend fun <T> tryRun(onBusy: () -> T, action: suspend () -> T): T {
        val held = currentCoroutineContext()[Owner]?.locks.orEmpty()
        if (this in held) return action()
        if (!mutex.tryLock()) return onBusy()
        try {
            if (blocked) throw DataRecoveryRequiredException()
            return withContext(Owner(held + this)) { action() }
        } finally { mutex.unlock() }
    }
    suspend fun <T> write(action: suspend () -> DataResult<T>): DataResult<T> = try { run(action) }
        catch (_: DataRecoveryRequiredException) { DataResult.Failure.StorageFailure("RESTORE_RECOVERY_REQUIRED") }
    fun blockUntilRestart() { blocked = true }
}

/** Decorates existing repositories, without a second database/settings implementation. */
fun CoreDataRepositories.withMutationLock(): CoreDataRepositories {
    val raw = this
    val lock = mutations
    return copy(
        lifecycle = object : CatalogLifecycleRepository by raw.lifecycle {
            override suspend fun commitInstall(attempt: CatalogInstallAttempt) = lock.write { raw.lifecycle.commitInstall(attempt) }
            override suspend fun deleteToolCatalog(toolId: String) = lock.write { raw.lifecycle.deleteToolCatalog(toolId) }
        },
        organization = object : CatalogOrganizationRepository by raw.organization {
            override suspend fun recordOpened(toolId: String, timestamp: Long) = lock.write { raw.organization.recordOpened(toolId, timestamp) }
        },
        grants = object : PermissionGrantRepository by raw.grants {
            override suspend fun put(grant: PermissionGrant) = lock.write { raw.grants.put(grant) }
            override suspend fun putForVersion(grant: PermissionGrant, expectedVersionCode: Int) = lock.write { raw.grants.putForVersion(grant, expectedVersionCode) }
        },
        keyValues = object : ToolKvRepository by raw.keyValues {
            override suspend fun put(toolId: String, key: String, valueJson: String, updatedAt: Long) = lock.write { raw.keyValues.put(toolId, key, valueJson, updatedAt) }
            override suspend fun replace(toolId: String, removeKeys: Set<String>, values: Map<String, String>, updatedAt: Long) = lock.write { raw.keyValues.replace(toolId, removeKeys, values, updatedAt) }
            override suspend fun remove(toolId: String, key: String) = lock.write { raw.keyValues.remove(toolId, key) }
        },
        records = object : ToolRecordRepository by raw.records {
            override suspend fun putAll(toolId: String, collection: String, items: List<ToolRecordWrite>, updatedAt: Long) =
                lock.write { raw.records.putAll(toolId, collection, items, updatedAt) }
            override suspend fun patch(toolId: String, collection: String, patches: List<ToolRecordPatch>, updatedAt: Long) =
                lock.write { raw.records.patch(toolId, collection, patches, updatedAt) }
            override suspend fun delete(toolId: String, spec: ToolRecordDelete) =
                lock.write { raw.records.delete(toolId, spec) }
            override suspend fun clearTool(toolId: String) =
                lock.write { raw.records.clearTool(toolId) }
        },
        installs = object : InstallTransactionRepository by raw.installs {
            override suspend fun begin(transaction: InstallTransaction) = lock.write { raw.installs.begin(transaction) }
            override suspend fun markCommitting(transactionId: String, updatedAt: Long) = lock.write { raw.installs.markCommitting(transactionId, updatedAt) }
            override suspend fun fail(transactionId: String, updatedAt: Long, failureCode: String) = lock.write { raw.installs.fail(transactionId, updatedAt, failureCode) }
        },
        backgroundTasks = object : BackgroundTaskRepository by raw.backgroundTasks {
            override suspend fun forEachActiveTask(toolIds: Collection<String>, visit: suspend (BackgroundTask) -> Unit) =
                raw.backgroundTasks.forEachActiveTask(toolIds, visit)
            // Spelled out so the raw prefix query is used, not the interface's full-result default.
            override fun observeResultPreview(taskId: String) = raw.backgroundTasks.observeResultPreview(taskId)
            override suspend fun create(task: BackgroundTask) = lock.write { raw.backgroundTasks.create(task) }
            override suspend fun claimExecution(taskId: String, versionCode: Int, previousToken: String?, executionToken: String, updatedAt: Long, runAttempt: Int) = lock.write { raw.backgroundTasks.claimExecution(taskId, versionCode, previousToken, executionToken, updatedAt, runAttempt) }
            override suspend fun deferRetry(taskId: String, updatedAt: Long, nextRunAt: Long, runAttempt: Int, executionToken: String?) = lock.write { raw.backgroundTasks.deferRetry(taskId, updatedAt, nextRunAt, runAttempt, executionToken) }
            override suspend fun requeueInterruptedRun(taskId: String, updatedAt: Long) = lock.write { raw.backgroundTasks.requeueInterruptedRun(taskId, updatedAt) }
            override suspend fun finishRun(taskId: String, result: TaskRunResult, nextState: TaskState, nextRunAt: Long?, executionToken: String?) = lock.write { raw.backgroundTasks.finishRun(taskId, result, nextState, nextRunAt, executionToken) }
            override suspend fun finishCancelled(taskId: String, result: TaskRunResult, executionToken: String?) = lock.write { raw.backgroundTasks.finishCancelled(taskId, result, executionToken) }
            override suspend fun cancel(taskId: String, updatedAt: Long) = lock.write { raw.backgroundTasks.cancel(taskId, updatedAt) }
            override suspend fun deleteForTool(toolId: String) = lock.write { raw.backgroundTasks.deleteForTool(toolId) }
        },
        settings = object : HostSettingsRepository by raw.settings {
            override suspend fun update(transform: (HostSettings) -> HostSettings) = lock.write { raw.settings.update(transform) }
        },
    )
}
