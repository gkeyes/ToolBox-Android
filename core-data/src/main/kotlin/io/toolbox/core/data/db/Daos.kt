package io.toolbox.core.data.db

import androidx.room.Dao
import io.toolbox.core.data.SessionHistory
import io.toolbox.core.data.ScheduledHistory
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Update
import kotlinx.coroutines.flow.Flow

private const val INSTALLED_TOOL_SELECT = """
    SELECT tools.id AS id,
           tools.name AS name,
           tools.securityProfile AS securityProfile,
           tools.installedAt AS installedAt,
           tools.lastOpenedAt AS lastOpenedAt,
           tools.pinnedOrder AS pinnedOrder,
           tools.categoryId AS categoryId,
           tool_versions.versionCode AS versionCode,
           tool_versions.version AS version,
           tool_versions.bundleLocator AS bundleLocator,
           tool_versions.bundleBytes AS bundleBytes,
           tool_versions.integrityHash AS integrityHash,
           tool_versions.installedAt AS versionInstalledAt
    FROM tools
    INNER JOIN tool_versions ON tool_versions.toolId = tools.id
"""

@Dao
internal interface ToolDao {
    @Query("$INSTALLED_TOOL_SELECT ORDER BY tools.pinnedOrder IS NULL, tools.pinnedOrder, tools.installedAt DESC, tools.id")
    fun observeAll(): Flow<List<InstalledToolProjection>>

    @Query("$INSTALLED_TOOL_SELECT WHERE tools.id = :toolId")
    fun observe(toolId: String): Flow<InstalledToolProjection?>

    @Query("SELECT * FROM tools WHERE id = :toolId")
    suspend fun get(toolId: String): ToolEntity?

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insert(entity: ToolEntity)

    @Update
    suspend fun update(entity: ToolEntity)

    @Query("UPDATE tools SET lastOpenedAt = :timestamp WHERE id = :toolId")
    suspend fun recordOpened(toolId: String, timestamp: Long): Int

    @Query("DELETE FROM tools WHERE id = :toolId")
    suspend fun delete(toolId: String): Int
}

@Dao
internal interface ToolVersionDao {
    @Query("SELECT * FROM tool_versions WHERE toolId = :toolId")
    suspend fun get(toolId: String): ToolVersionEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun put(entity: ToolVersionEntity)
}

@Dao
internal interface PermissionGrantDao {
    @Query("SELECT * FROM permission_grants WHERE toolId = :toolId ORDER BY capability")
    fun observeForTool(toolId: String): Flow<List<PermissionGrantEntity>>

    @Query("SELECT * FROM permission_grants WHERE toolId = :toolId ORDER BY capability")
    suspend fun getForTool(toolId: String): List<PermissionGrantEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun put(entity: PermissionGrantEntity)

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertAll(entities: List<PermissionGrantEntity>)

    @Query("DELETE FROM permission_grants WHERE toolId = :toolId")
    suspend fun deleteAll(toolId: String): Int
}

@Dao
internal interface ToolKvDao {
    @Query("SELECT * FROM tool_kv WHERE toolId = :toolId AND `key` = :key")
    fun observe(toolId: String, key: String): Flow<ToolKvEntity?>

    @Query("SELECT * FROM tool_kv WHERE toolId = :toolId AND `key` = :key")
    suspend fun get(toolId: String, key: String): ToolKvEntity?

    @Query("SELECT * FROM tool_kv WHERE toolId = :toolId AND `key` IN (:keys)")
    suspend fun getMany(toolId: String, keys: List<String>): List<ToolKvEntity>

    @Query("SELECT `key` FROM tool_kv WHERE toolId = :toolId ORDER BY `key`")
    suspend fun keys(toolId: String): List<String>

    @Query("SELECT COALESCE(SUM(bytes), 0) FROM tool_kv WHERE toolId = :toolId")
    suspend fun bytesUsed(toolId: String): Long

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun put(entity: ToolKvEntity)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun putAll(entities: List<ToolKvEntity>)

    @Query("DELETE FROM tool_kv WHERE toolId = :toolId AND `key` IN (:keys)")
    suspend fun deleteMany(toolId: String, keys: List<String>): Int

    @Query("DELETE FROM tool_kv WHERE toolId = :toolId AND `key` = :key")
    suspend fun delete(toolId: String, key: String): Int
}

@Dao
internal interface InstallTransactionDao {
    @Query("SELECT * FROM install_transactions WHERE state IN ('PREPARING', 'COMMITTING') ORDER BY startedAt")
    fun observeIncomplete(): Flow<List<InstallTransactionEntity>>

    @Query("SELECT * FROM install_transactions WHERE id = :transactionId")
    suspend fun get(transactionId: String): InstallTransactionEntity?

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insert(entity: InstallTransactionEntity)

    @Query("UPDATE install_transactions SET state = :state, updatedAt = :updatedAt, failureCode = :failureCode WHERE id = :transactionId AND state IN (:expectedStates)")
    suspend fun transition(
        transactionId: String,
        expectedStates: List<String>,
        state: String,
        updatedAt: Long,
        failureCode: String?,
    ): Int

    @Query("DELETE FROM install_transactions WHERE toolId = :toolId")
    suspend fun deleteForTool(toolId: String): Int
}

@Dao
internal interface BackgroundTaskDao {
    // Start at tools, then seek only the reserved keys via the (toolId, key) primary key.
    // Neither the tool's KV values nor the session notification text are read.
    @Query("""
        SELECT t.id AS toolId, t.name AS toolName,
            MAX(CASE WHEN k.`key` = :success THEN k.updatedAt END) AS succeededAt,
            MAX(CASE WHEN k.`key` = :failure THEN k.updatedAt END) AS failedAt,
            MAX(CASE WHEN k.`key` = :manual THEN k.updatedAt END) AS manuallyStoppedAt,
            MAX(CASE WHEN k.`key` = :ended THEN k.updatedAt END) AS endedAt
        FROM tools t CROSS JOIN tool_kv k
        WHERE k.toolId = t.id AND k.`key` IN (:success, :failure, :manual, :ended)
        GROUP BY t.id, t.name ORDER BY t.id
    """)
    fun observeSessionHistory(success: String, failure: String, manual: String, ended: String): Flow<List<SessionHistory>>

    @Query("""
        SELECT t.id AS toolId, t.name AS toolName,
            MAX(CASE WHEN r.outcome = 'SUCCEEDED' THEN r.completedAt END) AS succeededAt,
            MAX(CASE WHEN r.outcome = 'FAILED' THEN r.completedAt END) AS failedAt,
            MAX(CASE WHEN b.state = 'CANCELLED' THEN b.updatedAt END) AS cancelledAt,
            MIN(CASE WHEN b.state = 'QUEUED' THEN b.nextRunAt END) AS nextRunAt,
            SUM(CASE WHEN b.state IN ('QUEUED','RUNNING') THEN 1 ELSE 0 END) AS activeCount
        FROM background_tasks b JOIN tools t ON t.id = b.toolId
        LEFT JOIN task_results r ON r.taskId = b.taskId
        GROUP BY t.id, t.name ORDER BY t.id
    """)
    fun observeScheduledHistory(): Flow<List<ScheduledHistory>>

    @Query("UPDATE background_tasks SET specJson = :specJson WHERE taskId = :taskId")
    suspend fun updateExecutionSpec(taskId: String, specJson: String): Int

    @Query("SELECT * FROM background_tasks WHERE toolId = :toolId ORDER BY createdAt DESC, taskId")
    fun observeForTool(toolId: String): Flow<List<BackgroundTaskEntity>>

    @Query("SELECT * FROM background_tasks WHERE toolId = :toolId AND state IN ('QUEUED', 'RUNNING') ORDER BY createdAt DESC, taskId ASC")
    fun observeActiveForTool(toolId: String): Flow<List<BackgroundTaskEntity>>

    // Group by caller order after the query. A leading toolId sort can make SQLite
    // scan the history index instead of seeking directly to the two active states.
    @Query("SELECT * FROM background_tasks WHERE toolId IN (:toolIds) AND state IN ('QUEUED', 'RUNNING') ORDER BY createdAt DESC, taskId ASC")
    suspend fun activeForTools(toolIds: List<String>): List<BackgroundTaskEntity>

    @Query("SELECT * FROM background_tasks WHERE toolId = :toolId AND state IN ('COMPLETED', 'CANCELLED') ORDER BY createdAt DESC, taskId ASC LIMIT 51")
    fun observeRecentHistory(toolId: String): Flow<List<BackgroundTaskEntity>>

    @Query("SELECT * FROM background_tasks WHERE toolId = :toolId AND state IN ('COMPLETED', 'CANCELLED') AND (createdAt < :createdAt OR (createdAt = :createdAt AND taskId > :taskId)) ORDER BY createdAt DESC, taskId ASC LIMIT 51")
    suspend fun historyBefore(toolId: String, createdAt: Long, taskId: String): List<BackgroundTaskEntity>

    @Query("SELECT * FROM background_tasks WHERE toolId = :toolId AND state IN ('COMPLETED', 'CANCELLED') AND (createdAt > :createdAt OR (createdAt = :createdAt AND taskId <= :taskId)) ORDER BY createdAt DESC, taskId ASC")
    fun observeHistoryThrough(toolId: String, createdAt: Long, taskId: String): Flow<List<BackgroundTaskEntity>>

    @Query("SELECT * FROM background_tasks WHERE taskId = :taskId")
    suspend fun get(taskId: String): BackgroundTaskEntity?

    @Query("SELECT * FROM background_tasks WHERE toolId = :toolId AND `key` = :key AND state IN ('QUEUED', 'RUNNING') LIMIT 1")
    suspend fun getActiveByKey(toolId: String, key: String): BackgroundTaskEntity?

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insert(entity: BackgroundTaskEntity)

    @Query("UPDATE background_tasks SET state = :nextState, updatedAt = :updatedAt, nextRunAt = :nextRunAt, runAttempt = :runAttempt WHERE taskId = :taskId AND state IN (:expectedStates)")
    suspend fun transition(
        taskId: String,
        expectedStates: List<String>,
        nextState: String,
        updatedAt: Long,
        nextRunAt: Long?,
        runAttempt: Int,
    ): Int

    /** Stops a tool's queued/running tasks while keeping their rows and results as history. */
    @Query("UPDATE background_tasks SET state = 'CANCELLED', updatedAt = MAX(updatedAt, :updatedAt), nextRunAt = NULL WHERE toolId = :toolId AND state IN ('QUEUED', 'RUNNING')")
    suspend fun cancelActiveForTool(toolId: String, updatedAt: Long): Int

    @Query("UPDATE background_tasks SET state = 'QUEUED', updatedAt = :updatedAt, nextRunAt = :updatedAt WHERE taskId = :taskId AND state = 'RUNNING' AND updatedAt <= :updatedAt")
    suspend fun requeueInterruptedRun(taskId: String, updatedAt: Long): Int

    @Query("DELETE FROM background_tasks WHERE toolId = :toolId")
    suspend fun deleteForTool(toolId: String): Int
}

private const val TASK_RESULT_HEADER = """
    SELECT taskId, outcome, completedAt, errorCode, attemptCount, length(payloadJson) AS payloadLength
    FROM task_results WHERE taskId = :taskId
"""

/**
 * A payload can be larger than Android's ~2 MB CursorWindow, which fails the whole row read. Rows
 * are read without it, and the payload separately in slices that each fit a window.
 */
@Dao
internal interface TaskResultDao {
    @Query(TASK_RESULT_HEADER)
    fun observeHeader(taskId: String): Flow<TaskResultHeader?>

    @Query(TASK_RESULT_HEADER)
    suspend fun header(taskId: String): TaskResultHeader?

    /** The header plus only the first [prefixChars] characters of the payload, for list previews. */
    @Query(
        "SELECT taskId, outcome, completedAt, errorCode, attemptCount, substr(payloadJson, 1, :prefixChars) AS payloadPrefix " +
            "FROM task_results WHERE taskId = :taskId",
    )
    fun observePreview(taskId: String, prefixChars: Int): Flow<TaskResultPreviewRow?>

    /** [start] is 1-based and both bounds count characters, like SQLite's substr on text. */
    @Query("SELECT substr(payloadJson, :start, :length) FROM task_results WHERE taskId = :taskId")
    suspend fun payloadSlice(taskId: String, start: Int, length: Int): String?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun put(entity: TaskResultEntity)
}

@Dao
internal interface ToolRecordDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun putAll(entities: List<ToolRecordEntity>)

    @Query(
        "SELECT toolId, collection, recordId, groupKey, tag1, tag2, sortPrimary, sortSecondary, " +
            "searchText, dedupeKey1, dedupeKey2, updatedAt, bytes, length(payloadJson) AS payloadLength " +
            "FROM tool_records WHERE toolId = :toolId AND collection = :collection AND recordId IN (:ids)",
    )
    suspend fun headersByIds(toolId: String, collection: String, ids: List<String>): List<ToolRecordHeaderRow>

    @Query("SELECT * FROM tool_records WHERE toolId = :toolId AND collection = :collection AND recordId IN (:ids)")
    suspend fun getByIds(toolId: String, collection: String, ids: List<String>): List<ToolRecordEntity>

    @Query("SELECT substr(payloadJson, :start, :length) FROM tool_records WHERE toolId = :toolId AND collection = :collection AND recordId = :recordId")
    suspend fun payloadSlice(toolId: String, collection: String, recordId: String, start: Int, length: Int): String?

    @Query("SELECT DISTINCT collection FROM tool_records WHERE toolId = :toolId ORDER BY collection")
    suspend fun collections(toolId: String): List<String>

    @Query("DELETE FROM tool_records WHERE toolId = :toolId")
    suspend fun clearTool(toolId: String): Int

    @Query("DELETE FROM tool_records WHERE toolId = :toolId AND collection = :collection")
    suspend fun clearCollection(toolId: String, collection: String): Int

    @Query("DELETE FROM tool_records WHERE toolId = :toolId AND collection = :collection AND recordId IN (:ids)")
    suspend fun deleteByIds(toolId: String, collection: String, ids: List<String>): Int

    @Query("SELECT COALESCE(SUM(bytes), 0) FROM tool_records WHERE toolId = :toolId")
    suspend fun bytesUsed(toolId: String): Long

    @androidx.room.RawQuery
    suspend fun rawIndexRows(query: androidx.sqlite.db.SupportSQLiteQuery): List<ToolRecordIndexRow>

    @androidx.room.RawQuery
    suspend fun rawIds(query: androidx.sqlite.db.SupportSQLiteQuery): List<String>

    @androidx.room.RawQuery
    suspend fun rawCount(query: androidx.sqlite.db.SupportSQLiteQuery): Int

    @androidx.room.RawQuery
    suspend fun rawGroupCounts(query: androidx.sqlite.db.SupportSQLiteQuery): List<ToolRecordGroupCount>
}
