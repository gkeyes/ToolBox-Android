package io.toolbox.core.data.db

import android.database.sqlite.SQLiteDatabase

/**
 * Releases cached SQLite page memory (and optionally checkpoints WAL frames in passive mode)
 * after large bulk deletions or host memory-trim signals. Always uses cursor queries rather
 * than execSQL because Android SQLite rejects PRAGMAs that return result rows via execSQL.
 */
internal fun ToolBoxDatabase.trimSqliteMemory(checkpointWal: Boolean) {
    val db = try {
        openHelper.writableDatabase
    } catch (_: Throwable) {
        return
    }
    if (!db.isOpen) return
    if (checkpointWal) {
        try {
            db.query("PRAGMA wal_checkpoint(PASSIVE)").use { it.moveToFirst() }
        } catch (_: Throwable) {
            // Best-effort passive checkpoint; busy frames can remain until next checkpoint.
        }
    }
    try {
        db.query("PRAGMA shrink_memory").use { it.moveToFirst() }
    } catch (_: Throwable) {
        // Best-effort page cache trim.
    }
    if (checkpointWal) {
        try {
            SQLiteDatabase.releaseMemory()
        } catch (_: Throwable) {
            // Best-effort global SQLite memory release.
        }
    }
}
