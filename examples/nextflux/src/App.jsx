import { selectSettings } from "@/lib/selectSettings.mjs";
import { initializeBackground } from "@/toolbox/background.js";
import { Outlet } from "react-router";
import "./App.css";
import { useEffect, useState } from "react";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar.jsx";
import FeedListSidebar from "@/components/FeedList/FeedListSidebar.jsx";
import { authState } from "@/stores/authStore.js";
import { watchToday } from "@/stores/todayStore.js";
import { watchMerges } from "@/stores/todayMerge.js";
import { watchBacklog } from "@/stores/backlog.js";
import { startAutoSync, stopAutoSync } from "@/stores/syncStore.js";
import { effectivePerformanceMode, settingsState, sidebarWidthRem } from "@/stores/settingsStore.js";
import { useStore } from "@nanostores/react";
import AppModals from "@/components/AppModals.jsx";
import { useHotkeys } from "@/hooks/useHotkeys.js";
import { checkIntegrations } from "@/stores/basicInfoStore.js";
import { useZoom } from "@/hooks/useZoom.js";
import { useBorderRadius } from "@/hooks/useBorderRadius.js";
import FontLoader from "@/components/FontLoader.jsx";
import { useReducedMotionAttribute } from "@/design/motion.js";

const viewSettings = selectSettings(settingsState, ["syncInterval", "reduceMotion", "listWidthScale", "sidebarWidth"]);

// Router hooks re-render their caller on every route change; keep them in a
// leaf that renders nothing instead of in App, which owns the whole layout.
function Hotkeys() {
  useHotkeys();
  return null;
}

function App() {
  useEffect(watchToday, []);
  useEffect(watchMerges, []);
  useEffect(watchBacklog, []);
  const { syncInterval, reduceMotion, listWidthScale, sidebarWidth } = useStore(viewSettings);
  const perfMode = useStore(effectivePerformanceMode);
  const [backgroundReady, setBackgroundReady] = useState(false);
  useEffect(() => {
    let mounted = true;
    initializeBackground().then(
      () => { if (mounted) setBackgroundReady(true); },
      () => { if (mounted) setBackgroundReady(true); },
    );
    return () => { mounted = false; };
  }, []);
  useEffect(() => {
    if (!backgroundReady) return;
    // 检查认证状态并启动自动同步
    const auth = authState.get();
    if (auth.username) {
      startAutoSync();
      return stopAutoSync;
    }
  }, [syncInterval, backgroundReady]);
  // 检查第三方集成状态
  useEffect(() => {
    checkIntegrations();
  }, []);

  useZoom();
  useReducedMotionAttribute(reduceMotion || perfMode);
  useBorderRadius();
  return (
    <SidebarProvider style={{
      "--sidebar-width": `min(${sidebarWidthRem(sidebarWidth)}rem, 100vw - 600px)`,
      "--nf-list-width-scale": listWidthScale,
    }}>
      <Hotkeys />
      <FontLoader />
      <FeedListSidebar />
      <SidebarInset className="min-w-0">
        <Outlet />
      </SidebarInset>
      <AppModals />
    </SidebarProvider>
  );
}

export default App;
