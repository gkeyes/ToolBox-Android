import { useState } from "react";
import { useStore } from "@nanostores/react";
import { Switch } from "@heroui/react";
import {
  SyncIcon as RefreshCw,
} from "@/components/ui/icons.jsx";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import { settingsState } from "@/stores/settingsStore.js";
import {
  backgroundSyncHealth,
  continuousSync,
  startContinuousSync,
  stopContinuousSync,
} from "@/toolbox/background.js";
import { backgroundIntervalMs } from "@/toolbox/background-policy.mjs";

export default function SidebarBackgroundSync() {
  const { t, i18n } = useTranslation();
  const active = useStore(continuousSync);
  const health = useStore(backgroundSyncHealth);
  const { syncInterval } = useStore(settingsState);
  const [changing, setChanging] = useState(null);
  const minutes = Math.round(backgroundIntervalMs(syncInterval) / 60000);
  const labels = {
    syncing: "sidebar.backgroundSync.syncing",
    interrupted: "sidebar.backgroundSync.interrupted",
    error: "sidebar.backgroundSync.failed",
    deferred: "sidebar.backgroundSync.deferred",
  };
  const status = changing
    ? t(changing)
    : !active
      ? t("sidebar.backgroundSync.off")
      : t(labels[health.state] || "sidebar.backgroundSync.running", { minutes });

  const change = async (selected) => {
    if (changing || selected === active) return;
    setChanging(selected ? "sidebar.backgroundSync.starting" : "sidebar.backgroundSync.stopping");
    try {
      if (selected) await startContinuousSync();
      else await stopContinuousSync();
    } catch (error) {
      toast.error(error?.message || t("sidebar.backgroundSync.failed"));
    } finally {
      setChanging(null);
    }
  };

  return (
    <div className="sidebar-pref-wrap">
      <div className="sidebar-pref ds-row">
        <RefreshCw aria-hidden="true" className={"sidebar-pref-icon" + (health.state === "syncing" ? " animate-spin" : "")} />
        <div className="sidebar-pref-text min-w-0 flex-1">
          <div lang={i18n.resolvedLanguage} className="sidebar-pref-title line-clamp-3 break-words ds-body font-medium">{t("sidebar.backgroundSync.title")}</div>
          <div className="truncate ds-caption ds-tnum">{status}</div>
        </div>
        <Switch
          aria-label={t("sidebar.backgroundSync.title")}
          size="sm"
          isSelected={active}
          isDisabled={Boolean(changing)}
          onChange={change}
        >
          <Switch.Control className="rounded-full">
            <Switch.Thumb className="rounded-full" />
          </Switch.Control>
        </Switch>
      </div>
    </div>
  );
}
