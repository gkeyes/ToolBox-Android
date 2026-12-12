package io.toolbox.host.backup

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BackupPresentationTest {
    @Test
    fun skippedConflictsAreNotCountedAsOverwrites() {
        val tools = listOf(
            RestoreToolPlan("new", "New", "2", null),
            RestoreToolPlan("update", "Update", "2", "1"),
            RestoreToolPlan("skip", "Skip", "2", "1", "不兼容"),
        )
        assertEquals(RestorePlanCounts(2, 1, 1), restorePlanCounts(tools))
    }

    @Test
    fun emptyArchiveStillHasAValidSettingsOnlySummary() {
        assertEquals(RestorePlanCounts(0, 0, 0), restorePlanCounts(emptyList()))
    }

    @Test
    fun allSkippedToolsDoNotPromiseAnyInstallOrOverwrite() {
        assertEquals(RestorePlanCounts(0, 0, 2), restorePlanCounts(listOf(
            RestoreToolPlan("a", "A", "2", "1", "跳过"),
            RestoreToolPlan("b", "B", "2", null, "跳过"),
        )))
    }

    @Test
    fun sortingDoesNotTurnSameIdOrDataOnlyPlansIntoPackageOverwrites() {
        val details = RestoreToolDetails("1.0", false, 12, 3, RestoreSecureEffect.Unchanged, false)
        val keep = RestoreToolPlan("kept", "Kept", "3.0", "3.0", keepInstalled = true, details = details)
        val skipped = RestoreToolPlan("skipped", "Skipped", "1.0", "2.0", "签名不一致",
            details = details.copy(identityConflict = true))
        val replaced = RestoreToolPlan("replace", "Replaced", "2.0", "1.0",
            details = details.copy(archivedVersion = "2.0", secure = RestoreSecureEffect.ClearIfPresent))
        val plan = RestoreChecklist(listOf(
            skipped, RestoreToolPlan("new", "New", "1", null), keep, replaced,
            RestoreToolPlan("new2", "New", "1", null),
        ))
        assertEquals(RestorePlanCounts(4, 1, 1), plan.counts)
        assertEquals(3, plan.existing)
        assertEquals(1, plan.identityConflicts)
        assertEquals(1, plan.clears)
        assertEquals(listOf("kept"), plan.groups.getValue(RestoreAction.DataOnly).map { it.id })
        assertEquals(listOf("new", "new2"), plan.groups.getValue(RestoreAction.Add).map { it.id })
        assertTrue(keep.versionSummary.contains("3.0") && keep.versionSummary.contains("1.0"))
        assertFalse(skipped.versionSummary.contains("→"))
        assertFalse(keep.versionSummary.contains("→"))
        assertEquals("1.0 → 2.0", replaced.versionSummary)
    }

    @Test
    fun securePreviewDistinguishesMissingEncryptedAndPortableRecords() {
        fun effect(
            installed: Boolean = true, portable: Boolean = false, encrypted: Boolean = false,
            declaresSecure: Boolean = true, keep: Boolean = false, skipped: Boolean = false,
        ) = restoreSecureEffect(skipped, keep, installed, portable, encrypted, declaresSecure)
        assertEquals(RestoreSecureEffect.Unchanged, effect(keep = true, portable = true))
        assertEquals(RestoreSecureEffect.Unchanged, effect(skipped = true))
        assertEquals(RestoreSecureEffect.Unchanged, effect(portable = true, declaresSecure = false))
        assertEquals(RestoreSecureEffect.Conditional, effect(portable = true, encrypted = true))
        assertEquals(RestoreSecureEffect.EncryptedOnly, effect(encrypted = true))
        assertEquals(RestoreSecureEffect.ClearIfPresent, effect())
        assertEquals(RestoreSecureEffect.NotIncluded, effect(installed = false))
    }

    @Test
    fun emptyAndSkippedPlansDoNotSuggestAnyDataOrSecurityChanges() {
        val details = RestoreToolDetails("1.0", false, 0, 0, RestoreSecureEffect.ClearIfPresent, true)
        val skipped = RestoreToolPlan("tool", "Test", "2.0", "1.0", "版本不兼容", keepInstalled = true, details = details)
        assertEquals(RestoreAction.Skip, skipped.action)
        val plan = RestoreChecklist(listOf(skipped))
        assertEquals(0, plan.needsFileAccess)
        assertEquals(0, plan.clears)
        assertEquals(0, plan.identityConflicts)
        assertEquals(0, plan.counts.recoverable)
        assertTrue(RestoreChecklist(emptyList()).groups.isEmpty())
    }

    @Test
    fun cancellingAnExportDoesNotTalkAboutRestore() {
        assertFalse(cancelledResult(exporting = true, running = false).message.contains("恢复"))
        assertFalse(cancelledResult(exporting = true, running = true).message.contains("恢复"))
        assertTrue(cancelledResult(exporting = false, running = false).message.contains("未执行恢复"))
        assertTrue(cancelledResult(exporting = false, running = true).message.contains("回滚"))
    }
}
