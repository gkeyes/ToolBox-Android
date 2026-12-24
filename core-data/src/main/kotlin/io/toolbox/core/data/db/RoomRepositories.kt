package io.toolbox.core.data.db

import androidx.room.withTransaction
import io.toolbox.core.data.BackgroundTask
import io.toolbox.core.data.BackgroundTaskRepository
import io.toolbox.core.data.SessionEvent
import io.toolbox.core.data.CatalogEntry
import io.toolbox.core.data.CatalogGrantEpoch
import io.toolbox.core.data.CatalogInstallAttempt
import io.toolbox.core.data.CatalogLifecycleRepository
import io.toolbox.core.data.CatalogOrganizationRepository
import io.toolbox.core.data.CatalogRepository
import io.toolbox.core.data.CommitInstallOutcome
import io.toolbox.core.data.CommittedInstall
import io.toolbox.core.data.DataResult
import io.toolbox.core.data.DeleteToolCatalogOutcome
import io.toolbox.core.data.InstallTransaction
import io.toolbox.core.data.InstallTransactionRepository
import io.toolbox.core.data.InstallTransactionState
import io.toolbox.core.data.InstalledTool
import io.toolbox.core.data.PermissionGrant
import io.toolbox.core.data.PermissionGrantRepository
import io.toolbox.core.data.TASK_RESULT_PREVIEW_CHARS
import io.toolbox.core.data.TaskRunResult
import io.toolbox.core.data.TaskRunResultPreview
import io.toolbox.core.data.TaskState
import io.toolbox.core.data.ToolKvSnapshot
import io.toolbox.core.data.ToolKvRepository
import io.toolbox.core.data.ToolKvValue
import io.toolbox.core.data.isValidTaskId
import io.toolbox.core.data.isValidTaskKey
import io.toolbox.core.data.isValidTransactionId
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import java.nio.charset.StandardCharsets

internal class RoomCatalogRepository(
    private val database: ToolBoxDatabase,
) : CatalogRepository {
    override fun observeCatalogProjection(): Flow<List<CatalogEntry>> =
        database.tools().observeAll().map { rows -> rows.map(InstalledToolProjection::toCatalogEntry) }

    override fun observeTools(): Flow<List<InstalledTool>> =
        database.tools().observeAll().map { rows -> rows.map(InstalledToolProjection::toDomain) }

    override fun observeTool(toolId: String): Flow<InstalledTool?> =
        database.tools().observe(toolId).map { it?.toDomain() }
}

internal class RoomCatalogLifecycleRepository(
    private val database: ToolBoxDatabase,
) : CatalogLifecycleRepository {
    override suspend fun findCommittedInstall(transactionId: String): DataResult<CommittedInstall?> {
        if (!transactionId.isValidTransactionId()) return DataResult.Failure.InvalidInput("transactionId")
        return storageQuery("findCommittedInstall") {
            database.installs().get(transactionId)?.takeIf {
                it.state == InstallTransactionState.COMPLETED.name
            }?.let { CommittedInstall(it.toolId, it.versionCode) }
        }
    }

    override suspend fun commitInstall(attempt: CatalogInstallAttempt): DataResult<CommitInstallOutcome> {
        validateAttempt(attempt)?.let { return it }
        return try {
            database.withTransaction {
                val transaction = database.installs().get(attempt.transactionId)
                    ?: return@withTransaction DataResult.Failure.NotFound("installTransaction")
                if (transaction.toolId != attempt.metadata.id || transaction.versionCode != attempt.version.versionCode) {
                    return@withTransaction DataResult.Failure.DuplicateTransaction(attempt.transactionId)
                }
                if (transaction.state == InstallTransactionState.COMPLETED.name) {
                    val current = database.versions().get(attempt.metadata.id)
                    return@withTransaction if (current == attempt.version.toEntity()) {
                        DataResult.Success(CommitInstallOutcome.AlreadyCommitted)
                    } else {
                        DataResult.Failure.DuplicateTransaction(attempt.transactionId)
                    }
                }
                if (transaction.state !in setOf(
                        InstallTransactionState.PREPARING.name,
                        InstallTransactionState.COMMITTING.name,
                    )
                ) return@withTransaction DataResult.Failure.InvalidState("installTransaction")

                val existingTool = database.tools().get(attempt.metadata.id)
                val existingVersion = database.versions().get(attempt.metadata.id)
                if ((existingTool == null) != (existingVersion == null)) {
                    return@withTransaction DataResult.Failure.InvalidState("catalog")
                }
                if (transaction.state == InstallTransactionState.PREPARING.name) {
                    database.installs().transition(
                        attempt.transactionId,
                        listOf(InstallTransactionState.PREPARING.name),
                        InstallTransactionState.COMMITTING.name,
                        transaction.updatedAt,
                        null,
                    )
                }
                if (existingTool == null) {
                    database.tools().insert(attempt.metadata.toEntity())
                } else {
                    database.tools().update(
                        attempt.metadata.copy(
                            installedAt = existingTool.installedAt,
                            pinnedOrder = existingTool.pinnedOrder,
                            categoryId = existingTool.categoryId,
                        ).toEntity(lastOpenedAt = existingTool.lastOpenedAt),
                    )
                }
                database.versions().put(attempt.version.toEntity())
                if (existingVersion != null) {
                    // Tasks scheduled by the old version must not run under the new one, but
                    // their history (and results) stays visible after the update.
                    database.backgroundTasks().cancelActiveForTool(attempt.metadata.id, attempt.version.installedAt)
                }
                val nextGrants = if (existingVersion == null) {
                    attempt.initialGrants.map(PermissionGrant::toEntity)
                } else {
                    val previousGrants = database.grants().getForTool(attempt.metadata.id).associateBy { it.capability }
                    attempt.initialGrants.map { declared ->
                        // A capability new in this version keeps the install default (basic capabilities are on).
                        previousGrants[declared.capability] ?: declared.toEntity()
                    }
                }
                database.grants().deleteAll(attempt.metadata.id)
                database.grants().insertAll(nextGrants)
                val completed = database.installs().transition(
                    attempt.transactionId,
                    listOf(InstallTransactionState.COMMITTING.name),
                    InstallTransactionState.COMPLETED.name,
                    maxOf(transaction.updatedAt, attempt.version.installedAt),
                    null,
                )
                if (completed != 1) return@withTransaction DataResult.Failure.InvalidState("installTransaction")
                DataResult.Success(CommitInstallOutcome.Committed)
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            DataResult.Failure.StorageFailure("commitInstall")
        } finally {
            CatalogGrantEpoch.advance()
        }
    }

    override suspend fun deleteToolCatalog(toolId: String): DataResult<DeleteToolCatalogOutcome> = try {
        database.withTransaction {
            database.backgroundTasks().deleteForTool(toolId)
            database.installs().deleteForTool(toolId)
            val deleted = database.tools().delete(toolId)
            DataResult.Success(
                if (deleted == 1) DeleteToolCatalogOutcome.Deleted else DeleteToolCatalogOutcome.AlreadyAbsent,
            )
        }
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        DataResult.Failure.StorageFailure("deleteToolCatalog")
    } finally {
        CatalogGrantEpoch.advance()
    }
}

internal class RoomCatalogOrganizationRepository(
    private val database: ToolBoxDatabase,
) : CatalogOrganizationRepository {
    override suspend fun recordOpened(toolId: String, timestamp: Long): DataResult<Unit> {
        if (toolId.isBlank()) return DataResult.Failure.InvalidInput("toolId")
        if (timestamp < 0) return DataResult.Failure.InvalidInput("timestamp")
        return update("recordOpened") { database.tools().recordOpened(toolId, timestamp) }
    }

    private suspend fun update(operation: String, block: suspend () -> Int): DataResult<Unit> = try {
        if (block() == 1) DataResult.Success(Unit) else DataResult.Failure.NotFound("tool")
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        DataResult.Failure.StorageFailure(operation)
    }
}

internal class RoomPermissionGrantRepository(
    private val database: ToolBoxDatabase,
) : PermissionGrantRepository {
    override fun observeGrants(toolId: String): Flow<List<PermissionGrant>> =
        database.grants().observeForTool(toolId).map { rows -> rows.map(PermissionGrantEntity::toDomain) }

    override suspend fun put(grant: PermissionGrant): DataResult<Unit> = putChecked(grant, null)

    override suspend fun putForVersion(grant: PermissionGrant, expectedVersionCode: Int): DataResult<Unit> =
        putChecked(grant, expectedVersionCode)

    private suspend fun putChecked(grant: PermissionGrant, expectedVersionCode: Int?): DataResult<Unit> = try {
        database.withTransaction {
            if (grant.capability.isBlank()) return@withTransaction DataResult.Failure.InvalidInput("capability")
            if (database.tools().get(grant.toolId) == null) {
                return@withTransaction DataResult.Failure.NotFound("tool")
            }
            if (expectedVersionCode != null && database.versions().get(grant.toolId)?.versionCode != expectedVersionCode) {
                return@withTransaction DataResult.Failure.InvalidInput("versionCode")
            }
            database.grants().put(grant.toEntity())
            DataResult.Success(Unit)
        }
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        DataResult.Failure.StorageFailure("putGrant")
    } finally {
        CatalogGrantEpoch.advance()
    }
}

internal class RoomToolKvRepository(
    private val database: ToolBoxDatabase,
) : ToolKvRepository {
    override suspend fun <T> readSnapshot(toolId: String, action: suspend (ToolKvSnapshot) -> T): T =
        database.withTransaction {
            action(object : ToolKvSnapshot {
                override suspend fun getMany(keys: Set<String>): Map<String, ToolKvValue> = buildMap {
                    // Leave headroom for toolId below SQLite's conservative 999 bind limit.
                    for (batch in keys.chunked(256)) {
                        for (row in database.keyValues().getMany(toolId, batch)) put(row.key, row.toDomain())
                    }
                }
            })
        }

    override fun observe(toolId: String, key: String): Flow<ToolKvValue?> =
        database.keyValues().observe(toolId, key).map { it?.toDomain() }

    override suspend fun put(
        toolId: String,
        key: String,
        valueJson: String,
        updatedAt: Long,
    ): DataResult<Unit> = replace(toolId, emptySet(), mapOf(key to valueJson), updatedAt)

    override suspend fun keys(toolId: String): List<String> = database.keyValues().keys(toolId)

    override suspend fun replace(
        toolId: String,
        removeKeys: Set<String>,
        values: Map<String, String>,
        updatedAt: Long,
    ): DataResult<Unit> {
        if (removeKeys.any(String::isBlank) || values.keys.any(String::isBlank)) {
            return DataResult.Failure.InvalidInput("key")
        }
        return try {
            val rows = values.map { (key, value) ->
                ToolKvEntity(toolId, key, value, updatedAt, value.toByteArray(StandardCharsets.UTF_8).size)
            }
            val result = database.withTransaction {
                if (database.tools().get(toolId) == null) return@withTransaction DataResult.Failure.NotFound("tool")
                for (batch in removeKeys.chunked(256)) database.keyValues().deleteMany(toolId, batch)
                database.keyValues().putAll(rows)
                DataResult.Success(Unit)
            }
            if (result is DataResult.Success && removeKeys.size >= 64) {
                database.trimSqliteMemory(checkpointWal = removeKeys.size >= 256)
            }
            result
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            DataResult.Failure.StorageFailure("putToolKv")
        }
    }

    override suspend fun remove(toolId: String, key: String): DataResult<Unit> = try {
        database.withTransaction {
            if (database.tools().get(toolId) == null) return@withTransaction DataResult.Failure.NotFound("tool")
            database.keyValues().delete(toolId, key)
            DataResult.Success(Unit)
        }
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        DataResult.Failure.StorageFailure("removeToolKv")
    }

    override suspend fun bytesUsed(toolId: String): Long = database.keyValues().bytesUsed(toolId)
}

internal class RoomInstallTransactionRepository(
    private val database: ToolBoxDatabase,
) : InstallTransactionRepository {
    override fun observeIncomplete(): Flow<List<InstallTransaction>> =
        database.installs().observeIncomplete().map { rows -> rows.map(InstallTransactionEntity::toDomain) }

    override suspend fun get(transactionId: String): DataResult<InstallTransaction?> {
        if (!transactionId.isValidTransactionId()) return DataResult.Failure.InvalidInput("transactionId")
        return storageQuery("getInstallTransaction") { database.installs().get(transactionId)?.toDomain() }
    }

    override suspend fun begin(transaction: InstallTransaction): DataResult<Unit> {
        validateTransaction(transaction)?.let { return it }
        return try {
            database.installs().insert(transaction.toEntity())
            DataResult.Success(Unit)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            DataResult.Failure.DuplicateTransaction(transaction.id)
        }
    }

    override suspend fun markCommitting(transactionId: String, updatedAt: Long): DataResult<Unit> = transition(
        transactionId,
        listOf(InstallTransactionState.PREPARING),
        InstallTransactionState.COMMITTING,
        updatedAt,
        null,
    )

    override suspend fun fail(transactionId: String, updatedAt: Long, failureCode: String): DataResult<Unit> {
        if (failureCode.isBlank()) return DataResult.Failure.InvalidInput("failureCode")
        return transition(
            transactionId,
            listOf(InstallTransactionState.PREPARING, InstallTransactionState.COMMITTING),
            InstallTransactionState.FAILED,
            updatedAt,
            failureCode,
        )
    }

    private suspend fun transition(
        transactionId: String,
        expected: List<InstallTransactionState>,
        next: InstallTransactionState,
        updatedAt: Long,
        failureCode: String?,
    ): DataResult<Unit> {
        if (!transactionId.isValidTransactionId()) return DataResult.Failure.InvalidInput("transactionId")
        if (updatedAt < 0) return DataResult.Failure.InvalidInput("updatedAt")
        return try {
            if (
                database.installs().transition(
                    transactionId,
                    expected.map(InstallTransactionState::name),
                    next.name,
                    updatedAt,
                    failureCode,
                ) == 1
            ) DataResult.Success(Unit) else if (database.installs().get(transactionId) == null) {
                DataResult.Failure.NotFound("installTransaction")
            } else {
                DataResult.Failure.InvalidState("installTransaction")
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            DataResult.Failure.StorageFailure("transitionInstallTransaction")
        }
    }
}

// Characters per payload slice: at most 1 MB of UTF-8, inside one ~2 MB CursorWindow.
private const val PAYLOAD_SLICE_CHARS = 256 * 1024

// Follow the KV batch size, below SQLite's bind limit. Read the next batch only
// after the caller finishes this one. SQL orders the rows within each tool.
internal suspend fun visitActiveTaskBatches(
    toolIds: Collection<String>,
    read: suspend (List<String>) -> List<BackgroundTaskEntity>,
    visit: suspend (BackgroundTask) -> Unit,
) {
    for (ids in toolIds.asSequence().chunked(256)) {
        val byTool = read(ids).groupBy(BackgroundTaskEntity::toolId)
        for (id in ids) {
            val rows = byTool[id] ?: continue
            // As with observeActiveTasks, decode the entire tool before acting on it.
            rows.map(BackgroundTaskEntity::toDomain).forEach { visit(it) }
        }
    }
}

internal class RoomBackgroundTaskRepository(
    private val database: ToolBoxDatabase,
) : BackgroundTaskRepository {
    override fun observeSessionHistory() = database.backgroundTasks().observeSessionHistory(
        SessionEvent.SUCCESS.storageKey, SessionEvent.FAILURE.storageKey,
        SessionEvent.MANUAL_STOP.storageKey, SessionEvent.ENDED.storageKey,
    )

    override fun observeScheduledHistory() = database.backgroundTasks().observeScheduledHistory()

    override fun observeTasks(toolId: String): Flow<List<BackgroundTask>> =
        database.backgroundTasks().observeForTool(toolId).map { rows -> rows.map(BackgroundTaskEntity::toDomain) }

    override fun observeActiveTasks(toolId: String): Flow<List<BackgroundTask>> =
        database.backgroundTasks().observeActiveForTool(toolId).map { rows -> rows.map(BackgroundTaskEntity::toDomain) }

    override suspend fun forEachActiveTask(toolIds: Collection<String>, visit: suspend (BackgroundTask) -> Unit) =
        visitActiveTaskBatches(toolIds, database.backgroundTasks()::activeForTools, visit)

    override fun observeRecentHistory(toolId: String): Flow<io.toolbox.core.data.BackgroundTaskHistoryPage> =
        database.backgroundTasks().observeRecentHistory(toolId).map(::historyPage)

    override fun observeHistoryThrough(toolId: String, createdAt: Long, taskId: String): Flow<List<BackgroundTask>> =
        database.backgroundTasks().observeHistoryThrough(toolId, createdAt, taskId)
            .map { rows -> rows.map(BackgroundTaskEntity::toDomain) }

    override suspend fun historyBefore(toolId: String, createdAt: Long, taskId: String): io.toolbox.core.data.BackgroundTaskHistoryPage =
        historyPage(database.backgroundTasks().historyBefore(toolId, createdAt, taskId))

    private fun historyPage(rows: List<BackgroundTaskEntity>) = io.toolbox.core.data.BackgroundTaskHistoryPage(
        tasks = rows.take(50).map(BackgroundTaskEntity::toDomain),
        hasMore = rows.size > 50,
    )

    override fun observeResult(taskId: String): Flow<TaskRunResult?> =
        database.taskResults().observeHeader(taskId).map { header -> header?.let { readResult(taskId) } }

    // Reads only the payload's first characters in SQL, so a list row never loads a many-MB result.
    override fun observeResultPreview(taskId: String): Flow<TaskRunResultPreview?> =
        database.taskResults().observePreview(taskId, TASK_RESULT_PREVIEW_CHARS).map { row ->
            row?.let {
                TaskRunResultPreview(
                    it.taskId, io.toolbox.core.data.RunOutcome.valueOf(it.outcome), it.completedAt,
                    it.payloadPrefix, it.errorCode, it.attemptCount,
                )
            }
        }

    // One transaction, so a result replaced between slices can't mix two payloads.
    private suspend fun readResult(taskId: String): TaskRunResult? = database.withTransaction {
        val results = database.taskResults()
        val header = results.header(taskId) ?: return@withTransaction null
        val payload = header.payloadLength?.let { length ->
            buildString(length) {
                var start = 1
                while (start <= length) {
                    append(results.payloadSlice(taskId, start, PAYLOAD_SLICE_CHARS).orEmpty())
                    start += PAYLOAD_SLICE_CHARS
                }
            }
        }
        TaskRunResult(
            header.taskId, io.toolbox.core.data.RunOutcome.valueOf(header.outcome), header.completedAt,
            payload, header.errorCode, header.attemptCount,
        )
    }

    override suspend fun getTask(taskId: String): DataResult<BackgroundTask?> {
        if (!taskId.isValidTaskId()) return DataResult.Failure.InvalidInput("taskId")
        return storageQuery("getBackgroundTask") { database.backgroundTasks().get(taskId)?.toDomain() }
    }

    override suspend fun create(task: BackgroundTask): DataResult<Unit> {
        validateTask(task)?.let { return it }
        return try {
            database.withTransaction {
                val version = database.versions().get(task.toolId)
                    ?: return@withTransaction DataResult.Failure.NotFound("tool")
                if (version.versionCode != task.versionCode) {
                    return@withTransaction DataResult.Failure.InvalidInput("versionCode")
                }
                if (database.backgroundTasks().getActiveByKey(task.toolId, task.key) != null) {
                    return@withTransaction DataResult.Failure.DuplicateTaskKey(task.toolId, task.key)
                }
                database.backgroundTasks().insert(task.toEntity())
                DataResult.Success(Unit)
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            DataResult.Failure.StorageFailure("createBackgroundTask")
        }
    }

    override suspend fun claimExecution(
        taskId: String, versionCode: Int, previousToken: String?, executionToken: String,
        updatedAt: Long, runAttempt: Int,
    ): DataResult<Unit> {
        if (executionToken.isBlank() || runAttempt < 1 || updatedAt < 0) return DataResult.Failure.InvalidInput("execution")
        return try {
            database.withTransaction {
                val task = database.backgroundTasks().get(taskId)
                    ?: return@withTransaction DataResult.Failure.NotFound("backgroundTask")
                val installed = database.versions().get(task.toolId)
                if (installed?.versionCode != versionCode || task.versionCode != versionCode ||
                    task.state !in listOf(TaskState.QUEUED.name, TaskState.RUNNING.name) ||
                    TaskExecutionMetadata.token(task.specJson) != previousToken
                ) return@withTransaction DataResult.Failure.InvalidState("backgroundTask")
                database.backgroundTasks().transition(taskId, listOf(task.state), TaskState.RUNNING.name, updatedAt, null, runAttempt)
                database.backgroundTasks().updateExecutionSpec(taskId, TaskExecutionMetadata.spec(task.specJson, executionToken))
                DataResult.Success(Unit)
            }
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Exception) { DataResult.Failure.StorageFailure("claimBackgroundExecution") }
    }

    override suspend fun deferRetry(
        taskId: String, updatedAt: Long, nextRunAt: Long, runAttempt: Int, executionToken: String?,
    ): DataResult<Unit> {
        if (nextRunAt < updatedAt || runAttempt < 1) return DataResult.Failure.InvalidInput("retry")
        return try {
            database.withTransaction {
                val task = database.backgroundTasks().get(taskId)
                    ?: return@withTransaction DataResult.Failure.NotFound("backgroundTask")
                if (task.state != TaskState.RUNNING.name || TaskExecutionMetadata.token(task.specJson) != executionToken ||
                    database.versions().get(task.toolId)?.versionCode != task.versionCode
                ) return@withTransaction DataResult.Failure.InvalidState("backgroundTask")
                database.backgroundTasks().transition(taskId, listOf(task.state), TaskState.QUEUED.name, updatedAt, nextRunAt, runAttempt)
                database.backgroundTasks().updateExecutionSpec(taskId, TaskExecutionMetadata.spec(task.specJson))
                DataResult.Success(Unit)
            }
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Exception) { DataResult.Failure.StorageFailure("deferBackgroundExecution") }
    }

    override suspend fun requeueInterruptedRun(taskId: String, updatedAt: Long): DataResult<Unit> {
        if (!taskId.isValidTaskId() || updatedAt < 0) return DataResult.Failure.InvalidInput("task")
        return try {
            database.withTransaction {
                val task = database.backgroundTasks().get(taskId)
                    ?: return@withTransaction DataResult.Failure.NotFound("backgroundTask")
                if (database.backgroundTasks().requeueInterruptedRun(taskId, updatedAt) != 1) {
                    return@withTransaction DataResult.Failure.InvalidState("backgroundTask")
                }
                database.backgroundTasks().updateExecutionSpec(taskId, TaskExecutionMetadata.spec(task.specJson))
                DataResult.Success(Unit)
            }
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Exception) { DataResult.Failure.StorageFailure("requeueInterruptedBackgroundTask") }
    }

    override suspend fun finishRun(
        taskId: String,
        result: TaskRunResult,
        nextState: TaskState,
        nextRunAt: Long?,
        executionToken: String?,
    ): DataResult<Unit> {
        if (result.taskId != taskId) return DataResult.Failure.InvalidInput("result.taskId")
        if (result.outcome == io.toolbox.core.data.RunOutcome.CANCELLED) {
            return DataResult.Failure.InvalidInput("result.outcome")
        }
        validateResult(result)?.let { return it }
        if (result.attemptCount < 1) return DataResult.Failure.InvalidInput("attemptCount")
        return try {
            database.withTransaction {
                val task = database.backgroundTasks().get(taskId)
                    ?: return@withTransaction DataResult.Failure.NotFound("backgroundTask")
                val validNextState = if (task.periodic) nextState == TaskState.QUEUED else nextState == TaskState.COMPLETED
                if (!validNextState || task.state != TaskState.RUNNING.name ||
                    TaskExecutionMetadata.token(task.specJson) != executionToken ||
                    database.versions().get(task.toolId)?.versionCode != task.versionCode
                ) {
                    return@withTransaction DataResult.Failure.InvalidState("backgroundTask")
                }
                database.backgroundTasks().updateExecutionSpec(taskId, TaskExecutionMetadata.spec(task.specJson))
                database.taskResults().put(result.toEntity())
                val nextRunAttempt = if (task.periodic) 0 else result.attemptCount
                val changed = database.backgroundTasks().transition(
                    taskId,
                    listOf(TaskState.RUNNING.name),
                    nextState.name,
                    result.completedAt,
                    nextRunAt,
                    nextRunAttempt,
                )
                if (changed == 1) DataResult.Success(Unit) else DataResult.Failure.InvalidState("backgroundTask")
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            DataResult.Failure.StorageFailure("finishBackgroundTaskRun")
        }
    }

    override suspend fun finishCancelled(taskId: String, result: TaskRunResult, executionToken: String?): DataResult<Unit> {
        if (result.taskId != taskId) return DataResult.Failure.InvalidInput("result.taskId")
        if (result.outcome != io.toolbox.core.data.RunOutcome.CANCELLED) {
            return DataResult.Failure.InvalidInput("result.outcome")
        }
        validateResult(result)?.let { return it }
        return try {
            database.withTransaction {
                val task = database.backgroundTasks().get(taskId)
                    ?: return@withTransaction DataResult.Failure.NotFound("backgroundTask")
                if (task.state == TaskState.COMPLETED.name || task.state == TaskState.CANCELLED.name ||
                    (executionToken != null && (TaskExecutionMetadata.token(task.specJson) != executionToken ||
                        task.state != TaskState.RUNNING.name || database.versions().get(task.toolId)?.versionCode != task.versionCode))
                ) {
                    return@withTransaction DataResult.Failure.InvalidState("backgroundTask")
                }
                database.backgroundTasks().updateExecutionSpec(taskId, TaskExecutionMetadata.spec(task.specJson))
                database.taskResults().put(result.toEntity())
                val changed = database.backgroundTasks().transition(
                    taskId,
                    listOf(TaskState.QUEUED.name, TaskState.RUNNING.name),
                    TaskState.CANCELLED.name,
                    result.completedAt,
                    null,
                    result.attemptCount,
                )
                if (changed == 1) DataResult.Success(Unit) else DataResult.Failure.InvalidState("backgroundTask")
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            DataResult.Failure.StorageFailure("finishCancelledBackgroundTask")
        }
    }

    override suspend fun cancel(taskId: String, updatedAt: Long): DataResult<Unit> {
        val task = when (val result = getTask(taskId)) {
            is DataResult.Success -> result.value ?: return DataResult.Failure.NotFound("backgroundTask")
            is DataResult.Failure -> return result
        }
        if (task.state == TaskState.CANCELLED) return DataResult.Success(Unit)
        if (task.state == TaskState.COMPLETED) return DataResult.Failure.InvalidState("backgroundTask")
        return transitionTask(
            taskId,
            listOf(TaskState.QUEUED, TaskState.RUNNING),
            TaskState.CANCELLED,
            updatedAt,
            null,
            task.runAttempt,
        )
    }

    override suspend fun deleteForTool(toolId: String): DataResult<Unit> = try {
        database.backgroundTasks().deleteForTool(toolId)
        DataResult.Success(Unit)
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        DataResult.Failure.StorageFailure("deleteBackgroundTasks")
    }

    private suspend fun transitionTask(
        taskId: String,
        expected: List<TaskState>,
        next: TaskState,
        updatedAt: Long,
        nextRunAt: Long?,
        runAttempt: Int,
    ): DataResult<Unit> {
        if (!taskId.isValidTaskId()) return DataResult.Failure.InvalidInput("taskId")
        if (updatedAt < 0) return DataResult.Failure.InvalidInput("updatedAt")
        return try {
            if (
                database.backgroundTasks().transition(
                    taskId,
                    expected.map(TaskState::name),
                    next.name,
                    updatedAt,
                    nextRunAt,
                    runAttempt,
                ) == 1
            ) DataResult.Success(Unit) else if (database.backgroundTasks().get(taskId) == null) {
                DataResult.Failure.NotFound("backgroundTask")
            } else {
                DataResult.Failure.InvalidState("backgroundTask")
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            DataResult.Failure.StorageFailure("transitionBackgroundTask")
        }
    }
}

private fun validateAttempt(attempt: CatalogInstallAttempt): DataResult.Failure? {
    if (!attempt.transactionId.isValidTransactionId()) return DataResult.Failure.InvalidInput("transactionId")
    if (attempt.metadata.id.isBlank() || attempt.metadata.id != attempt.version.toolId) {
        return DataResult.Failure.InvalidInput("toolId")
    }
    if (attempt.version.versionCode < 1) return DataResult.Failure.InvalidInput("versionCode")
    if (attempt.version.version.isBlank()) return DataResult.Failure.InvalidInput("version")
    if (attempt.version.bundleBytes < 0) return DataResult.Failure.InvalidInput("bundleBytes")
    if (attempt.version.integrityHash.isBlank()) return DataResult.Failure.InvalidInput("integrityHash")
    if (attempt.initialGrants.any { it.toolId != attempt.metadata.id || it.capability.isBlank() }) {
        return DataResult.Failure.InvalidInput("grant")
    }
    if (attempt.initialGrants.map(PermissionGrant::capability).toSet().size != attempt.initialGrants.size) {
        return DataResult.Failure.InvalidInput("grant.capability")
    }
    return null
}

private fun validateTransaction(transaction: InstallTransaction): DataResult.Failure? = when {
    !transaction.id.isValidTransactionId() -> DataResult.Failure.InvalidInput("transactionId")
    transaction.toolId.isBlank() -> DataResult.Failure.InvalidInput("toolId")
    transaction.versionCode < 1 -> DataResult.Failure.InvalidInput("versionCode")
    transaction.state != InstallTransactionState.PREPARING -> DataResult.Failure.InvalidInput("state")
    transaction.startedAt < 0 || transaction.updatedAt < transaction.startedAt ->
        DataResult.Failure.InvalidInput("updatedAt")
    transaction.failureCode != null -> DataResult.Failure.InvalidInput("failureCode")
    else -> null
}

private fun validateTask(task: BackgroundTask): DataResult.Failure? = when {
    !task.taskId.isValidTaskId() -> DataResult.Failure.InvalidInput("taskId")
    task.toolId.isBlank() -> DataResult.Failure.InvalidInput("toolId")
    task.versionCode < 1 -> DataResult.Failure.InvalidInput("versionCode")
    !task.key.isValidTaskKey() -> DataResult.Failure.InvalidInput("key")
    task.state != TaskState.QUEUED -> DataResult.Failure.InvalidInput("state")
    task.createdAt < 0 || task.updatedAt < task.createdAt -> DataResult.Failure.InvalidInput("updatedAt")
    task.runAttempt != 0 -> DataResult.Failure.InvalidInput("runAttempt")
    task.periodic && (task.intervalMinutes == null || task.intervalMinutes < 15) ->
        DataResult.Failure.InvalidInput("intervalMinutes")
    !task.periodic && task.intervalMinutes != null -> DataResult.Failure.InvalidInput("intervalMinutes")
    else -> null
}

private fun validateResult(result: TaskRunResult): DataResult.Failure? {
    return when {
        !result.taskId.isValidTaskId() -> DataResult.Failure.InvalidInput("taskId")
        result.completedAt < 0 -> DataResult.Failure.InvalidInput("completedAt")
        result.attemptCount < 0 -> DataResult.Failure.InvalidInput("attemptCount")
        else -> null
    }
}

private suspend fun <T> storageQuery(operation: String, block: suspend () -> T): DataResult<T> = try {
    DataResult.Success(block())
} catch (cancelled: CancellationException) {
    throw cancelled
} catch (_: Exception) {
    DataResult.Failure.StorageFailure(operation)
}
