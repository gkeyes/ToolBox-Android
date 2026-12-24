import { continuousSync, startContinuousSync, stopContinuousSync } from "@/toolbox/background.js";
import { toast } from "sonner";
import { useRef, useState } from "react";
import { settingsState, updateSettings } from "@/stores/settingsStore";
import { forceSync, isOnline, isSyncing, syncProgress } from "@/stores/syncStore.js";
import { flushPreferences } from "@/toolbox/preferences.js";
import { RECENT_CACHE_LIMITS, normalizeRecentCacheLimit } from "@/toolbox/recent-cache.mjs";
import {
  CircleCheck,
  CircleDot,
  ClockArrowDown,
  ClockArrowUp,
  CopyMinus,
  Download,
  Square,
  FolderOpen,
  RefreshCw,
  CalendarDays,
  ScanSearch,
  HardDriveDownload,
} from "lucide-react";
import { useStore } from "@nanostores/react";
import {
  ItemWrapper,
  MenuRow,
  SelItem,
  SwitchItem,
} from "@/components/ui/settingItem.jsx";
import { Button, Dropdown, Label } from "@heroui/react";
import Language from "@/components/Settings/components/Language.jsx";
import { useSettingFields } from "./useSettingFields.jsx";
import SettingIcon from "@/components/ui/SettingIcon";

function OfflineCacheSettings() {
  const { recentCacheLimit } = useStore(settingsState);
  const online = useStore(isOnline);
  const syncing = useStore(isSyncing);
  const progress = useStore(syncProgress);
  const operation = useRef(null);
  const [pending, setPending] = useState(null);
  const limit = normalizeRecentCacheLimit(recentCacheLimit);
  const options = [
    ...RECENT_CACHE_LIMITS.map((value) => ({ value: String(value), label: `${value} 条` })),
    { value: "0", label: "关闭额外缓存" },
  ];

  async function chooseLimit(values) {
    const value = String(values.currentKey ?? [...values][0]);
    if (operation.current || isSyncing.get() || value === String(limit) || !options.some((option) => option.value === value)) return;
    const previous = String(limit);
    operation.current = "saving";
    setPending("saving");
    try {
      await updateSettings({ recentCacheLimit: value });
    } catch {
      // Keep the visible selection tied to the last confirmed preference.
      await updateSettings({ recentCacheLimit: previous }).catch(() => {});
      toast.error("缓存设置保存失败，请重试。");
    } finally {
      operation.current = null;
      setPending(null);
    }
  }

  async function cacheNow() {
    if (operation.current || isSyncing.get() || !isOnline.get() || limit === 0) return;
    operation.current = "caching";
    setPending("caching");
    try {
      try { await flushPreferences(); }
      catch { toast.error("缓存设置未保存，请重选数量后重试。"); return; }
      const result = await forceSync();
      if (result?.outcome === "committed") toast.success("最近文章缓存已更新");
    } catch {
      // The sync action reports its own error; avoid a second toast for one failure.
    } finally {
      operation.current = null;
      setPending(null);
    }
  }

  return (
    <ItemWrapper
      title="离线缓存"
      footer="缓存最近收录的正文或摘要。未读和收藏额外保留，可能超出所选数量。只清理已读且未收藏的旧缓存，不删服务器文章。图片和音视频仍需联网。下次同步生效，也可立即缓存。关闭后恢复原同步方式。"
    >
      <MenuRow
        label="最近文章"
        icon={<SettingIcon variant="blue"><HardDriveDownload /></SettingIcon>}
        description={syncing ? "同步后可调整数量" : limit > 1000 ? "每次同步（含后台）都重新下载，数量越多越耗流量和空间。" : "每次同步自动更新"}
        value={options.find((option) => option.value === String(limit)).label}
        ariaLabel="最近文章缓存数量"
        selectedKeys={new Set([String(limit)])}
        disallowEmptySelection
        onSelectionChange={chooseLimit}
      >
        {options.map((option) => (
          <Dropdown.Item id={option.value} key={option.value} textValue={option.label} isDisabled={Boolean(pending) || syncing}>
            <Dropdown.ItemIndicator />
            <Label>{option.label}</Label>
          </Dropdown.Item>
        ))}
      </MenuRow>
      <Button
        variant="ghost"
        className="nf-set-row is-pressable nf-set-action nf-action"
        data-tone="accent"
        isDisabled={Boolean(pending) || syncing || !online || limit === 0}
        isPending={pending === "caching"}
        onPress={cacheNow}
      ><Download size={16} aria-hidden="true" />立即缓存</Button>
      {(pending === "saving" || syncing || !online) && (
        <p className="nf-set-footnote" role="status" aria-live="polite">
          {pending === "saving" ? "正在保存缓存设置…" : syncing ? progress || "正在缓存文章…" : "已离线。已缓存的正文仍可阅读，联网后可更新。"}
        </p>
      )}
    </ItemWrapper>
  );
}

export default function General() {
  const activeBackground = useStore(continuousSync);
  const [changingBackground, setChangingBackground] = useState(false);
  const { settings, field, t } = useSettingFields();
  const { sortDirection, duplicateMatch, hideDuplicateArticles } = settings;
  return (
    <>
      <Language />
      <ItemWrapper title={t("settings.general.sync")}>
        <SelItem
          {...field("syncInterval", "settings.general.syncInterval", RefreshCw, "default")}
          options={[
            { value: "0", label: t("settings.general.syncOff") },
            { value: "5", label: t("settings.general.sync5min") },
            { value: "15", label: t("settings.general.sync15min") },
            { value: "30", label: t("settings.general.sync30min") },
            { value: "60", label: t("settings.general.sync1hour") },
          ]}
        />
      </ItemWrapper>
      <div className="nf-set-group">
        <div className="ds-group-card">
          <Button
            variant="ghost"
            className="nf-set-row is-pressable nf-set-action nf-action"
            data-tone={activeBackground ? "danger" : "accent"}
            isPending={changingBackground}
            onPress={async () => {
              setChangingBackground(true);
              try { if (activeBackground) await stopContinuousSync(); else await startContinuousSync(); }
              catch (error) { toast.error(error.message || "后台同步操作失败，请重试。"); }
              finally { setChangingBackground(false); }
            }}
          >
            {activeBackground ? <Square size={16} aria-hidden="true" /> : <RefreshCw size={16} aria-hidden="true" />}
            {activeBackground ? "停止后台同步" : "离开页面后继续同步"}
          </Button>
        </div>
          <p className="nf-set-footnote">立即同步并显示常驻通知，可随时停止。设为「手动」时，后台仍每 15 分钟同步。</p>
      </div>
      <OfflineCacheSettings />
      <ItemWrapper title={t("settings.general.feeds")}>
        <SwitchItem
          {...field("defaultExpandCategory", "settings.general.defaultExpandCategory", FolderOpen, "blue")}
        />
      </ItemWrapper>
      <ItemWrapper title={t("settings.general.articleList")}>
        <SelItem
          {...field("sortDirection", "settings.general.sortItems", sortDirection === "desc" ? ClockArrowDown : ClockArrowUp, "blue")}
          options={[
            { value: "desc", label: t("settings.general.sortDesc") },
            { value: "asc", label: t("settings.general.sortAsc") },
          ]}
        />
        <SelItem
          {...field("sortField", "settings.general.sortField", CalendarDays, "blue")}
          options={[
            {
              value: "published_at",
              label: t("settings.general.sortByPublishDate"),
            },
            {
              value: "created_at",
              label: t("settings.general.sortByCreateDate"),
            },
          ]}
        />
        <SwitchItem
          label={t("settings.general.showUnreadByDefault")}
          description={t("settings.general.showUnreadByDefaultDescription")}
          icon={
            <SettingIcon variant="amber">
              <CircleDot className="p-1 fill-current" />
            </SettingIcon>
          }
          settingName="showUnreadByDefault"
          settingValue={settings.showUnreadByDefault}
        />
        <SwitchItem
          {...field("hideDuplicateArticles", "settings.general.hideDuplicateArticles", CopyMinus, "blue")}
          description={t(`settings.general.hideDuplicateArticlesDescription${{ title: "Title", url: "Url" }[duplicateMatch] ?? ""}`)}
        />
        {hideDuplicateArticles !== false && (
          <SelItem
            {...field("duplicateMatch", "settings.general.duplicateMatch", ScanSearch, "blue", duplicateMatch || "either")}
            options={[
              { value: "title", label: t("settings.general.duplicateMatchTitle") },
              { value: "url", label: t("settings.general.duplicateMatchUrl") },
              { value: "either", label: t("settings.general.duplicateMatchEither") },
            ]}
          />
        )}
        <SwitchItem
          {...field("markAsReadOnScroll", "settings.general.markAsReadOnScroll", CircleCheck, "red")}
        />
      </ItemWrapper>
    </>
  );
}
