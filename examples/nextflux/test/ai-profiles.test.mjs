import test from "node:test";
import assert from "node:assert/strict";
import { editProfileField, newAiProfile, profilesFromSettings, saveProfile, removeProfile, projectAiProfiles, validateProfileLimits } from "../src/toolbox/ai-profiles.mjs";
import { initializePreferences, getPreference } from "../src/toolbox/preferences.js";
import { settingsState, commitAiProfiles, aiProfilesSaving, updateSettings } from "../src/stores/settingsStore.js";

test("a seventeenth profile is not rejected solely by its position", () => {
  let record = profilesFromSettings({ aiModel: "first" });
  for (let i = 1; i <= 16; i++) record = saveProfile(record, { ...newAiProfile(`model-${i}`), aiModel: `item-${i}` });
  assert.equal(record.profiles.length, 17);
  assert.equal(projectAiProfiles(record).aiModel, "item-16");
  assert.equal(removeProfile(record, record.activeId).activeId, "legacy");
});

test("legacy AI settings become a virtual profile, and encrypted profiles switch without moving secrets to ordinary storage", async () => {
  const ordinary = new Map([["nextflux.preferences.v1", { settings: JSON.stringify({
    aiBaseUrl: "https://legacy.example.test/v1", aiModel: "legacy-model", aiContextWindow: "32000", aiPrompt: "Custom prompt",
    aiModelContext: 9999999, aiModelOutput: 9999999, aiOutputLimit: "max",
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
    assert.equal(initial.profiles[0].aiModelContext, null);
    assert.equal(initial.profiles[0].aiModelOutput, null);
    assert.equal(initial.profiles[0].aiOutputLimit, "auto");
    assert.deepEqual(writes, []);
    const second = { ...newAiProfile("second"), name: "Backup model", aiModel: "backup-model",
      aiApiKey: "synthetic-backup-secret", aiBaseUrl: "https://backup.example.test/v1", aiContextWindow: "1000000", aiApiProtocol: "responses",
      aiModelContext: 4101234, aiModelOutput: 67890, aiOutputLimit: "max" };
    const next = saveProfile(initial, second);
    await commit(next);
    assert.equal(settingsState.get().aiModel, second.aiModel);
    assert.equal(settingsState.get().aiApiKey, second.aiApiKey);
    assert.equal(settingsState.get().aiContextWindow, "1000000");
    assert.equal(settingsState.get().aiModelContext, 4101234);
    assert.equal(settingsState.get().aiModelOutput, 67890);
    assert.equal(settingsState.get().aiOutputLimit, "max");
    assert.equal(settingsState.get().aiApiProtocol, "responses");
    assert.equal(secure.get("nextflux.ai-profiles.v1").profiles[1].aiApiProtocol, "responses");
    assert.deepEqual(secure.get("nextflux.ai-profiles.v1"), next);
    assert.equal(secure.has("nextflux.ai-key.v1"), false);
    assert.doesNotMatch(JSON.stringify([...ordinary.values()]), /synthetic-(legacy|backup)-secret|aiProfileRecord|aiModelContext|aiModelOutput|aiOutputLimit/);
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
    assert.equal(settingsState.get().aiModelContext, null);
    assert.equal(settingsState.get().aiModelOutput, null);
    assert.equal(settingsState.get().aiOutputLimit, "auto");
    await updateSettings({ fontSize: 20 });
    assert.doesNotMatch(JSON.stringify([...ordinary.values()]), /synthetic-(legacy|backup)-secret|aiProfileRecord/);
    assert.equal(JSON.parse(getPreference("settings")).aiProfileRecord.profiles.length, 2);
    await commit(removeProfile(profilesFromSettings(settingsState.get()), "legacy"));
    assert.equal(settingsState.get().aiApiKey, second.aiApiKey);
    assert.equal(settingsState.get().aiOutputLimit, "max");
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
    assert.equal(projection.aiModelContext, null);
    assert.equal(projection.aiModelOutput, null);
    assert.equal(projection.aiOutputLimit, "auto");
    assert.deepEqual(oldRecord, before);
  }
});

test("connection/model edits preserve pinned limits; only changed models clear stale reported capabilities", () => {
  const original = Object.freeze({ ...newAiProfile("primary"), aiModel: "alpha", aiApiKey: "synthetic-key", aiContextWindow: "4321098",
    aiOutputLimit: "32100", aiModelContext: 4194304, aiModelOutput: 98000 });
  const item = { id: "beta", aiModelContext: 888888, aiModelOutput: 12345, apiKey: "not-allowed" };
  const baseChanged = editProfileField(original, "aiBaseUrl", "https://other.example.test", item);
  assert.equal(baseChanged.aiModelContext, null);
  assert.equal(baseChanged.aiModelOutput, null);
  assert.equal(baseChanged.aiContextWindow, "4321098");
  assert.equal(baseChanged.aiOutputLimit, "32100");
  const keyChanged = editProfileField(original, "aiApiKey", "replacement", item);
  assert.equal(keyChanged.aiModelContext, 4194304);
  assert.equal(keyChanged.aiModelOutput, 98000);
  assert.equal(keyChanged.aiContextWindow, "4321098");
  assert.equal(keyChanged.aiOutputLimit, "32100");
  const modelChanged = editProfileField(original, "aiModel", "other", item);
  assert.equal(modelChanged.aiModelContext, null);
  assert.equal(modelChanged.aiModelOutput, null);
  assert.equal(modelChanged.aiContextWindow, "4321098");
  assert.equal(modelChanged.aiOutputLimit, "32100");
  const switched = editProfileField(original, "aiModel", "beta", item);
  assert.equal(switched.aiModelContext, item.aiModelContext);
  assert.equal(switched.aiModelOutput, item.aiModelOutput);
  assert.equal(switched.aiContextWindow, "4321098");
  assert.equal(switched.aiOutputLimit, "32100");
  assert.equal(switched.aiApiKey, original.aiApiKey);
  assert.equal(Object.hasOwn(switched, "apiKey"), false);
  const refreshed = editProfileField(original, "aiModel", "alpha", { id: "alpha", aiModelContext: 4000000 });
  assert.deepEqual(refreshed, { ...original, aiModelContext: 4000000, aiModelOutput: null });
  const protoSwitch = editProfileField(original, "aiModel", "gpt-6-luna", { id: "gpt-6-luna", protocol: "responses", aiModelContext: 1000000 });
  assert.equal(protoSwitch.aiApiProtocol, "responses");
  const claudeSwitch = editProfileField(protoSwitch, "aiModel", "claude-haiku-5-5", { id: "claude-haiku-5-5", protocol: "messages", aiModelContext: 1000000 });
  assert.equal(claudeSwitch.aiApiProtocol, "messages");
  assert.deepEqual(editProfileField(original, "name", "renamed"), { ...original, name: "renamed" });
});

test("validation rejects bad custom entries before testing or committing but permits deliberate proxy overrides", () => {
  const record = profilesFromSettings({ aiModel: "custom", aiModelContext: 20000, aiModelOutput: 1000 });
  const profile = record.profiles[0];
  for (const change of [{ aiOutputLimit: "0" }, { aiContextWindow: "" }, { aiContextWindow: "4M" },
    { aiOutputLimit: "18000" }, { aiContextWindow: "4096" }]) {
    const edited = { ...profile, ...change };
    assert.throws(() => validateProfileLimits(edited), /上下文|输出/);
    assert.throws(() => saveProfile(record, edited), /上下文|输出/);
  }
  const unknownMax = { ...profile, aiOutputLimit: "max", aiModelOutput: null };
  assert.doesNotThrow(() => validateProfileLimits(unknownMax));
  const savedMax = saveProfile(record, unknownMax);
  assert.equal(savedMax.profiles[0].aiOutputLimit, "max");
  const saved = saveProfile(record, { ...profile, aiContextWindow: "4000001", aiOutputLimit: "54321" });
  assert.equal(saved.profiles[0].aiOutputLimit, "54321");
  assert.equal(saved.profiles[0].aiContextWindow, "4000001");
  assert.equal(saved.profiles[0].aiModelOutput, 1000);
});
