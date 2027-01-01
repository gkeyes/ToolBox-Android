import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeSettings,
  feedAutoFullTextEnabled,
  normalizeFeedAutoFullText,
} from "../src/stores/settingsStore.js";

test("feedAutoFullText defaults to an empty map", () => {
  assert.deepEqual(decodeSettings("{}").feedAutoFullText, {});
});

test("decodeSettings keeps only explicit true per-feed entries", () => {
  const decoded = decodeSettings(JSON.stringify({
    feedAutoFullText: { "5": true, "6": false, "7": "yes", "": true, "8": 1 },
  }));
  assert.deepEqual(decoded.feedAutoFullText, { "5": true });
});

test("decodeSettings survives damaged feedAutoFullText shapes", () => {
  assert.deepEqual(decodeSettings(JSON.stringify({ feedAutoFullText: [1, 2] })).feedAutoFullText, {});
  assert.deepEqual(decodeSettings(JSON.stringify({ feedAutoFullText: "x" })).feedAutoFullText, {});
  assert.deepEqual(decodeSettings(JSON.stringify({ feedAutoFullText: null })).feedAutoFullText, {});
});

test("normalizeFeedAutoFullText rejects non-objects and non-true values", () => {
  assert.deepEqual(normalizeFeedAutoFullText(null), {});
  assert.deepEqual(normalizeFeedAutoFullText(undefined), {});
  assert.deepEqual(normalizeFeedAutoFullText("5"), {});
  assert.deepEqual(normalizeFeedAutoFullText({ a: true, b: false }), { a: true });
});

test("feedAutoFullTextEnabled matches numeric and string feed ids", () => {
  const settings = { feedAutoFullText: { "12": true } };
  assert.equal(feedAutoFullTextEnabled(settings, 12), true);
  assert.equal(feedAutoFullTextEnabled(settings, "12"), true);
  assert.equal(feedAutoFullTextEnabled(settings, 13), false);
  assert.equal(feedAutoFullTextEnabled(settings, null), false);
  assert.equal(feedAutoFullTextEnabled(null, 12), false);
  assert.equal(feedAutoFullTextEnabled(undefined, 12), false);
});
