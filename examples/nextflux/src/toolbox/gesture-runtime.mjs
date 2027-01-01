// Runtime bridge between persisted gesture settings and the pure tuning/
// learning helpers. Only explicit successful commits are recorded; dragging
// never writes to the settings store.
import { settingsState, updateGestureStats } from "../stores/settingsStore.js";
import { resolveGestureTuning } from "./gesture-tuning.mjs";
import { adaptiveFactorFor, recordGestureCommit } from "./gesture-adaptive.mjs";

export function resolveSurfaceTuning(surface, settings = settingsState.get()) {
  const factor = settings?.gestureAdaptive === false
    ? 1
    : adaptiveFactorFor(settings?.gestureStats, surface);
  return resolveGestureTuning(settings, factor);
}

export function ratioForThreshold(distance, threshold) {
  const nominal = Number(threshold);
  if (!Number.isFinite(nominal) || nominal <= 0) return 0;
  return Math.max(0, Number(distance) || 0) / nominal;
}

export function recordSurfaceCommit(surface, { ratio, velocity }) {
  const settings = settingsState.get();
  if (settings?.gestureAdaptive === false) return false;
  const next = recordGestureCommit(settings?.gestureStats, surface, { ratio, velocity });
  updateGestureStats(next);
  return true;
}
