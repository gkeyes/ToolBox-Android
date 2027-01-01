// Local-only gesture habit statistics. Every committed gesture records the
// achieved distance as a multiple of the current nominal threshold; the
// adaptive factor targets ~70% of the user's median commit distance, bounded
// to +-20% so learning can never make a gesture impossible or hair-trigger.
import { ADAPTIVE_FACTOR_MAX, ADAPTIVE_FACTOR_MIN } from "./gesture-tuning.mjs";

export const ADAPTIVE_SURFACES = ["swipeBack", "edgeOpen", "sheetDismiss", "sidebarClose"];
export const ADAPTIVE_MAX_SAMPLES = 40;
export const ADAPTIVE_MIN_SAMPLES = 5;
export const ADAPTIVE_TARGET_RATIO = 0.7;
const RATIO_MIN = 0.2;
const RATIO_MAX = 5;

const emptyStats = () => ({ swipeBack: [], edgeOpen: [], sheetDismiss: [], sidebarClose: [] });

const round = (n, digits = 3) => Number(n.toFixed(digits));

export function normalizeGestureStats(raw) {
  const out = emptyStats();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const surface of ADAPTIVE_SURFACES) {
    const list = raw[surface];
    if (!Array.isArray(list)) continue;
    out[surface] = list
      .filter((item) => item && typeof item === "object")
      .map((item) => {
        const ratio = Number(item.ratio);
        if (!Number.isFinite(ratio) || ratio <= 0) return null;
        const velocity = Number(item.velocity);
        return {
          ratio: round(Math.min(RATIO_MAX, Math.max(RATIO_MIN, ratio))),
          velocity: Number.isFinite(velocity) && velocity >= 0 ? round(velocity) : 0,
        };
      })
      .filter(Boolean)
      .slice(-ADAPTIVE_MAX_SAMPLES);
  }
  return out;
}

export function recordGestureCommit(stats, surface, sample) {
  const base = normalizeGestureStats(stats);
  if (!ADAPTIVE_SURFACES.includes(surface)) return base;
  const ratio = Number(sample?.ratio);
  if (!Number.isFinite(ratio) || ratio <= 0) return base;
  const velocity = Number(sample?.velocity);
  const entry = {
    ratio: round(Math.min(RATIO_MAX, Math.max(RATIO_MIN, ratio))),
    velocity: Number.isFinite(velocity) && velocity >= 0 ? round(velocity) : 0,
  };
  base[surface] = [...base[surface], entry].slice(-ADAPTIVE_MAX_SAMPLES);
  return base;
}

export function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function adaptiveFactorFor(stats, surface) {
  const list = normalizeGestureStats(stats)[surface] || [];
  if (list.length < ADAPTIVE_MIN_SAMPLES) return 1;
  const target = ADAPTIVE_TARGET_RATIO * median(list.map((item) => item.ratio));
  return round(Math.min(ADAPTIVE_FACTOR_MAX, Math.max(ADAPTIVE_FACTOR_MIN, target)), 3);
}

export function clearGestureStats() {
  return emptyStats();
}
