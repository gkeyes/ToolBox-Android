package io.toolbox.host.backup

import androidx.lifecycle.viewModelScope
import io.toolbox.tool.packagekit.backup.BackupContents
import io.toolbox.tool.packagekit.backup.PreparedBackup
import java.io.File
import java.io.InputStream
import java.nio.file.Files
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.*
import org.junit.Assert.assertFalse
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class BackupCancellationTest {
    @Test fun cancelWhileReturningExportCleansSession() = checkCleanup(export = true)
    @Test fun cancelWhileReturningPreviewClosesArchive() = checkCleanup(export = false)

    private fun checkCleanup(export: Boolean) = runTest {
        Dispatchers.setMain(StandardTestDispatcher(testScheduler))
        val dir = Files.createTempDirectory("backup-return").toFile()
        val ready = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        suspend fun beforeReturn() {
            ready.complete(Unit)
            // Simulate an IO operation that has already produced its resource.
            withContext(NonCancellable) { release.await() }
        }
        val operations = object : BackupOperations {
            override val committed = false
            override suspend fun export(progress: (String, Int) -> Unit): BackupExport {
                val file = File(dir, "export.zip").apply { createNewFile() }
                beforeReturn()
                return BackupExport(file, emptyList())
            }
            override suspend fun inspect(input: InputStream, progress: (String, Int) -> Unit): RestorePreview {
                val prepared = PreparedBackup(dir, BackupContents("1", 0, emptyList()))
                beforeReturn()
                return RestorePreview(prepared, emptyList(), emptyMap(), emptySet(), emptySet(), emptyList())
            }
            override suspend fun refresh(preview: RestorePreview): Nothing = error("unused")
            override suspend fun restore(preview: RestorePreview, progress: (String, Int) -> Unit): Nothing = error("unused")
        }
        val documents = object : BackupDocumentIO {
            override suspend fun open(location: String): InputStream = byteArrayOf().inputStream()
            override suspend fun save(file: File, location: String, progress: (String, Int) -> Unit, published: () -> Unit): Nothing = error("unused")
        }
        val model = BackupViewModel(operations, documents)
        try {
            if (export) model.prepareExport() else model.restoreSelected("test")
            ready.await()
            model.cancel()
            release.complete(Unit)
            model.state.first { it is BackupUiState.Result }
            assertFalse(dir.exists())
        } finally {
            release.complete(Unit)
            model.viewModelScope.cancel()
            Dispatchers.resetMain()
            dir.deleteRecursively()
        }
    }
}
