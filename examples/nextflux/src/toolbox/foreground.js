import { atom } from "nanostores";

export const runtimeForeground = atom(false);
export const runtimeClosing = atom(false);
export const hostPerformanceMode = atom(false);
export const hostPerformanceTier = atom("full");

export const batteryPerformanceTier = atom("full");

function updateBatteryTier(battery) {
  if (!battery) return;
  const level = Number(battery.level);
  const charging = Boolean(battery.charging);
  batteryPerformanceTier.set(
    charging || !Number.isFinite(level)
      ? "full"
      : level <= 0.12
        ? "light"
        : level <= 0.20 ? "frosted" : "full"
  );
}

if (typeof navigator !== "undefined" && typeof navigator.getBattery === "function") {
  try {
    navigator.getBattery().then((battery) => {
      updateBatteryTier(battery);
      battery.addEventListener?.("levelchange", () => updateBatteryTier(battery));
      battery.addEventListener?.("chargingchange", () => updateBatteryTier(battery));
    }).catch(() => {});
  } catch { /* optional host capability */ }
}
