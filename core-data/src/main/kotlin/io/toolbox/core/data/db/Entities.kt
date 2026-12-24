package io.toolbox.core.data.db

import androidx.room.Entity
import androidx.room.ForeignKey
import androidx.room.Index

@Entity(tableName = "tools")
internal data class ToolEntity(
    @androidx.room.PrimaryKey val id: String,
    val name: String,
    val securityProfile: String,
    val installedAt: Long,
    val lastOpenedAt: Long?,
    val pinnedOrder: Int?,
    val categoryId: String?,
)

@Entity(
    tableName = "tool_versions",
    foreignKeys = [
        ForeignKey(
            entity = ToolEntity::class,
            parentColumns = ["id"],
            childColumns = ["toolId"],
            onDelete = ForeignKey.CASCADE,
        ),
    ],
)
internal data class ToolVersionEntity(
    @androidx.room.PrimaryKey val toolId: String,
    val versionCode: Int,
    val version: String,
    val bundleLocator: String,
    val bundleBytes: Long,
    val integrityHash: String,
    val installedAt: Long,
)

internal data class InstalledToolProjection(
    val id: String,
    val name: String,
    val securityProfile: String,
    val installedAt: Long,
    val lastOpenedAt: Long?,
    val pinnedOrder: Int?,
    val categoryId: String?,
    val versionCode: Int,
    val version: String,
    val bundleLocator: String,
    val bundleBytes: Long,
    val integrityHash: String,
    val versionInstalledAt: Long,
)

@Entity(
    tableName = "permission_grants",
    primaryKeys = ["toolId", "capability"],
    foreignKeys = [
        ForeignKey(
            entity = ToolEntity::class,
            parentColumns = ["id"],
            childColumns = ["toolId"],
            onDelete = ForeignKey.CASCADE,
        ),
    ],
    indices = [Index("toolId")],
)
internal data class PermissionGrantEntity(
    val toolId: String,
    val capability: String,
    val granted: Boolean,
    val updatedAt: Long,
)

@Entity(
    tableName = "tool_kv",
    primaryKeys = ["toolId", "key"],
    foreignKeys = [
        ForeignKey(
            entity = ToolEntity::class,
            parentColumns = ["id"],
            childColumns = ["toolId"],
            onDelete = ForeignKey.CASCADE,
        ),
    ],
    indices = [Index("toolId")],
)
internal data class ToolKvEntity(
    val toolId: String,
    val key: String,
    val valueJson: String,
    val updatedAt: Long,
    val bytes: Int,
)

@Entity(tableName = "install_transactions", indices = [Index("state"), Index("toolId")])
internal data class InstallTransactionEntity(
    @androidx.room.PrimaryKey val id: String,
    val toolId: String,
    val versionCode: Int,
    val state: String,
    val startedAt: Long,
    val updatedAt: Long,
    val failureCode: String?,
)

@Entity(
    tableName = "background_tasks",
    foreignKeys = [
        ForeignKey(
            entity = ToolEntity::class,
            parentColumns = ["id"],
            childColumns = ["toolId"],
            onDelete = ForeignKey.CASCADE,
        ),
    ],
    indices = [
        Index(value = ["toolId", "key"]),
        Index(value = ["toolId", "state"]),
        Index(value = ["toolId", "createdAt", "taskId"], orders = [Index.Order.ASC, Index.Order.DESC, Index.Order.ASC]),
    ],
)
internal data class BackgroundTaskEntity(
    @androidx.room.PrimaryKey val taskId: String,
    val toolId: String,
    val versionCode: Int,
    val key: String,
    val operation: String,
    val specJson: String,
    val periodic: Boolean,
    val intervalMinutes: Long?,
    val state: String,
    val createdAt: Long,
    val updatedAt: Long,
    val nextRunAt: Long?,
    val runAttempt: Int,
)

@Entity(
    tableName = "task_results",
    foreignKeys = [
        ForeignKey(
            entity = BackgroundTaskEntity::class,
            parentColumns = ["taskId"],
            childColumns = ["taskId"],
            onDelete = ForeignKey.CASCADE,
        ),
    ],
)
internal data class TaskResultEntity(
    @androidx.room.PrimaryKey val taskId: String,
    val outcome: String,
    val completedAt: Long,
    val payloadJson: String?,
    val errorCode: String?,
    val attemptCount: Int,
)

/** A task_results row without its payload; [payloadLength] is in characters, null without a payload. */
internal data class TaskResultHeader(
    val taskId: String,
    val outcome: String,
    val completedAt: Long,
    val errorCode: String?,
    val attemptCount: Int,
    val payloadLength: Int?,
)

/** A task_results row with only the start of its payload. */
internal data class TaskResultPreviewRow(
    val taskId: String,
    val outcome: String,
    val completedAt: Long,
    val errorCode: String?,
    val attemptCount: Int,
    val payloadPrefix: String?,
)

@Entity(
    tableName = "tool_records",
    primaryKeys = ["toolId", "collection", "recordId"],
    foreignKeys = [
        ForeignKey(
            entity = ToolEntity::class,
            parentColumns = ["id"],
            childColumns = ["toolId"],
            onDelete = ForeignKey.CASCADE,
        ),
    ],
    indices = [
        Index(value = ["toolId", "collection", "sortPrimary", "recordId"]),
        Index(value = ["toolId", "collection", "sortSecondary", "recordId"]),
        Index(value = ["toolId", "collection", "groupKey", "tag1", "tag2"]),
        Index(value = ["toolId", "collection", "tag1", "sortPrimary"]),
        Index(value = ["toolId", "collection", "tag2", "sortPrimary"]),
    ],
)
internal data class ToolRecordEntity(
    val toolId: String,
    val collection: String,
    val recordId: String,
    val groupKey: String,
    val tag1: String,
    val tag2: String,
    val sortPrimary: String,
    val sortSecondary: String,
    val searchText: String,
    val dedupeKey1: String,
    val dedupeKey2: String,
    val payloadJson: String,
    val updatedAt: Long,
    val bytes: Int,
)

/** Index-only projection without payloadJson for native deduplication and fast counts. */
internal data class ToolRecordIndexRow(
    val recordId: String,
    val groupKey: String,
    val tag1: String,
    val tag2: String,
    val dedupeKey1: String,
    val dedupeKey2: String,
)

internal data class ToolRecordGroupCount(
    val groupKey: String,
    val count: Int,
)

internal data class ToolRecordHeaderRow(
    val toolId: String,
    val collection: String,
    val recordId: String,
    val groupKey: String,
    val tag1: String,
    val tag2: String,
    val sortPrimary: String,
    val sortSecondary: String,
    val searchText: String,
    val dedupeKey1: String,
    val dedupeKey2: String,
    val updatedAt: Long,
    val bytes: Int,
    val payloadLength: Int,
)
