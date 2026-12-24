package io.toolbox.core.data

import android.content.Context
import android.os.Looper
import androidx.datastore.preferences.preferencesDataStoreFile
import androidx.room.Room
import io.toolbox.core.data.db.RoomBackgroundTaskRepository
import io.toolbox.core.data.db.RoomCatalogLifecycleRepository
import io.toolbox.core.data.db.RoomCatalogOrganizationRepository
import io.toolbox.core.data.db.RoomCatalogRepository
import io.toolbox.core.data.db.RoomInstallTransactionRepository
import io.toolbox.core.data.db.RoomPermissionGrantRepository
import io.toolbox.core.data.db.RoomToolKvRepository
import io.toolbox.core.data.db.RoomToolRecordRepository
import io.toolbox.core.data.db.ToolBoxDatabase
import io.toolbox.core.data.db.ToolBoxMigrations
import io.toolbox.core.data.db.trimSqliteMemory
import io.toolbox.core.data.settings.DataStoreHostSettingsRepository
import io.toolbox.core.data.settings.ProcessLifetimeHostSettingsDataStores

class CoreDataStores internal constructor(
    val repositories: CoreDataRepositories,
    private val database: ToolBoxDatabase,
) : AutoCloseable {
    val backup = io.toolbox.core.data.backup.BackupDatabase(database)

    fun trimMemory(aggressive: Boolean) {
        database.trimSqliteMemory(checkpointWal = aggressive)
    }

    override fun close() {
        database.close()
    }
}

class CoreDataInitializationException(
    val reason: Reason,
    cause: Throwable? = null,
) : IllegalStateException("Core data initialization failed: ${reason.name}", cause) {
    enum class Reason { MAIN_THREAD_INITIALIZATION, SETTINGS_PATH_UNAVAILABLE }
}

object CoreDataFactory {
    fun create(
        context: Context,
        databaseName: String = "toolbox.db",
        settingsName: String = "host-settings",
    ): CoreDataStores {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            throw CoreDataInitializationException(
                CoreDataInitializationException.Reason.MAIN_THREAD_INITIALIZATION,
            )
        }
        val appContext = context.applicationContext
        val settingsFile = appContext.preferencesDataStoreFile(settingsName)
        val hasExistingHostData = settingsFile.exists() || appContext.getDatabasePath(databaseName).exists()
        val settings = ProcessLifetimeHostSettingsDataStores.get(
            file = settingsFile,
            defaultThemeStyle = if (hasExistingHostData) ThemeStyle.MIUIX else ThemeStyle.LIQUID_GLASS,
        )
        val database = Room.databaseBuilder(appContext, ToolBoxDatabase::class.java, databaseName)
            .addMigrations(*ToolBoxMigrations.ALL.toTypedArray())
            .build()
        return CoreDataStores(
            repositories = CoreDataRepositories(
                catalog = RoomCatalogRepository(database),
                lifecycle = RoomCatalogLifecycleRepository(database),
                organization = RoomCatalogOrganizationRepository(database),
                grants = RoomPermissionGrantRepository(database),
                keyValues = RoomToolKvRepository(database),
                installs = RoomInstallTransactionRepository(database),
                backgroundTasks = RoomBackgroundTaskRepository(database),
                settings = DataStoreHostSettingsRepository(settings),
                // The only inner repository lock in the process; the host owns the outer one.
                mutations = DataMutationLock(),
                records = RoomToolRecordRepository(database),
            ).withMutationLock(),
            database = database,
        )
    }
}
