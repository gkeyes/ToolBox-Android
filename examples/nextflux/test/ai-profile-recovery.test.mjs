import test from "node:test";
import assert from "node:assert/strict";
import { initializePreferences } from "../src/toolbox/preferences.js";
import { settingsState, updateSettings, commitAiProfiles } from "../src/stores/settingsStore.js";
import { profilesFromSettings } from "../src/toolbox/ai-profiles.mjs";

test("an unreadable encrypted profile version leaves the reader usable without overwriting the record or legacy key", async () => {
  const unreadable = { version: 99, profiles: [{ aiApiKey: "synthetic-future-secret" }] };
  const writes = [];
  await initializePreferences({ storage: {
    async get() { return { settings: JSON.stringify({ fontSize: 21, aiModel: "old" }) }; },
    async set(key, value) { writes.push({ key, value }); },
    secure: {
      async get(key) { return key === "nextflux.ai-profiles.v1" ? unreadable : key === "nextflux.ai-key.v1" ? "synthetic-legacy-key" : null; },
      async set(key, value) { writes.push({ key, value }); },
      async remove(key) { writes.push({ key }); },
    },
  } });
  const release = settingsState.listen(() => {});
  try {
    assert.equal(settingsState.get().fontSize, 21);
    assert.equal(settingsState.get().aiProfileUnavailable, true);
    assert.equal(settingsState.get().aiApiKey, "");
    const expected = profilesFromSettings(settingsState.get());
    await assert.rejects(commitAiProfiles(expected, expected), { code: "AI_PROFILE_UNREADABLE" });
    await updateSettings({ fontSize: 22 });
    assert.equal(settingsState.get().fontSize, 22);
    assert.ok(writes.length >= 1);
    assert.ok(writes.every(write => write.key === "nextflux.preferences.v1"));
    assert.equal(JSON.parse(writes.at(-1).value.settings).fontSize, 22);
    assert.doesNotMatch(JSON.stringify(writes), /synthetic-.*-secret|synthetic-legacy-key|aiProfileUnavailable/);
  } finally { release(); }
});
