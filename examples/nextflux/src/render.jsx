import "./i18n";
import "./ui/v2.css";
import { createRoot } from "react-dom/client";
import { initTheme } from "@/stores/themeStore.js";
import { effectivePerformanceMode, effectivePerformanceTier, settingsState } from "@/stores/settingsStore.js";
import { isModalOpen } from "@/stores/modalStore.js";
import { imageGalleryActive } from "@/stores/articlesStore.js";
import { setImageCachePerformanceTier } from "@/toolbox/media.js";
import { installOverlayJanitor } from "@/toolbox/overlayJanitor.js";
import { installSystemBack } from "@/toolbox/systemBack.js";
import { installNotificationOpen, restoreFeedNotifications } from "@/toolbox/feed-notifications.js";
import { installLiquidGlass, setLiquidGlassEnabled } from "@/ui/liquid-glass.js";
import App from "./App.jsx";

// 1. Apply theme & performance/motion attributes before first paint.
initTheme();

function applyPerformanceTier(tier) {
  const root = document.documentElement;
  if (tier && tier !== "full") root.dataset.nfPerfTier = tier;
  else delete root.dataset.nfPerfTier;
  const lowPower = tier === "light" || tier === "extreme";
  if (lowPower) root.dataset.nfPerf = "true";
  else delete root.dataset.nfPerf;
  setLiquidGlassEnabled(tier === "full");
  setImageCachePerformanceTier(tier);
}

function applyReducedMotion() {
  const root = document.documentElement;
  const reduced = Boolean(settingsState.get().reduceMotion) || effectivePerformanceMode.get();
  if (reduced) root.dataset.reduceMotion = "true";
  else delete root.dataset.reduceMotion;
}

{
  const initialTier = effectivePerformanceTier.get();
  if (initialTier && initialTier !== "full") document.documentElement.dataset.nfPerfTier = initialTier;
  if (initialTier === "light" || initialTier === "extreme") document.documentElement.dataset.nfPerf = "true";
  applyReducedMotion();
}

// 2. Install Liquid Glass SVG lens refraction, system back, janitor, and feed notifications.
installLiquidGlass();
applyPerformanceTier(effectivePerformanceTier.get());
effectivePerformanceTier.listen((tier) => {
  applyPerformanceTier(tier);
  applyReducedMotion();
});
settingsState.listen(applyReducedMotion);

installSystemBack();
installOverlayJanitor({ isOverlayExpected: () => isModalOpen.get() || imageGalleryActive.get() });
installNotificationOpen((path) => {
  if (!path) return;
  const normalized = path.startsWith("/") ? path : `/${path}`;
  window.location.hash = `#${normalized}`;
});
void restoreFeedNotifications().catch(() => {});

// 3. Mount v2.3 application and dismiss boot splash.
createRoot(document.getElementById("root")).render(<App />);
document.getElementById("splash-screen")?.remove();
