import test from "node:test";
import assert from "node:assert/strict";
import { newAiProfile } from "../src/toolbox/ai-profiles.mjs";
import { initializePreferences, flushPreferences, getPreference } from "../src/toolbox/preferences.js";
import { settingsState, updateSettings, decodeSettings } from "../src/stores/settingsStore.js";

test("reload trusts encrypted limits and does not extend consent to longer Today previews", async () => {
  // Use a complete settings snapshot so the only upgrade changes are the
  // new fields. Mounting it must not cause either kind of storage write.
  settingsState.set(decodeSettings("{}"));
  const ordinary = { ...JSON.parse(getPreference("settings")), autoTodayMerge: true,
    aiModelContext: 1, aiModelOutput: 2, aiOutputLimit: "max" };
  const profile = { ...newAiProfile("saved"), aiModel: "saved-model", aiModelContext: 4194304,
    aiModelOutput: 393216, aiOutputLimit: "12345", aiContextWindow: "4000123" };
  const encrypted = { version: 1, activeId: profile.id, profiles: [profile] };
  const writes = [];
  await initializePreferences({ storage: {
    async get() { return { settings: JSON.stringify(ordinary) }; },
    async set(key, snapshot) { writes.push(JSON.parse(snapshot.settings)); },
    secure: {
      async get(key) { return key === "nextflux.ai-profiles.v1" ? structuredClone(encrypted) : null; },
      async set() { writes.push("unexpected secure write"); },
      async remove() { writes.push("unexpected secure deletion"); },
    },
  } });
  const release = settingsState.listen(() => {});
  try {
    await flushPreferences();
    assert.deepEqual(writes, []);
    const settings = settingsState.get();
    assert.equal(settings.autoTodayMerge, false);
    assert.equal(settings.aiModel, profile.aiModel);
    assert.equal(settings.aiContextWindow, profile.aiContextWindow);
    assert.equal(settings.aiOutputLimit, profile.aiOutputLimit);
    assert.equal(settings.aiModelContext, profile.aiModelContext);
    assert.equal(settings.aiModelOutput, profile.aiModelOutput);
    for (const autoTodayMergeChars of [undefined, 160, "300", 301]) {
      assert.equal(decodeSettings(JSON.stringify({ autoTodayMerge: true, autoTodayMergeChars })).autoTodayMerge, false);
    }
    await updateSettings({ autoTodayMerge: true });
    assert.equal(writes.length, 1);
    assert.equal(writes[0].autoTodayMerge, true);
    assert.equal(writes[0].autoTodayMergeChars, 300);
    assert.equal(decodeSettings(JSON.stringify(writes[0])).autoTodayMerge, true);
    await updateSettings({ fontSize: 22 });
    assert.equal(decodeSettings(JSON.stringify(writes[1])).autoTodayMerge, true);
    await updateSettings({ autoTodayMerge: false });
    assert.equal(Object.hasOwn(writes[2], "autoTodayMerge"), false);
    assert.equal(Object.hasOwn(writes[2], "autoTodayMergeChars"), false);
    assert.doesNotMatch(JSON.stringify(writes), /aiModelContext|aiModelOutput|aiOutputLimit|aiProfileRecord|aiApiKey/);
  } finally { release(); }
});
