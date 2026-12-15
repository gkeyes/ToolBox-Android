import test from "node:test";
import assert from "node:assert/strict";
import { newAiProfile, profilesFromSettings, saveProfile, removeProfile, projectAiProfiles } from "../src/toolbox/ai-profiles.mjs";
import { initializePreferences, getPreference } from "../src/toolbox/preferences.js";
import { settingsState, commitAiProfiles, aiProfilesSaving, updateSettings } from "../src/stores/settingsStore.js";

test("legacy AI settings become a virtual profile, and encrypted profiles switch without moving secrets to ordinary storage", async () => {
  const ordinary = new Map([["nextflux.preferences.v1", { settings: JSON.stringify({
    aiBaseUrl: "https://legacy.example.test/v1", aiModel: "legacy-model", aiContextWindow: "32000", aiPrompt: "Custom prompt",
  }) }]]);
  const secure = new Map([["nextflux.ai-key.v1", "synthetic-legacy-secret"]]);
  const writes = [];
  let fail = false;
  let hold = null;
  await initializePreferences({ storage: {
    async get(key) { return structuredClone(ordinary.get(key) ?? null); },
    async set(key, value) { writes.push(key); ordinary.set(key, structuredClone(value)); },
    secure: {
      async get(key) { return structuredClone(secure.get(key) ?? null); },
      async set(key, value) { if (fail) throw new Error("synthetic-storage-error"); if (hold) await hold; writes.push(key); secure.set(key, structuredClone(value)); },
      async remove(key) { writes.push(key); secure.delete(key); },
    },
  } });
  // Persistent atoms read the custom engine on mount, as in production startup.
  const release = settingsState.listen(() => {});
  const commit = record => commitAiProfiles(record, profilesFromSettings(settingsState.get()));
  try {
    const initial = profilesFromSettings(settingsState.get());
    assert.equal(initial.profiles.length, 1);
    assert.equal(initial.profiles[0].aiApiKey, "synthetic-legacy-secret");
    assert.equal(initial.profiles[0].aiPrompt, "Custom prompt");
    assert.equal(initial.profiles[0].aiApiProtocol, "chat-completions");
    assert.deepEqual(writes, []);
    const second = { ...newAiProfile("second"), name: "Backup model", aiModel: "backup-model",
      aiApiKey: "synthetic-backup-secret", aiBaseUrl: "https://backup.example.test/v1", aiContextWindow: "1000000", aiApiProtocol: "responses" };
    const next = saveProfile(initial, second);
    await commit(next);
    assert.equal(settingsState.get().aiModel, second.aiModel);
    assert.equal(settingsState.get().aiApiKey, second.aiApiKey);
    assert.equal(settingsState.get().aiContextWindow, "1000000");
    assert.equal(settingsState.get().aiApiProtocol, "responses");
    assert.equal(secure.get("nextflux.ai-profiles.v1").profiles[1].aiApiProtocol, "responses");
    assert.deepEqual(secure.get("nextflux.ai-profiles.v1"), next);
    assert.equal(secure.has("nextflux.ai-key.v1"), false);
    assert.doesNotMatch(JSON.stringify([...ordinary.values()]), /synthetic-(legacy|backup)-secret|aiProfileRecord/);
    assert.equal(projectAiProfiles(next).aiApiKey, second.aiApiKey);
    const prior = settingsState.get();
    fail = true;
    await assert.rejects(commit({ ...next, activeId: "legacy" }), /synthetic-storage-error/);
    assert.equal(settingsState.get(), prior);
    fail = false;
    await commit({ ...next, activeId: "legacy" });
    assert.equal(settingsState.get().aiApiKey, "synthetic-legacy-secret");
    assert.equal(settingsState.get().aiPrompt, "Custom prompt");
    assert.equal(settingsState.get().aiApiProtocol, "chat-completions");
    await updateSettings({ fontSize: 20 });
    assert.doesNotMatch(JSON.stringify([...ordinary.values()]), /synthetic-(legacy|backup)-secret|aiProfileRecord/);
    assert.equal(JSON.parse(getPreference("settings")).aiProfileRecord.profiles.length, 2);
    await commit(removeProfile(profilesFromSettings(settingsState.get()), "legacy"));
    assert.equal(settingsState.get().aiApiKey, second.aiApiKey);
    assert.equal(secure.get("nextflux.ai-profiles.v1").profiles.length, 1);
    assert.doesNotMatch(JSON.stringify([...secure.values()]), /synthetic-legacy-secret/);
    // A second settings page can mount before the first encrypted save
    // returns. It cannot overwrite the first addition with a stale snapshot.
    const expected = profilesFromSettings(settingsState.get());
    const firstAdd = saveProfile(expected, { ...newAiProfile("first-add"), name: "First" });
    const secondAdd = saveProfile(expected, { ...newAiProfile("second-add"), name: "Second" });
    let unlock;
    hold = new Promise(resolve => { unlock = resolve; });
    const firstWrite = commitAiProfiles(firstAdd, expected);
    assert.equal(aiProfilesSaving.get(), true);
    await assert.rejects(commitAiProfiles(secondAdd, expected), { code: "AI_PROFILE_BUSY" });
    unlock();
    hold = null;
    await firstWrite;
    await assert.rejects(commitAiProfiles(secondAdd, expected), { code: "AI_PROFILE_CHANGED" });
    assert.equal(aiProfilesSaving.get(), false);
    assert.deepEqual(secure.get("nextflux.ai-profiles.v1").profiles.map(profile => profile.id), ["second", "first-add"]);

  } finally { release(); }
});

test("older and malformed protocol fields default to Chat Completions without changing the legacy record", () => {
  for (const aiApiProtocol of [undefined, null, "unknown", {}, "chat-completions", "responses"]) {
    const oldRecord = { version: 1, activeId: "old", profiles: [{ id: "old", name: "Old", aiApiProtocol }] };
    const before = structuredClone(oldRecord);
    const projection = projectAiProfiles(oldRecord);
    assert.equal(projection.aiApiProtocol, aiApiProtocol === "responses" ? "responses" : "chat-completions");
    assert.deepEqual(oldRecord, before);
  }
});
