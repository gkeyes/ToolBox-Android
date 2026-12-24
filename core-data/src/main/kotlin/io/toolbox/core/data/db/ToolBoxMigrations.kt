package io.toolbox.core.data.db

import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase

internal object ToolBoxMigrations {
    val ONE_TO_TWO = object : Migration(1, 2) {
        override fun migrate(db: SupportSQLiteDatabase) {
            db.execSQL("DROP INDEX IF EXISTS index_background_tasks_toolId")
            db.execSQL("DROP INDEX IF EXISTS index_background_tasks_state")
            db.execSQL("CREATE INDEX IF NOT EXISTS index_background_tasks_toolId_state ON background_tasks (toolId, state)")
            db.execSQL("CREATE INDEX IF NOT EXISTS index_background_tasks_toolId_createdAt_taskId ON background_tasks (toolId ASC, createdAt DESC, taskId ASC)")
        }
    }

    val TWO_TO_THREE = object : Migration(2, 3) {
        override fun migrate(db: SupportSQLiteDatabase) {
            db.execSQL(
                """
                CREATE TABLE IF NOT EXISTS `tool_records` (
                    `toolId` TEXT NOT NULL,
                    `collection` TEXT NOT NULL,
                    `recordId` TEXT NOT NULL,
                    `groupKey` TEXT NOT NULL,
                    `tag1` TEXT NOT NULL,
                    `tag2` TEXT NOT NULL,
                    `sortPrimary` TEXT NOT NULL,
                    `sortSecondary` TEXT NOT NULL,
                    `searchText` TEXT NOT NULL,
                    `dedupeKey1` TEXT NOT NULL,
                    `dedupeKey2` TEXT NOT NULL,
                    `payloadJson` TEXT NOT NULL,
                    `updatedAt` INTEGER NOT NULL,
                    `bytes` INTEGER NOT NULL,
                    PRIMARY KEY(`toolId`, `collection`, `recordId`),
                    FOREIGN KEY(`toolId`) REFERENCES `tools`(`id`) ON UPDATE NO ACTION ON DELETE CASCADE
                )
                """.trimIndent(),
            )
            db.execSQL("CREATE INDEX IF NOT EXISTS `index_tool_records_toolId_collection_sortPrimary_recordId` ON `tool_records` (`toolId`, `collection`, `sortPrimary`, `recordId`)")
            db.execSQL("CREATE INDEX IF NOT EXISTS `index_tool_records_toolId_collection_sortSecondary_recordId` ON `tool_records` (`toolId`, `collection`, `sortSecondary`, `recordId`)")
            db.execSQL("CREATE INDEX IF NOT EXISTS `index_tool_records_toolId_collection_groupKey_tag1_tag2` ON `tool_records` (`toolId`, `collection`, `groupKey`, `tag1`, `tag2`)")
            db.execSQL("CREATE INDEX IF NOT EXISTS `index_tool_records_toolId_collection_tag1_sortPrimary` ON `tool_records` (`toolId`, `collection`, `tag1`, `sortPrimary`)")
            db.execSQL("CREATE INDEX IF NOT EXISTS `index_tool_records_toolId_collection_tag2_sortPrimary` ON `tool_records` (`toolId`, `collection`, `tag2`, `sortPrimary`)")
        }
    }

    /** Every migration, oldest first. Room and the migration tests both read this list. */
    val ALL: List<Migration> = listOf(ONE_TO_TWO, TWO_TO_THREE)
}
