package io.toolbox.host.backup

import io.toolbox.core.data.*
import io.toolbox.tool.packagekit.backup.*
import io.toolbox.tool.packagekit.backup.BackupJson as J
import java.io.File
import java.io.InputStream
import java.security.MessageDigest

internal data class BackupExport(val file: File, val warnings: List<String>)
/** How a backed-up package may treat an installed tool with the same id. */
internal sealed interface RestoreIdentity {
    /** Not installed, the same signing key, or a byte-identical package: install as usual. */
    data object Replace : RestoreIdentity
    /** Unsigned installed tool, backup at the same or an older version: keep the installed code, restore data. */
    data object KeepInstalled : RestoreIdentity
    data class Skip(val reason: String) : RestoreIdentity
}

/**
 * A restore never swaps in code whose author cannot be shown to match the installed tool: a crafted
 * backup would otherwise inherit its grants and secure storage. A signed install keeps the update rule
 * (same key only); an unsigned install accepts only a byte-identical package and otherwise keeps its own code.
 * [installedKey] is null for an unsigned install; [installedKeyUnreadable] when its bundle could not be verified.
 */
internal fun restoreIdentity(
    installed: ToolVersion?,
    installedKey: String?,
    installedKeyUnreadable: Boolean,
    incomingKey: String?,
    incomingVersionCode: Int,
    incomingIntegrityHash: String?,
): RestoreIdentity = when {
    installed == null -> RestoreIdentity.Replace
    installedKeyUnreadable -> RestoreIdentity.Skip("包身份无法验证：本机已安装的工具包无法校验，已保留本机工具和数据")
    installedKey != null -> if (incomingKey == installedKey) RestoreIdentity.Replace
        else RestoreIdentity.Skip("签名与本机已安装版本不一致，已保留本机工具和数据")
    incomingVersionCode == installed.versionCode && incomingIntegrityHash == installed.integrityHash -> RestoreIdentity.Replace
    incomingVersionCode <= installed.versionCode -> RestoreIdentity.KeepInstalled
    else -> RestoreIdentity.Skip("包身份无法验证：备份中的版本较新，本机工具未签名，无法确认来自同一作者，已保留本机工具和数据")
}
internal data class RestorePreview(
    val prepared: PreparedBackup, val tools: List<RestoreToolPlan>,
    val currentVersions: Map<String, ToolVersion>, val runtimeIds: Set<String>, val activeTaskIds: Set<String>,
    val warnings: List<String>,
    val settingsChanges: List<String> = emptyList(),
    val settingsCompatible: Boolean = true,
) {
    val recoverable get() = tools.filter { it.skipped == null }
}
internal interface BackupOperations {
    val committed: Boolean
    suspend fun export(progress: (String, Int) -> Unit): BackupExport
    suspend fun inspect(input: InputStream, progress: (String, Int) -> Unit): RestorePreview
    suspend fun refresh(preview: RestorePreview): RestorePreview
    suspend fun restore(preview: RestorePreview, progress: (String, Int) -> Unit): List<String>
}

internal object BackupDataCodec {
    const val SECURE = "toolbox.runtime.v1.secure.values"
    const val SECURE_ROW_PREFIX = "toolbox.runtime.v2.secure.key."
    fun secureKey(key: String) = key == SECURE || key.startsWith("$SECURE.chunk.") || key.startsWith(SECURE_ROW_PREFIX)
    // Archive host control records but never turn imported data into executable runtime requests.
    fun hostControl(key: String) = key.startsWith("__toolbox.") || key.startsWith("toolbox.host.")
    fun keyFile(key: String) = MessageDigest.getInstance("SHA-256").digest(key.toByteArray())
        .joinToString("") { "%02x".format(it.toInt() and 255) } + ".json"
    fun settings(value: HostSettings): Map<String, Any?> = mapOf(
        "dataVersion" to 1, "theme" to value.theme.name, "themeStyle" to value.themeStyle.name,
        "backgroundEnabled" to value.backgroundEnabled, "reduceTransparency" to value.reduceTransparency,
        "performanceMode" to value.performanceMode, "performanceTier" to value.performanceTier.name,
        "catalogLayout" to J.parse(io.toolbox.core.data.settings.CatalogLayoutCodec.encode(value.catalogLayout).toByteArray()),
    )
    fun settings(old: HostSettings, data: Map<String, Any?>, warnings: MutableList<String>): HostSettings {
        if (J.int(data["dataVersion"]) != 1) {
            warnings += "宿主设置格式不兼容，保留当前设置；请升级 ToolBox 后再次恢复。"
            return old
        }
        BackupArchive.unknown(data, setOf("dataVersion", "theme", "themeStyle", "backgroundEnabled", "reduceTransparency", "performanceMode", "performanceTier", "catalogLayout"), warnings)
        fun <T : Enum<T>> enumValue(name: String, values: Array<T>, fallback: T): T {
            val raw = data[name] ?: return fallback
            val selected = values.firstOrNull { it.name == J.string(raw) }
            if (selected == null) warnings += "外观字段 $name 暂不支持，已保留本机值。"
            return selected ?: fallback
        }
        val restoredTier = when {
            "performanceTier" in data -> enumValue("performanceTier", PerformanceTier.entries.toTypedArray(), old.performanceTier)
            "performanceMode" in data -> if (J.bool(data["performanceMode"])) PerformanceTier.LIGHT else PerformanceTier.FULL
            else -> old.performanceTier
        }
        return old.copy(
            theme = enumValue("theme", ThemeMode.entries.toTypedArray(), old.theme),
            themeStyle = enumValue("themeStyle", ThemeStyle.entries.toTypedArray(), old.themeStyle),
            backgroundEnabled = data["backgroundEnabled"]?.let(J::bool) ?: old.backgroundEnabled,
            reduceTransparency = data["reduceTransparency"]?.let(J::bool) ?: old.reduceTransparency,
            performanceTier = restoredTier,
            catalogLayout = if ("catalogLayout" !in data) old.catalogLayout else try {
                io.toolbox.core.data.settings.CatalogLayoutCodec.decode(J.encode(data["catalogLayout"]))
            } catch (_: Exception) { throw BackupException("CATALOG_LAYOUT") },
        )
    }
    fun write(file: File, value: Any?) { requireNotNull(file.parentFile).mkdirs(); file.writeText(J.encode(value)) }
    fun requireSuccess(result: DataResult<*>) { if (result !is DataResult.Success) throw BackupException("DATA_WRITE") }
}

internal fun backupMessage(failure: Throwable): String = when ((failure as? BackupException)?.code) {
    "CHECKSUM", "INDEX", "CORRUPT", "PATH", "MISSING", "TOOLS" -> "归档损坏、校验不符或含非法条目。请重新导出完整备份，或选择另一份文件。"
    "LIMIT", "INSUFFICIENT_MEMORY", "INSUFFICIENT_STORAGE" -> "当前可用内存或存储空间不足。请释放资源后重试。"
    "CATALOG_LAYOUT" -> "备份中的收藏或分组数据损坏，或布局版本不受支持。请选择完整备份，或升级 ToolBox 后重试。"
    "VERSION", "FORMAT", "DATA_VERSION" -> "备份格式与当前版本不兼容。请升级 ToolBox，或使用兼容版本重新导出。"
    "PACKAGE_INSUFFICIENT_SPACE" -> "校验工具包时存储空间不足。请释放设备空间后重试。"
    "PACKAGE_INSUFFICIENT_RESOURCES" -> "校验工具包时系统可用内存不足。请关闭其他应用或稍后重试。"
    "PACKAGE_RESOURCE_CHECK_FAILED" -> "无法读取设备可用资源，尚未完成工具包校验。请稍后重试。"
    "PACKAGE_SOURCE_READ_FAILED", "PACKAGE_TEMPORARY_IO_FAILED" -> "工具包临时文件读写失败。请检查空间和访问权限后重试。"
    "PACKAGE_CLEANUP_FAILED" -> "工具包临时文件未能清理。请检查设备空间和访问权限后重试。"
    "PACKAGE" -> "工具包未通过现有安装校验，恢复已撤销。请检查原工具包后重新导出。"
    "PACKAGE_SIGNING_IDENTITY_CHANGED" -> "备份中的工具签名与本机已安装版本不一致，恢复已撤销。请重新检查后再恢复。"
    "PREVIEW_CHANGED" -> "本机工具或任务已变化，请重新核对下方覆盖清单。"
    "ROLLBACK" -> "回滚尚未完成，旧数据快照仍保留，已暂停工具与写入。请释放空间并重启 ToolBox；不要卸载或清除应用数据。"
    "DESTINATION_CLEANUP" -> "导出未完成，文件提供器也未能删除不完整文件。请在文件管理器中删除刚创建的文件，再选择本地存储重试。"
    "DESTINATION" -> "目标文件写入或复核失败。请检查空间与访问权限，重新选择本地位置。"
    else -> if ((failure as? BackupException)?.code?.startsWith("PACKAGE_") == true) {
        "工具包未通过现有安装校验。请检查原工具包后重新导出。"
    } else "操作未完成。请检查可用空间和文件权限后重试；恢复期间的改动已尝试回滚，已停止的工具需手动重新打开。"
}
