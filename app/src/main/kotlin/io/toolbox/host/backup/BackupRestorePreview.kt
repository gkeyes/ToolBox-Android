package io.toolbox.host.backup

/** [keepInstalled]: the installed package stays and only the tool's data is restored. */
internal data class RestoreToolPlan(
    val id: String, val name: String, val incoming: String, val current: String?, val skipped: String? = null,
    val keepInstalled: Boolean = false,
    val details: RestoreToolDetails? = null,
)

/** Read-only projection of the inspection pass. No values, keys or task payloads reach the UI. */
internal data class RestoreToolDetails(
    val archivedVersion: String,
    val identityConflict: Boolean,
    val ordinaryRows: Int,
    val taskRows: Int,
    val secure: RestoreSecureEffect,
    val usesExternalFiles: Boolean,
)

internal enum class RestoreSecureEffect { Unchanged, Conditional, EncryptedOnly, ClearIfPresent, NotIncluded }

/** Mirrors prepareSecure. Permissions are checked after package installation, not during preview. */
internal fun restoreSecureEffect(
    skipped: Boolean,
    keepInstalled: Boolean,
    installed: Boolean,
    portable: Boolean,
    encrypted: Boolean,
    declaresSecure: Boolean,
): RestoreSecureEffect = when {
    skipped || keepInstalled -> RestoreSecureEffect.Unchanged
    portable && declaresSecure -> RestoreSecureEffect.Conditional
    portable -> RestoreSecureEffect.Unchanged
    encrypted -> RestoreSecureEffect.EncryptedOnly
    installed -> RestoreSecureEffect.ClearIfPresent
    else -> RestoreSecureEffect.NotIncluded
}

internal enum class RestoreAction(val label: String) {
    Replace("替换工具包和数据"),
    DataOnly("保留版本，仅恢复数据"),
    Add("新增安装"),
    Skip("跳过"),
}

internal val RestoreToolPlan.action: RestoreAction
    get() = when {
        skipped != null -> RestoreAction.Skip
        keepInstalled -> RestoreAction.DataOnly
        current == null -> RestoreAction.Add
        else -> RestoreAction.Replace
    }

internal val RestoreToolPlan.versionSummary: String
    get() = when (action) {
        RestoreAction.Add -> "安装 $incoming"
        RestoreAction.Replace -> "$current → $incoming"
        RestoreAction.DataOnly -> "保留本机 $current · 备份 ${details?.archivedVersion ?: incoming}"
        RestoreAction.Skip -> if (current == null) "不安装备份 ${details?.archivedVersion ?: incoming}"
            else "保留本机 $current · 不安装备份 ${details?.archivedVersion ?: incoming}"
    }

internal data class RestorePlanCounts(val recoverable: Int, val overwritten: Int, val skipped: Int)

internal fun restorePlanCounts(tools: List<RestoreToolPlan>): RestorePlanCounts = RestorePlanCounts(
    recoverable = tools.count { it.action != RestoreAction.Skip },
    overwritten = tools.count { it.action == RestoreAction.Replace },
    skipped = tools.count { it.action == RestoreAction.Skip },
)

/** Stable ordering within each group. A same-id match is not necessarily an overwrite. */
internal class RestoreChecklist(tools: List<RestoreToolPlan>) {
    val counts = restorePlanCounts(tools)
    val groups = tools.groupBy { it.action }.toSortedMap()
    val existing = tools.count { it.current != null }
    val identityConflicts = tools.count { it.action == RestoreAction.Skip && it.details?.identityConflict == true }
    val clears = tools.count { it.action == RestoreAction.Replace && it.details?.secure == RestoreSecureEffect.ClearIfPresent }
    val needsFileAccess = tools.count { it.action != RestoreAction.Skip && it.details?.usesExternalFiles == true }
}
