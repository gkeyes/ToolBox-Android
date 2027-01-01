// Pure gesture tuning shared by every gesture surface.
// Distances scale with the user's sensitivity and (optionally) adaptive factor;
// flick velocity scales inversely so "more sensitive" always means "easier".

export const GESTURE_DEFAULTS = {
  gestureSensitivity: 1,
  gestureEdgeZone: 36,
  gestureAdaptive: true,
};

export const SENSITIVITY_MIN = 0.6;
export const SENSITIVITY_MAX = 1.6;
export const SENSITIVITY_STEP = 0.05;
export const EDGE_ZONE_MIN = 20;
export const EDGE_ZONE_MAX = 72;

export const AXIS_LOCK_PX = 8;
export const SYSTEM_EDGE_PX = 10;
export const SWIPE_BACK_COMMIT_RATIO = 0.30;
export const EDGE_NEAR_MIN_PX = 24;
export const EDGE_FAR_MIN_PX = 44;
export const EDGE_FAST_PX = 28;
export const BACK_FLICK_VELOCITY = 0.6;
export const EDGE_FLICK_VELOCITY = 0.55;
export const SHEET_DISMISS_MAX_PX = 108;
export const SHEET_DISMISS_HEIGHT_RATIO = 0.32;
export const SIDEBAR_DISMISS_MAX_PX = 108;
export const SIDEBAR_DISMISS_WIDTH_RATIO = 0.30;
export const BOTTOM_PULL_MARK_ALL_PX = 56;
export const FALLBACK_WIDTH = 390;
export const ADAPTIVE_FACTOR_MIN = 0.8;
export const ADAPTIVE_FACTOR_MAX = 1.2;

export function normalizeGestureSensitivity(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return GESTURE_DEFAULTS.gestureSensitivity;
  const clamped = Math.min(SENSITIVITY_MAX, Math.max(SENSITIVITY_MIN, n));
  return Number((Math.round(clamped / SENSITIVITY_STEP) * SENSITIVITY_STEP).toFixed(2));
}

export function normalizeGestureEdgeZone(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return GESTURE_DEFAULTS.gestureEdgeZone;
  return Math.round(Math.min(EDGE_ZONE_MAX, Math.max(EDGE_ZONE_MIN, n)));
}

// Only an explicit `false` disables learning; damaged storage keeps the default.
export function normalizeGestureAdaptive(value) {
  return value === false ? false : GESTURE_DEFAULTS.gestureAdaptive;
}

export function normalizeAdaptiveFactor(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 1;
  return Math.min(ADAPTIVE_FACTOR_MAX, Math.max(ADAPTIVE_FACTOR_MIN, n));
}

export function resolveGestureTuning(settings, adaptiveFactor = 1) {
  const sensitivity = normalizeGestureSensitivity(settings?.gestureSensitivity);
  const edgeZone = normalizeGestureEdgeZone(settings?.gestureEdgeZone);
  const adaptive = normalizeGestureAdaptive(settings?.gestureAdaptive);
  const factor = normalizeAdaptiveFactor(adaptiveFactor);
  const scale = sensitivity * factor;
  return {
    sensitivity,
    edgeZone,
    adaptive,
    adaptiveFactor: factor,
    scale,
    axisLockPx: AXIS_LOCK_PX,
    systemEdgePx: SYSTEM_EDGE_PX,
    swipeBackCommitPx(width) {
      const w = Number.isFinite(width) && width > 0 ? width : FALLBACK_WIDTH;
      return w * SWIPE_BACK_COMMIT_RATIO * scale;
    },
    edgeMinPx(nearEdge) {
      return (nearEdge ? EDGE_NEAR_MIN_PX : EDGE_FAR_MIN_PX) * scale;
    },
    get fastFlickPx() {
      return EDGE_FAST_PX * scale;
    },
    get backFlickVelocity() {
      return BACK_FLICK_VELOCITY / sensitivity;
    },
    get edgeFlickVelocity() {
      return EDGE_FLICK_VELOCITY / sensitivity;
    },
    sheetDismissThreshold(height) {
      const base = Number.isFinite(height) && height > 0
        ? Math.min(SHEET_DISMISS_MAX_PX, height * SHEET_DISMISS_HEIGHT_RATIO)
        : SHEET_DISMISS_MAX_PX;
      return base * scale;
    },
    bottomPullMarkAllPx() {
      return BOTTOM_PULL_MARK_ALL_PX * scale;
    },
    sidebarDismissThreshold(width) {
      const base = Number.isFinite(width) && width > 0
        ? Math.min(SIDEBAR_DISMISS_MAX_PX, width * SIDEBAR_DISMISS_WIDTH_RATIO)
        : SIDEBAR_DISMISS_MAX_PX;
      return base * scale;
    },
  };
}
