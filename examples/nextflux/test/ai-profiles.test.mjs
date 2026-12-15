import test from "node:test";
import assert from "node:assert/strict";
import { newAiProfile, profilesFromSettings, saveProfile, removeProfile, projectAiProfiles } from "../src/toolbox/ai-profiles.mjs";
import { initializePreferences, getPreference } from "../src/toolbox/preferences.js";
import { settingsState, commitAiProfiles, updateSettings } from "../src/stores/settingsStore.js";

test("legacy AI settings become a virtual profile, and encrypted profiles switch without moving secrets to ordinary storage", async () => {
  const ordinary = new Map([["nextflux.preferences.v1", { settings: JSON.stringify({
    aiBaseUrl: "https://legacy.example.test/v1", aiModel: "legacy-model", aiContextWindow: "32000", aiPrompt: "Custom prompt",
  }) }]]);
  const secure = new Map([["nextflux.ai-key.v1", "synthetic-legacy-secret"]]);
  const writes = [];
  let fail = false;
  await initializePreferences({ storage: {
    async get(key) { return structuredClone(ordinary.get(key) ?? null); },
    async set(key, value) { writes.push(key); ordinary.set(key, structuredClone(value)); },
    secure: {
      async get(key) { return structuredClone(secure.get(key) ?? null); },
      async set(key, value) { if (fail) throw new Error("synthetic-storage-error"); writes.push(key); secure.set(key, structuredClone(value)); },
      async remove(key) { writes.push(key); secure.delete(key); },
    },
  } });
  // Persistent atoms read the custom engine on mount, as in production startup.
  const release = settingsState.listen(() => {});
  try {
    const initial = profilesFromSettings(settingsState.get());
    assert.equal(initial.profiles.length, 1);
    assert.equal(initial.profiles[0].aiApiKey, "synthetic-legacy-secret");
    assert.equal(initial.profiles[0].aiPrompt, "Custom prompt");
    assert.deepEqual(writes, []);
    const second = { ...newAiProfile("second"), name: "Backup model", aiModel: "backup-model",
      aiApiKey: "synthetic-backup-secret", aiBaseUrl: "https://backup.example.test/v1", aiContextWindow: "1000000" };
    const next = saveProfile(initial, second);
    await commitAiProfiles(next);
    assert.equal(settingsState.get().aiModel, second.aiModel);
    assert.equal(settingsState.get().aiApiKey, second.aiApiKey);
    assert.equal(settingsState.get().aiContextWindow, "1000000");
    assert.deepEqual(secure.get("nextflux.ai-profiles.v1"), next);
    assert.equal(secure.has("nextflux.ai-key.v1"), false);
    assert.doesNotMatch(JSON.stringify([...ordinary.values()]), /synthetic-(legacy|backup)-secret|aiProfileRecord/);
    assert.equal(projectAiProfiles(next).aiApiKey, second.aiApiKey);
    const prior = settingsState.get();
    fail = true;
    await assert.rejects(commitAiProfiles({ ...next, activeId: "legacy" }), /synthetic-storage-error/);
    assert.equal(settingsState.get(), prior);
    fail = false;
    await commitAiProfiles({ ...next, activeId: "legacy" });
    assert.equal(settingsState.get().aiApiKey, "synthetic-legacy-secret");
    assert.equal(settingsState.get().aiPrompt, "Custom prompt");
    await updateSettings({ fontSize: 20 });
    assert.doesNotMatch(JSON.stringify([...ordinary.values()]), /synthetic-(legacy|backup)-secret|aiProfileRecord/);
    assert.equal(JSON.parse(getPreference("settings")).aiProfileRecord.profiles.length, 2);
    await commitAiProfiles(removeProfile(profilesFromSettings(settingsState.get()), "legacy"));
    assert.equal(settingsState.get().aiApiKey, second.aiApiKey);
    assert.equal(secure.get("nextflux.ai-profiles.v1").profiles.length, 1);
    assert.doesNotMatch(JSON.stringify([...secure.values()]), /synthetic-legacy-secret/);
  } finally { release(); }
});
