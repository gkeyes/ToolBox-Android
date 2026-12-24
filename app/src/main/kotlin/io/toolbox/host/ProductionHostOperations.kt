package io.toolbox.host

import android.Manifest
import android.app.Application
import android.content.Context
import android.content.pm.PackageManager
import androidx.work.WorkManager
import io.toolbox.core.data.CatalogRepository
import io.toolbox.core.data.CoreDataRepositories
import io.toolbox.core.data.RunOutcome
import io.toolbox.core.data.TaskRunResult
import io.toolbox.core.data.TaskState
import io.toolbox.host.background.AndroidNotificationGateway
import io.toolbox.host.background.BackgroundAuthorization
import io.toolbox.host.background.BackgroundCancellationResult
import io.toolbox.host.background.BackgroundRuntimeCancellation
import io.toolbox.host.background.completeBackgroundCancellation
import io.toolbox.host.background.BackgroundHostOperations
import io.toolbox.host.background.BackgroundManifestPolicy
import io.toolbox.host.background.BackgroundManifestPolicyResolver
import io.toolbox.host.background.BackgroundNotificationPermissionChecker
import io.toolbox.host.background.BackgroundTaskCoordinator
import io.toolbox.host.background.BackgroundTaskRequest
import io.toolbox.host.background.backgroundHttpStatus
import io.toolbox.host.background.backgroundTaskFailure
import io.toolbox.host.background.EnqueueResult
import io.toolbox.host.background.RepositoryBackgroundAuthorization
import io.toolbox.host.background.RuntimeNetworkGateway
import io.toolbox.host.background.ToolNetworkProxy
import io.toolbox.host.runtime.ForegroundCapabilityBroker
import io.toolbox.host.runtime.RuntimeSessionManager
import io.toolbox.host.runtime.RuntimeForegroundService
import io.toolbox.host.runtime.NetworkRevocationCleanup
import io.toolbox.host.runtime.awaitRuntimeStandardStorageIdle
import io.toolbox.host.runtime.clearRuntimeSecureStorage
import io.toolbox.host.runtime.withRuntimeStorageQuiescent
import io.toolbox.tool.packagekit.PackageInput
import io.toolbox.tool.packagekit.AndroidPackageResourceProbe
import io.toolbox.tool.packagekit.lifecycle.PackageImportControl
import io.toolbox.tool.packagekit.PackageRejection
import io.toolbox.tool.packagekit.PackageRejectionCode
import io.toolbox.tool.packagekit.lifecycle.PackageInstallResult
import io.toolbox.tool.packagekit.lifecycle.PackageOperationFailure
import io.toolbox.tool.packagekit.lifecycle.PackageOperationFailureCode
import io.toolbox.tool.packagekit.lifecycle.PackageRecoveryResult
import io.toolbox.tool.packagekit.lifecycle.PackageUninstallResult
import io.toolbox.tool.packagekit.lifecycle.PackageVersionConfirmationKind
import io.toolbox.tool.packagekit.lifecycle.ToolPackageManager
import io.toolbox.tool.packagekit.lifecycle.ToolPackageManagers
import io.toolbox.tool.packagekit.lifecycle.ToolStateCleanup
import io.toolbox.tool.runtime.PreparedToolRuntime
import io.toolbox.tool.runtime.RuntimeBackgroundRunOutcome
import io.toolbox.tool.runtime.RuntimeBackgroundTaskError
import io.toolbox.tool.runtime.RuntimeBackgroundTaskHandler
import io.toolbox.tool.runtime.RuntimeBackgroundTaskOperation
import io.toolbox.tool.runtime.RuntimeBackgroundTaskRunResult
import io.toolbox.tool.runtime.RuntimeBackgroundTaskSpec
import io.toolbox.tool.runtime.RuntimeBackgroundTaskState
import io.toolbox.tool.runtime.RuntimeBackgroundTaskSummary
import io.toolbox.tool.runtime.RuntimeHandlerException
import io.toolbox.tool.runtime.RuntimeServiceHandlers
import io.toolbox.tool.runtime.RuntimeNotificationHandler
import io.toolbox.tool.runtime.RuntimeLiveNotificationRequest
import io.toolbox.tool.runtime.RuntimeLiveNotificationResult
import io.toolbox.tool.runtime.RuntimeRpcErrorCode
import io.toolbox.tool.runtime.RuntimeDataCleaner
import io.toolbox.tool.runtime.RuntimeDataCleanupExecution
import io.toolbox.tool.runtime.ToolRuntimePreparer
import java.io.InputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import org.json.JSONObject
import org.json.JSONTokener

internal class ProductionHostPackageOperations(
    private val application: Application,
    private val repositories: CoreDataRepositories,
    private val runtimeDataCleaner: RuntimeDataCleaner,
    private val background: HostBackgroundOperations,
    private val invalidateToolIcon: suspend (String) -> Unit = {},
) : HostPackageOperations, HostPackageMaintenance {
    private val packages: ToolPackageManager = ToolPackageManagers.create(
        privateFilesDirectory = application.filesDir,
        catalog = repositories.catalog,
        lifecycle = repositories.lifecycle,
        transactions = repositories.installs,
        hostVersion = BuildConfig.VERSION_NAME,
        resourceProbe = AndroidPackageResourceProbe(application),
    )
    private val manifestReader = HostInstalledManifestReader(application.filesDir, repositories.catalog)
    private val cleanup = object : ToolStateCleanup {
        override suspend fun <T> withVersionReplacement(
            toolId: String,
            previousVersionCode: Int,
            nextVersionCode: Int,
            action: suspend () -> T,
        ): T {
            beforeVersionReplacement(toolId, previousVersionCode, nextVersionCode)
            return runtimeDataCleaner.withPreservedData(toolId) {
                withRuntimeStorageQuiescent(toolId, action)
            }
        }

        override suspend fun beforeVersionReplacement(
            toolId: String,
            previousVersionCode: Int,
            nextVersionCode: Int,
        ) {
            background.releaseRuntime(toolId)
        }

        override suspend fun afterVersionReplacement(
            toolId: String,
            previousVersionCode: Int,
            nextVersionCode: Int,
        ) {
            // Old replacement markers also arrive here during recovery. This must remain
            // non-destructive and must not stop a new runtime started since the commit.
            invalidateToolIcon(toolId)
        }

        override suspend fun beforeUninstall(toolId: String) {
            background.releaseRuntime(toolId)
        }

        override suspend fun afterUninstall(toolId: String) {
            clearRuntimeState(toolId, removeShortcut = true)
        }
    }

    override suspend fun recoverPendingMutations(): String? =
        when (val result = packages.recoverPendingMutations(cleanup)) {
            PackageRecoveryResult.Recovered -> null
            is PackageRecoveryResult.Failed -> {
                android.util.Log.w(LOG_TAG, "Package recovery failed: ${result.failure.code} ${result.failure.message}")
                "上次中断的工具安装或更新未能自动恢复（${importFailureMessage(result.failure)}）。请重启 ToolBox；问题持续时请重新安装相关工具。"
            }
        }

    override suspend fun importPackage(input: PackageInput, control: PackageImportControl): HostImportResult =
        packages.importAndInstall(input, cleanup, control).toHostImportResult()

    override suspend fun confirmImport(confirmationId: String, control: PackageImportControl): HostImportResult =
        packages.confirmInstall(confirmationId, cleanup, control).toHostImportResult()

    override suspend fun cancelImport(confirmationId: String): HostImportCancellationResult =
        packages.cancelInstall(confirmationId)?.let { failure ->
            HostImportCancellationResult.Failed(
                code = failure.code.name,
                message = importFailureMessage(failure),
            )
        } ?: HostImportCancellationResult.Cancelled

    private suspend fun PackageInstallResult.toHostImportResult(): HostImportResult = when (this) {
        PackageInstallResult.Cancelled -> HostImportResult.Cancelled
        is PackageInstallResult.Installed -> {
            val name = repositories.catalog.observeTool(toolId).first()?.metadata?.name ?: "工具"
            HostImportResult.Installed(toolId, name)
        }

        is PackageInstallResult.ConfirmationRequired -> HostImportResult.ConfirmationRequired(
            HostImportConfirmation(
                id = confirmation.id,
                toolId = confirmation.toolId,
                toolName = confirmation.toolName,
                installedVersionName = confirmation.installedVersionName,
                installedVersionCode = confirmation.installedVersionCode,
                incomingVersionName = confirmation.incomingVersionName,
                incomingVersionCode = confirmation.incomingVersionCode,
                kind = when (confirmation.kind) {
                    PackageVersionConfirmationKind.SAME_VERSION -> HostImportConfirmationKind.SAME_VERSION
                    PackageVersionConfirmationKind.DOWNGRADE -> HostImportConfirmationKind.DOWNGRADE
                    PackageVersionConfirmationKind.UPDATE -> HostImportConfirmationKind.UPDATE
                },
            ),
        )

        is PackageInstallResult.Rejected -> HostImportResult.Failed(
            code = rejection.code.name,
            message = importFailureMessage(rejection),
        )

        is PackageInstallResult.Failed -> HostImportResult.Failed(
            code = failure.code.name,
            message = importFailureMessage(failure),
        )
    }

    override suspend fun installedManifest(toolId: String): HostInstalledManifestResult = manifestReader.read(toolId)

    override suspend fun deleteTool(toolId: String): HostDeleteResult = when (val result = packages.uninstall(toolId, cleanup)) {
        is PackageUninstallResult.Uninstalled -> HostDeleteResult.Deleted
        is PackageUninstallResult.AlreadyAbsent -> HostDeleteResult.AlreadyAbsent
        is PackageUninstallResult.Failed -> HostDeleteResult.Failed(
            code = result.failure.code.name,
            message = "删除未完成，请重试。",
        )
    }

    override suspend fun installBundledExamples(): HostExampleInstallResult {
        var available = 0
        var updated = 0
        var alreadyCurrent = 0
        for (asset in BUNDLED_EXAMPLES) {
            val result = packages.importAndInstall(AssetPackageInput(application, asset), cleanup)
            val outcome = if (
                result is PackageInstallResult.ConfirmationRequired &&
                result.confirmation.kind == PackageVersionConfirmationKind.UPDATE
            ) {
                // The examples ship inside this APK, so they are trusted: unsigned bundled packages always
                // ask for confirmation, and only a newer bundled versionCode is accepted here.
                try {
                    packages.confirmInstall(result.confirmation.id, cleanup)
                } finally {
                    withContext(NonCancellable) { packages.cancelInstall(result.confirmation.id) }
                }
            } else result
            when (outcome) {
                PackageInstallResult.Cancelled -> return HostExampleInstallResult.Failed("CANCELLED", "范例安装已取消。")
                is PackageInstallResult.Installed -> {
                    available += 1
                    if (outcome.updated) updated += 1
                }
                is PackageInstallResult.ConfirmationRequired -> {
                    // Same or older version than the installed copy: keep it and its data.
                    val failure = packages.cancelInstall(outcome.confirmation.id)
                    if (failure == null) {
                        available += 1
                        alreadyCurrent += 1
                    } else {
                        return HostExampleInstallResult.Failed(
                            code = failure.code.name,
                            message = "范例安装未完成，请重试。",
                        )
                    }
                }
                is PackageInstallResult.Failed -> {
                    return HostExampleInstallResult.Failed(
                        code = outcome.failure.code.name,
                        message = "范例安装未完成，请重试。",
                    )
                }
                is PackageInstallResult.Rejected -> return HostExampleInstallResult.Failed(
                    code = outcome.rejection.code.name,
                    message = "范例工具包无法安装。",
                )
            }
        }
        return HostExampleInstallResult.Installed(available, updated, alreadyCurrent)
    }

    private suspend fun clearRuntimeState(toolId: String, removeShortcut: Boolean) {
        invalidateToolIcon(toolId)
        background.cancelTool(toolId)
        if (removeShortcut) ForegroundCapabilityBroker.clearToolShortcut(application, toolId)
        when (
            runtimeDataCleaner.clearThenRun(toolId) {
                NetworkRevocationCleanup(repositories.keyValues).clear(toolId)
                check(clearRuntimeSecureStorage(toolId, repositories.keyValues))
            }
        ) {
            is RuntimeDataCleanupExecution.Completed -> Unit
            is RuntimeDataCleanupExecution.Rejected -> error("Runtime state cleanup could not be completed")
        }
    }

    // Exhaustive over both enums: a new code must choose its message here instead of falling to a default.
    private fun importFailureMessage(rejection: PackageRejection): String = when (rejection.code) {
        PackageRejectionCode.SIGNATURE_INVALID -> "工具包签名无效，无法安装。"
        PackageRejectionCode.INSUFFICIENT_SPACE -> "存储空间不足，请释放空间后重新安装。"
        PackageRejectionCode.INSUFFICIENT_RESOURCES -> "设备可用内存不足，请关闭部分应用后重新安装。"
        PackageRejectionCode.RESOURCE_CHECK_FAILED -> "无法读取设备可用资源，请稍后重试。"
        PackageRejectionCode.CLEANUP_FAILED -> "临时安装文件未能清理，请稍后重试。"
        PackageRejectionCode.UNSUPPORTED_HOST_VERSION -> "此工具需要更高版本的 ToolBox。"
        PackageRejectionCode.SOURCE_READ_FAILED,
        PackageRejectionCode.TEMPORARY_IO_FAILED,
        PackageRejectionCode.MALFORMED_ARCHIVE,
        PackageRejectionCode.UNSUPPORTED_ZIP_FEATURE,
        PackageRejectionCode.PATH_INVALID,
        PackageRejectionCode.PATH_TOO_LONG,
        PackageRejectionCode.PATH_COLLISION,
        PackageRejectionCode.SYMLINK,
        PackageRejectionCode.SPECIAL_FILE,
        PackageRejectionCode.NESTED_ARCHIVE,
        PackageRejectionCode.NATIVE_OR_DYNAMIC_CODE,
        PackageRejectionCode.EXTRACTION_FAILED,
        PackageRejectionCode.MANIFEST_MISSING,
        PackageRejectionCode.MANIFEST_TOO_LARGE,
        PackageRejectionCode.MANIFEST_INVALID,
        PackageRejectionCode.ENTRY_MISSING,
        PackageRejectionCode.ENTRY_MIME_INVALID,
        PackageRejectionCode.INTEGRITY_MALFORMED,
        PackageRejectionCode.INTEGRITY_FILE_SET_MISMATCH,
        PackageRejectionCode.INTEGRITY_HASH_MISMATCH,
        PackageRejectionCode.SIGNATURE_MALFORMED,
        PackageRejectionCode.SIGNATURE_KEY_ID_MISMATCH,
        -> "工具包无法安装，请检查文件后重试。"
    }

    private fun importFailureMessage(failure: PackageOperationFailure): String = when (failure.code) {
        PackageOperationFailureCode.CONFIRMATION_EXPIRED -> "安装确认已失效，请重新选择工具包。"
        PackageOperationFailureCode.SIGNING_IDENTITY_CHANGED ->
            "更新包的签名身份与原工具不同，已保留原工具和数据。请使用原作者签名的更新包。"
        PackageOperationFailureCode.UNSUPPORTED_HOST_VERSION -> "此工具需要更高版本的 ToolBox。"
        PackageOperationFailureCode.UNSUPPORTED_REQUIRED_CAPABILITY -> "此工具需要当前 ToolBox 不支持的能力，请更新 ToolBox 后重试。"
        PackageOperationFailureCode.BUSY -> "正在处理另一个工具包，请稍后重试。"
        PackageOperationFailureCode.CLEANUP_FAILURE -> "临时安装状态未能清理，请稍后重试。"
        PackageOperationFailureCode.DATA_FAILURE,
        PackageOperationFailureCode.STORAGE_FAILURE,
        -> "安装未完成，请重试。"
    }

    internal companion object {
        const val LOG_TAG = "ToolBoxPackages"

        /** Install order of the shipped examples; BundledExamplesRegistryTest keeps it equal to tbx-targets.json. */
        val BUNDLED_EXAMPLES = listOf(
            "position-calculator.tbx",
            "quick-notes.tbx",
            "background-task-demo.tbx",
            "notification-lab.tbx",
        )
    }
}

private class AssetPackageInput(
    private val context: Context,
    override val displayName: String,
) : PackageInput {
    override fun openStream(): InputStream = context.assets.open(displayName)
}

internal class ProductionHostBackgroundOperations(
    context: Context,
    private val repositories: CoreDataRepositories,
    private val runtimeSessions: RuntimeSessionManager,
) : HostBackgroundOperations,
    HostPermissionSideEffects,
    HostBackgroundMaintenance,
    HostRuntimeServiceHandlerFactory {
    private val applicationContext = context.applicationContext
    private val httpAccess = io.toolbox.host.settings.HttpAccess(applicationContext)
    private val network = ToolNetworkProxy(allowHttp = httpAccess::enabled)
    private val networkRevocationCleanup = NetworkRevocationCleanup(repositories.keyValues)
    private val networkGrantState = io.toolbox.host.runtime.RepositoryRuntimeGrantStateSource(repositories.catalog, repositories.grants)
    private val notifications = AndroidNotificationGateway(applicationContext)
    private val coordinator = BackgroundTaskCoordinator(
        workManager = WorkManager.getInstance(applicationContext),
        repositories = repositories,
        authorization = createBackgroundAuthorization(applicationContext, repositories),
        notifications = notifications,
        allowHttp = httpAccess::enabled,
    )
    private val delegate = BackgroundHostOperations(coordinator)
    private val runtimeCancellation = BackgroundRuntimeCancellation { toolId ->
        runtimeSessions.stopTool(toolId, removeAlarms = false)
    }

    override fun observeActiveTasks(toolId: String) = delegate.observeActiveTasks(toolId)

    override fun observeRecentHistory(toolId: String) = delegate.observeRecentHistory(toolId)

    override fun observeHistoryThrough(toolId: String, createdAt: Long, taskId: String) =
        delegate.observeHistoryThrough(toolId, createdAt, taskId)

    override suspend fun historyBefore(toolId: String, createdAt: Long, taskId: String) =
        delegate.historyBefore(toolId, createdAt, taskId)

    override fun observeResult(taskId: String) = delegate.observeResult(taskId)

    override fun observeResultPreview(taskId: String) = delegate.observeResultPreview(taskId)

    override suspend fun cancel(toolId: String, taskId: String) = delegate.cancel(toolId, taskId)

    override suspend fun cancelTool(toolId: String) {
        completeBackgroundCancellation(
            { delegate.cancelTool(toolId) },
            { runtimeSessions.stopTool(toolId) },
        )
    }

    override suspend fun releaseRuntime(toolId: String) {
        runtimeSessions.releaseTool(toolId)
    }

    fun evictIdleConnections() {
        network.evictIdleConnections()
    }

    override suspend fun cancelAll(toolIds: Collection<String>) {
        completeBackgroundCancellation(
            { delegate.cancelAll(toolIds) },
            { runtimeCancellation.cancel(runtimeSessions.backgroundCancellationToolIds()) },
            { RuntimeForegroundService.stop(applicationContext) },
        )
    }

    override suspend fun clearNotifications(toolId: String) = delegate.clearNotifications(toolId)

    override suspend fun onCapabilityDisabled(toolId: String, capability: String) {
        if (capability == "storage") awaitRuntimeStandardStorageIdle(toolId)
        if (capability == "storage.secure") {
            check(clearRuntimeSecureStorage(toolId, repositories.keyValues)) { "Secure storage cleanup failed" }
        }
        if (capability == "network") networkRevocationCleanup.clear(toolId)
        delegate.onCapabilityDisabled(toolId, capability)
        runtimeSessions.onCapabilityDisabled(toolId, capability)
    }

    override suspend fun reconcile() = coordinator.reconcile()

    override fun createHandlers(runtime: PreparedToolRuntime): RuntimeServiceHandlers = RuntimeServiceHandlers(
        network = RuntimeNetworkGateway(
            network, runtime.installedManifest.network,
            validateNetworkAccess = {
                // Runs before every request and every stream chunk; served from the grant snapshot.
                if (networkGrantState.installedVersionCode(runtime.toolId) != runtime.versionCode ||
                    !networkGrantState.isGranted(runtime.toolId, io.toolbox.tool.api.ToolBoxCapabilityId.NETWORK)
                ) {
                    throw RuntimeHandlerException(RuntimeRpcErrorCode.PERMISSION_DENIED, "工具版本或网络权限已变更。")
                }
            },
            toolId = runtime.toolId,
            origin = runtime.origin,
        ),
        notifications = object : RuntimeNotificationHandler {
            override suspend fun post(notificationId: String, title: String, body: String) {
                when (val result = notifications.postOrUpdate(runtime.toolId, notificationId, title, body)) {
                    io.toolbox.host.background.NotificationResult.Posted -> Unit
                    is io.toolbox.host.background.NotificationResult.Rejected -> throw RuntimeHandlerException(
                        result.errorCode.toRuntimeErrorCode(),
                        "通知未能发送。",
                    )
                }
            }

            override suspend fun cancel(notificationId: String) {
                notifications.cancel(runtime.toolId, notificationId)
            }

            override suspend fun update(notificationId: String, title: String, body: String) {
                when (val result = notifications.postOrUpdate(runtime.toolId, notificationId, title, body)) {
                    io.toolbox.host.background.NotificationResult.Posted -> Unit
                    is io.toolbox.host.background.NotificationResult.Rejected -> throw RuntimeHandlerException(
                        result.errorCode.toRuntimeErrorCode(),
                        "通知未能更新。",
                    )
                }
            }

            override suspend fun startLive(request: RuntimeLiveNotificationRequest): RuntimeLiveNotificationResult {
                return runtimeSessions.startLiveNotification(runtime.toolId, runtime.versionCode, request)
            }

            override suspend fun updateLive(request: RuntimeLiveNotificationRequest): RuntimeLiveNotificationResult {
                return runtimeSessions.updateLiveNotification(runtime.toolId, runtime.versionCode, request)
            }

            override suspend fun endLive(sessionId: String) {
                runtimeSessions.endLiveNotification(runtime.toolId, runtime.versionCode, sessionId)
            }
        },
        background = RuntimeBackgroundTaskAdapter(runtime, coordinator),
    )
}

internal fun createBackgroundWorkerDependencies(
    context: Context,
    repositories: CoreDataRepositories,
) = io.toolbox.host.background.BackgroundWorkerDependencies(
    repositories = repositories,
    authorization = createBackgroundAuthorization(context, repositories),
    networkProxy = ToolNetworkProxy(allowHttp = io.toolbox.host.settings.HttpAccess(context)::enabled),
    notifications = AndroidNotificationGateway(context),
)

private fun createBackgroundAuthorization(
    context: Context,
    repositories: CoreDataRepositories,
): BackgroundAuthorization = RepositoryBackgroundAuthorization(
    repositories = repositories,
    manifestResolver = ActiveBundleBackgroundManifestResolver(context, repositories.catalog),
    notificationPermission = BackgroundNotificationPermissionChecker {
        context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
    },
)

private class ActiveBundleBackgroundManifestResolver(
    context: Context,
    private val catalog: CatalogRepository,
) : BackgroundManifestPolicyResolver {
    private val preparer = ToolRuntimePreparer(context.applicationContext.filesDir, BuildConfig.VERSION_NAME)

    override suspend fun resolve(toolId: String, versionCode: Int): BackgroundManifestPolicy? = withContext(Dispatchers.IO) {
        val installed = catalog.observeTool(toolId).first() ?: return@withContext null
        if (installed.currentVersion.versionCode != versionCode) return@withContext null
        val runtime = (preparer.prepare(toolId, installed) as? io.toolbox.tool.runtime.RuntimePreparationResult.Prepared)
            ?.runtime
            ?: return@withContext null
        val manifest = runtime.installedManifest
        val network = manifest.network
        BackgroundManifestPolicy(
            toolId = manifest.id,
            versionCode = manifest.versionCode,
            declaredCapabilities = manifest.permissions,
            networkTimeoutMillis = network?.timeoutMs?.toLong() ?: 0L,
            maxNetworkResponseBytes = network?.maxResponseBytes,
        )
    }
}

private class RuntimeBackgroundTaskAdapter(
    private val runtime: PreparedToolRuntime,
    private val coordinator: BackgroundTaskCoordinator,
) : RuntimeBackgroundTaskHandler {
    override suspend fun enqueue(spec: RuntimeBackgroundTaskSpec): String =
        create(spec, intervalMinutes = null)

    override suspend fun schedulePeriodic(spec: RuntimeBackgroundTaskSpec, intervalMinutes: Long): String =
        create(spec, intervalMinutes)

    override suspend fun list(): List<RuntimeBackgroundTaskSummary> =
        coordinator.tasks(runtime.toolId).first().map { task ->
            RuntimeBackgroundTaskSummary(
                taskId = task.taskId,
                key = task.key,
                state = task.state.toRuntimeState(),
                periodic = task.periodic,
                nextRunAt = task.nextRunAt,
            )
        }

    override suspend fun getResult(taskId: String): RuntimeBackgroundTaskRunResult? {
        val task = coordinator.tasks(runtime.toolId).first().firstOrNull { it.taskId == taskId } ?: return null
        val result = coordinator.result(taskId).first() ?: return null
        return result.toRuntimeResult(task)
    }

    override suspend fun cancel(taskId: String): Boolean = when (val result = coordinator.cancel(runtime.toolId, taskId)) {
        BackgroundCancellationResult.Cancelled -> true
        is BackgroundCancellationResult.AlreadyFinished -> result.wasCancelled
        is BackgroundCancellationResult.Failed -> throw RuntimeHandlerException(
            RuntimeRpcErrorCode.INTERNAL_ERROR, "后台任务未能取消，请重试。",
        )
    }

    private suspend fun create(spec: RuntimeBackgroundTaskSpec, intervalMinutes: Long?): String {
        validateSupportedSchedule(spec)
        val request = when (val operation = spec.operation) {
            is RuntimeBackgroundTaskOperation.HttpGet -> BackgroundTaskRequest.HttpGet(
                key = spec.key,
                url = operation.url,
            )

            is RuntimeBackgroundTaskOperation.Notify -> BackgroundTaskRequest.Notify(
                key = spec.key,
                title = operation.title,
                body = operation.body,
            )
        }
        val result = if (intervalMinutes == null) {
            coordinator.enqueue(runtime.toolId, runtime.versionCode, request)
        } else {
            coordinator.schedulePeriodic(runtime.toolId, runtime.versionCode, request, intervalMinutes)
        }
        return when (result) {
            is EnqueueResult.Enqueued -> result.taskId
            is EnqueueResult.Rejected -> throw backgroundTaskFailure(result.errorCode, "后台任务无法创建。")
        }
    }

    private fun validateSupportedSchedule(spec: RuntimeBackgroundTaskSpec) {
        val constraints = spec.constraints ?: return
        if (constraints.network == io.toolbox.tool.runtime.RuntimeNetworkConstraint.NONE &&
            spec.operation is RuntimeBackgroundTaskOperation.HttpGet
        ) {
            throw RuntimeHandlerException(RuntimeRpcErrorCode.UNSUPPORTED, "网络任务需要网络连接")
        }
    }
}

private fun TaskState.toRuntimeState(): RuntimeBackgroundTaskState = when (this) {
    TaskState.QUEUED -> RuntimeBackgroundTaskState.QUEUED
    TaskState.RUNNING -> RuntimeBackgroundTaskState.RUNNING
    TaskState.COMPLETED -> RuntimeBackgroundTaskState.COMPLETED
    TaskState.CANCELLED -> RuntimeBackgroundTaskState.CANCELLED
}

private fun TaskRunResult.toRuntimeResult(
    task: io.toolbox.core.data.BackgroundTask,
): RuntimeBackgroundTaskRunResult {
    val payload = payloadJson?.let { encoded ->
        runCatching { JSONTokener(encoded).nextValue() as? JSONObject }.getOrNull()
    }
    val httpPayload = payload?.takeIf { task.operation == io.toolbox.core.data.BackgroundOperation.HTTP_GET }
    val body = httpPayload?.optString("body")?.takeIf { it.isNotEmpty() }
    return RuntimeBackgroundTaskRunResult(
        taskId = taskId,
        outcome = when (outcome) {
            RunOutcome.SUCCEEDED -> RuntimeBackgroundRunOutcome.SUCCEEDED
            RunOutcome.FAILED -> RuntimeBackgroundRunOutcome.FAILED
            RunOutcome.CANCELLED -> RuntimeBackgroundRunOutcome.CANCELLED
        },
        completedAt = completedAt,
        status = httpPayload?.optInt("statusCode")?.takeIf { it > 0 } ?: backgroundHttpStatus(errorCode),
        body = body,
        // Results stored by older hosts have no encoding; leave it absent rather than guess.
        bodyEncoding = body?.let {
            when (httpPayload?.optString("bodyEncoding")) {
                "text" -> io.toolbox.tool.runtime.RuntimeNetworkBodyEncoding.TEXT
                "base64" -> io.toolbox.tool.runtime.RuntimeNetworkBodyEncoding.BASE64
                else -> null
            }
        },
        error = errorCode?.let { code ->
            val failure = backgroundTaskFailure(code, "后台任务未成功完成。")
            RuntimeBackgroundTaskError(failure.errorCode, failure.message)
        },
    )
}

private fun String.toRuntimeErrorCode(): RuntimeRpcErrorCode = when {
    this == "CANCELLED" -> RuntimeRpcErrorCode.CANCELLED
    this == "NOT_FOUND" -> RuntimeRpcErrorCode.NOT_FOUND
    startsWith("DUPLICATE") -> RuntimeRpcErrorCode.DUPLICATE_TASK
    startsWith("NETWORK") || startsWith("HTTP_") || this == "REDIRECTS_DISABLED" -> RuntimeRpcErrorCode.NETWORK_BLOCKED
    this == "SYSTEM_PERMISSION_DENIED" -> RuntimeRpcErrorCode.SYSTEM_PERMISSION_DENIED
    this == "INVALID_INPUT" || this == "INVALID_NOTIFICATION" || this == "INTERVAL_TOO_SHORT" ->
        RuntimeRpcErrorCode.INVALID_REQUEST
    this == "TASK_QUOTA_EXCEEDED" || this == "PERIODIC_TASK_QUOTA_EXCEEDED" ->
        RuntimeRpcErrorCode.QUOTA_EXCEEDED
    this == "BACKGROUND_NOT_ALLOWED" || this == "NOTIFICATIONS_NOT_ALLOWED" ->
        RuntimeRpcErrorCode.PERMISSION_DENIED
    else -> RuntimeRpcErrorCode.INTERNAL_ERROR
}
