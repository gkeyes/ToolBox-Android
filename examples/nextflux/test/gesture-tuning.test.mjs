import test from "node:test";
import assert from "node:assert/strict";
import {
  GESTURE_DEFAULTS,
  normalizeGestureAdaptive,
  normalizeGestureEdgeZone,
  normalizeGestureSensitivity,
  resolveGestureTuning,
} from "../src/toolbox/gesture-tuning.mjs";
import {
  adaptiveFactorFor,
  clearGestureStats,
  normalizeGestureStats,
  recordGestureCommit,
} from "../src/toolbox/gesture-adaptive.mjs";
import { decodeSettings } from "../src/stores/settingsStore.js";

test("gesture settings normalization clamps and snaps", () => {
  assert.equal(normalizeGestureSensitivity(undefined), 1);
  assert.equal(normalizeGestureSensitivity(0.1), 0.6);
  assert.equal(normalizeGestureSensitivity(5), 1.6);
  assert.equal(normalizeGestureSensitivity(1.234), 1.25);
  assert.equal(normalizeGestureSensitivity("bad"), 1);
  assert.equal(normalizeGestureEdgeZone(0), 20);
  assert.equal(normalizeGestureEdgeZone(999), 72);
  assert.equal(normalizeGestureEdgeZone(42.4), 42);
  assert.equal(normalizeGestureEdgeZone(undefined), GESTURE_DEFAULTS.gestureEdgeZone);
  assert.equal(normalizeGestureAdaptive(false), false);
  assert.equal(normalizeGestureAdaptive(true), true);
  assert.equal(normalizeGestureAdaptive("no"), true);
});

test("default tuning reproduces the pre-setting thresholds", () => {
  const tuning = resolveGestureTuning({});
  assert.equal(tuning.sensitivity, 1);
  assert.equal(tuning.edgeZone, 36);
  assert.equal(tuning.axisLockPx, 8);
  assert.equal(tuning.swipeBackCommitPx(390), 117);
  assert.equal(tuning.edgeMinPx(true), 24);
  assert.equal(tuning.edgeMinPx(false), 44);
  assert.equal(tuning.fastFlickPx, 28);
  assert.equal(tuning.backFlickVelocity, 0.6);
  assert.equal(tuning.edgeFlickVelocity, 0.55);
  assert.equal(tuning.sheetDismissThreshold(400), 108);
  assert.equal(tuning.sheetDismissThreshold(200), 64);
  assert.equal(tuning.sidebarDismissThreshold(300), 90);
  assert.equal(tuning.sidebarDismissThreshold(500), 108);
});

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} != ${expected}`);

test("sensitivity scales distances up and flick velocity down", () => {
  const fast = resolveGestureTuning({ gestureSensitivity: 0.6 });
  near(fast.swipeBackCommitPx(390), 70.2);
  near(fast.edgeMinPx(true), 14.4);
  near(fast.fastFlickPx, 16.8);
  near(fast.backFlickVelocity, 1);
  near(fast.edgeFlickVelocity, 0.55 / 0.6);

  const strict = resolveGestureTuning({ gestureSensitivity: 1.6 });
  near(strict.swipeBackCommitPx(390), 187.2);
  near(strict.sheetDismissThreshold(400), 172.8);
  near(strict.backFlickVelocity, 0.375);
});

test("adaptive factor multiplies distances but never velocity", () => {
  const tuned = resolveGestureTuning({ gestureSensitivity: 1 }, 1.2);
  assert.equal(tuned.adaptiveFactor, 1.2);
  assert.ok(Math.abs(tuned.swipeBackCommitPx(390) - 140.4) < 1e-9);
  assert.ok(Math.abs(tuned.backFlickVelocity - 0.6) < 1e-9);
  assert.equal(resolveGestureTuning({}, 9).adaptiveFactor, 1.2);
  assert.equal(resolveGestureTuning({}, 0.1).adaptiveFactor, 0.8);
});

test("bottom pull mark-all threshold scales with sensitivity", () => {
  assert.equal(resolveGestureTuning({}).bottomPullMarkAllPx(), 56);
  assert.ok(Math.abs(resolveGestureTuning({ gestureSensitivity: 1.6 }).bottomPullMarkAllPx() - 89.6) < 1e-9);
  assert.ok(Math.abs(resolveGestureTuning({ gestureSensitivity: 0.6 }, 1.2).bottomPullMarkAllPx() - 40.32) < 1e-9);
});

test("adaptive learning needs five samples and targets 70% of median commit", () => {
  assert.equal(adaptiveFactorFor({}, "swipeBack"), 1);
  let stats = clearGestureStats();
  for (let i = 0; i < 4; i += 1) stats = recordGestureCommit(stats, "swipeBack", { ratio: 2 });
  assert.equal(adaptiveFactorFor(stats, "swipeBack"), 1, "below minimum sample count");

  stats = recordGestureCommit(stats, "swipeBack", { ratio: 2 });
  assert.equal(adaptiveFactorFor(stats, "swipeBack"), 1.2, "0.7*2 clamped to +20%");

  let tight = clearGestureStats();
  for (let i = 0; i < 5; i += 1) tight = recordGestureCommit(tight, "sheetDismiss", { ratio: 1 });
  assert.equal(adaptiveFactorFor(tight, "sheetDismiss"), 0.8, "0.7*1 clamped to -20%");
  assert.equal(adaptiveFactorFor(tight, "swipeBack"), 1, "surfaces learn independently");
});

test("recordGestureCommit keeps a ring of 40 and ignores bad input", () => {
  let stats = {};
  for (let i = 0; i < 50; i += 1) {
    stats = recordGestureCommit(stats, "swipeBack", { ratio: 1 + i / 10, velocity: i });
  }
  assert.equal(stats.swipeBack.length, 40);
  assert.equal(stats.swipeBack[0].ratio, 2, "oldest ten dropped");
  assert.equal(stats.swipeBack[39].ratio, 5, "ratio clamp keeps statistics usable");
  const same = recordGestureCommit(stats, "swipeBack", { ratio: Number.NaN });
  assert.deepEqual(same, normalizeGestureStats(stats));
  assert.deepEqual(recordGestureCommit(stats, "unknown", { ratio: 1 }), normalizeGestureStats(stats));
});

test("damaged gesture stats storage self-heals", () => {
  assert.deepEqual(normalizeGestureStats("nope"), { swipeBack: [], edgeOpen: [], sheetDismiss: [], sidebarClose: [] });
  const cleaned = normalizeGestureStats({
    swipeBack: [{ ratio: -1 }, { ratio: "x" }, { ratio: 1.5, velocity: -3 }, { ratio: 0.7 }],
    sheetDismiss: "bad",
  });
  assert.deepEqual(cleaned.swipeBack, [
    { ratio: 1.5, velocity: 0 },
    { ratio: 0.7, velocity: 0 },
  ]);
  assert.deepEqual(cleaned.sheetDismiss, []);
});

test("decodeSettings defaults gesture fields and sanitizes stored values", () => {
  const defaults = decodeSettings("{}");
  assert.equal(defaults.gestureSensitivity, 1);
  assert.equal(defaults.gestureEdgeZone, 36);
  assert.equal(defaults.gestureAdaptive, true);
  assert.deepEqual(defaults.gestureStats, { swipeBack: [], edgeOpen: [], sheetDismiss: [], sidebarClose: [] });

  const stored = decodeSettings(JSON.stringify({
    gestureSensitivity: 9,
    gestureEdgeZone: 1,
    gestureAdaptive: false,
    gestureStats: { edgeOpen: [{ ratio: 2, velocity: 0.5 }, { ratio: "bad" }] },
  }));
  assert.equal(stored.gestureSensitivity, 1.6);
  assert.equal(stored.gestureEdgeZone, 20);
  assert.equal(stored.gestureAdaptive, false);
  assert.deepEqual(stored.gestureStats.edgeOpen, [{ ratio: 2, velocity: 0.5 }]);
});
