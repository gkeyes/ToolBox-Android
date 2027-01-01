import test from "node:test";
import assert from "node:assert/strict";
import {
  AI_CONTEXT_OPTIONS, AI_REASONING_EFFORT_OPTIONS, boardInputPolicy, isGpt62Model, measureMessages, measureText,
  modelLimits, normalizeAiContextWindow, normalizeAiOutputLimit, normalizeAiReasoningEffort, resolveAiContextWindow, resolveAiOutputLimit, validInputPolicy,
} from "../src/toolbox/ai-context.mjs";
import { decodeSettings, settingsState } from "../src/stores/settingsStore.js";
import { getPreference } from "../src/toolbox/preferences.js";

test("context selections normalise persisted numbers without coercing arbitrary data", () => {
  assert.ok(AI_CONTEXT_OPTIONS.some(option => option.value === "4000000" && option.label === "4M"));
  for (const value of AI_CONTEXT_OPTIONS.map(({ value }) => value)) {
    assert.equal(normalizeAiContextWindow(value), value);
    if (value !== "auto") assert.equal(normalizeAiContextWindow(Number(value)), value);
  }
  assert.equal(normalizeAiContextWindow(" 128000 "), "128000");
  assert.equal(normalizeAiOutputLimit("max"), "max");
  assert.equal(normalizeAiContextWindow("max"), "auto");
  for (const value of [1, 32001, 1048576, 4194304, 45678912, Number.MAX_SAFE_INTEGER]) {
    assert.equal(normalizeAiContextWindow(value), String(value));
    assert.equal(normalizeAiOutputLimit(` 0${value} `), String(value));
  }
  for (const value of [undefined, null, true, false, "", "1M", "1e6", "32000.0", "0xff", "9007199254740992", 0, -1, 32000.5, Infinity, NaN, [], [128000], {}, { toString() { throw new Error("must not coerce"); } }]) {
    assert.equal(normalizeAiContextWindow(value), "auto");
    assert.equal(normalizeAiOutputLimit(value), "auto");
    assert.deepEqual(modelLimits({ context_window: value, max_output_tokens: value }), {});
  }
});

test("model catalog extracts only exact context/output values, not defaults or untrusted metadata", () => {
  const expected = { aiModelContext: 4194304, aiModelOutput: 393216 };
  for (const item of [
    { context_window: 4194304, max_output_tokens: "393216", max_tokens: 42, description: "private", url: "not-used" },
    { context_length: "4194304", top_provider: { max_completion_tokens: 393216 } },
    { max_model_len: 4194304, max_completion_tokens: 393216 },
    { context_window: false, limit: { context: 4194304, output: 393216 } },
  ]) assert.deepEqual(modelLimits(Object.freeze(item)), expected);
  assert.deepEqual(modelLimits({ context_length: 1234567 }), { aiModelContext: 1234567 });
  assert.deepEqual(modelLimits({ max_output_tokens: 77 }), { aiModelOutput: 77 });
  assert.deepEqual(modelLimits({ id: "something-4m", max_tokens: 123, default_max_tokens: 8 }), {});
  assert.deepEqual(modelLimits(null), {});
});

test("known context families include documented variants and explicit provider prefixes", () => {
  const known = new Map([
    [1050000, ["gpt-6.2-sol", "gpt-6.2-astra", "openai/gpt-6.2-sol", " GPT-6.2-SOL "]],
    [1047576, ["gpt-4.1", "gpt-4.1-mini", "gpt-4.1-nano", "gpt-4.1-mini-2025-04-14", "openai/gpt-4.1", "openai/gpt-4.1-nano-2025-04-14"]],
    [128000, ["gpt-4o", "gpt-4o-mini", "gpt-4o-2024-08-06", "openai/gpt-4o-mini-2024-07-18", " GPT-4O-MINI "]],
    [1048576, ["gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.5-flash-lite", "google/gemini-2.5-pro", "google/gemini-2.5-flash-lite",
      "deepseek-v4-pro", "deepseek/deepseek-flash", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp"]],
  ]);
  for (const [context, models] of known) {
    for (const aiModel of models) {
      assert.equal(resolveAiContextWindow({ aiModel }), context, aiModel);
      assert.equal(resolveAiOutputLimit({ aiModel }), undefined, aiModel);
      assert.ok(validInputPolicy(boardInputPolicy({ aiModel })), aiModel);
    }
  }
});

test("GPT-6.2 compatibility uses exact model names and stays within the documented input limit", () => {
  for (const aiModel of ["gpt-6.2-sol", "gpt-6.2-astra", "openai/gpt-6.2-sol", "openai/gpt-6.2-astra"]) {
    assert.equal(isGpt62Model(aiModel), true);
    const policy = boardInputPolicy({ aiModel });
    assert.ok(validInputPolicy(policy));
    assert.ok(policy.budget < 922000, "leave room below the 922K maximum input as well as the total context limit");
    assert.deepEqual(boardInputPolicy({ aiModel, aiContextWindow: "32000" }), { unit: "utf8", budget: 22784 });
  }
  for (const aiModel of [undefined, null, {}, "gpt-6.2", "gpt-6.2-sol-custom", "prefix-gpt-6.2-sol", "google/gpt-6.2-sol", "gpt-6.2-sol:free"]) {
    assert.equal(isGpt62Model(aiModel), false);
    assert.equal(resolveAiContextWindow({ aiModel }), null);
  }
});

test("output is opt-in and uses the selected service before exact official model IDs", () => {
  for (const [aiModel, max] of [
    ["gpt-6.2-sol", 128000], ["openai/gpt-6.2-astra", 128000], ["gpt-4.1-mini", 32768], ["gpt-4.1-nano", 32768],
    ["gpt-4o-mini", 16384], ["gpt-4o-2024-05-13", undefined], ["google/gemini-2.5-flash", 65536],
    ["deepseek-flash", 393216], ["deepseek-v4-pro", 393216], ["deepseek/deepseek-v4-flash", 393216],
    ["deepseek-v4-flash-vision-exp", 393216], ["deepseek-v4-flash-extra", undefined], ["custom-4M", undefined],
  ]) {
    assert.equal(resolveAiOutputLimit({ aiModel, aiOutputLimit: "auto" }), undefined);
    assert.equal(resolveAiOutputLimit({ aiModel, aiOutputLimit: "max" }), max, aiModel);
    const proxy = { aiModel, aiModelContext: 4194304, aiModelOutput: 45678 };
    assert.equal(resolveAiContextWindow(proxy), 4194304);
    assert.equal(resolveAiOutputLimit(proxy), undefined);
    assert.equal(resolveAiOutputLimit({ ...proxy, aiOutputLimit: "max" }), 45678);
    assert.equal(resolveAiOutputLimit({ ...proxy, aiOutputLimit: "123456" }), 123456);
    assert.deepEqual(boardInputPolicy({ ...proxy, aiOutputLimit: "max" }), { unit: "utf8", budget: 4194304 - 45678 - 1024 });
    assert.deepEqual(boardInputPolicy({ ...proxy, aiContextWindow: "4555123", aiOutputLimit: "4343" }),
      { unit: "utf8", budget: 4555123 - 4343 - 1024 });
  }
});

test("framing and requested output share a window except for known independent input limits", () => {
  const deepseek = { aiModel: "deepseek-flash" };
  assert.equal(boardInputPolicy(deepseek).budget, 1048576 - 65536 - 1024);
  assert.equal(boardInputPolicy({ ...deepseek, aiOutputLimit: "max" }).budget, 1048576 - 393216 - 1024);
  assert.equal(boardInputPolicy({ aiModel: "gemini-2.5-pro", aiOutputLimit: "max" }).budget, 1048576 - 1024);
  assert.equal(boardInputPolicy({ aiModel: "gpt-6.2-sol", aiOutputLimit: 512 }).budget, 922000 - 1024);
  assert.equal(boardInputPolicy({ aiModelContext: 4000000, aiModelOutput: 32 }).budget, 4000000 - 32 - 1024);
  assert.equal(boardInputPolicy({ aiContextWindow: "8192" }).budget, 4096);
  assert.throws(() => boardInputPolicy({ aiModelContext: 2048 }), /上下文不足/);
  assert.throws(() => boardInputPolicy({ aiModelContext: 16384, aiOutputLimit: "12000" }), /调低输出/);
  assert.throws(() => boardInputPolicy({ aiModelContext: 32000, aiModelOutput: 32000, aiOutputLimit: "max" }), /上下文不足/);
});

test("unknown models do not inherit capacity from a loose name match or mismatched provider", () => {
  for (const aiModel of ["deepseek-chat", "deepseek-flash-preview", "unrelated/deepseek-v4-pro", "deepseek-v4-flash:free", "proxy-4m"]) {
    assert.equal(resolveAiContextWindow({ aiModel }), null);
    assert.equal(resolveAiOutputLimit({ aiModel, aiOutputLimit: "max" }), undefined);
  }
  for (const aiModel of [undefined, null, 128000, {}, "", "custom-model", "gpt-4.10", "gpt-4.1-turbo", "gpt-4.1-preview", "prefix-gpt-4.1", "gpt-4o-mini-search-preview", "gpt-4o-2024-08-06-extra", "other/gpt-4.1", "google/gpt-4.1", "openai/gemini-2.5-pro", "gemini-2.5-flash-preview-05-20", "gemini-2.5-flash-image", "gemini-2.5-pro:free", "google/gemini-2.5-pro/other", "gemini-3-pro"] ) {
    assert.equal(resolveAiContextWindow({ aiModel }), null, String(aiModel));
    assert.deepEqual(boardInputPolicy({ aiModel }), { unit: "characters", budget: 256000 }, String(aiModel));
  }
  assert.deepEqual(boardInputPolicy(), { unit: "characters", budget: 256000 });
  assert.deepEqual(boardInputPolicy(null), { unit: "characters", budget: 256000 });
});

test("an explicit context selection overrides a known model and an unknown proxy", () => {
  for (const { value } of AI_CONTEXT_OPTIONS.filter(({ value }) => value !== "auto")) {
    for (const aiModel of ["gpt-4o-mini", "openai/gpt-4.1", "proxy-name"]) {
      const settings = { aiModel, aiContextWindow: value };
      assert.equal(resolveAiContextWindow(settings), Number(value));
      assert.deepEqual(boardInputPolicy(settings), { unit: "utf8", budget: Number(value) - 8192 - 1024 });
      assert.ok(validInputPolicy(boardInputPolicy(settings)));
    }
  }
  assert.equal(resolveAiContextWindow({ aiModel: "gpt-4o-mini", aiContextWindow: "invalid" }), 128000);
  assert.deepEqual(boardInputPolicy({ aiModel: "gpt-4.1", aiContextWindow: 32000 }), { unit: "utf8", budget: 22784 });
});

test("UTF-8 budgets include multibyte text in every message while legacy budgets retain JS length", () => {
  assert.equal(measureText("ABC", "utf8"), 3);
  assert.equal(measureText("新闻🙂", "utf8"), 10);
  assert.equal(measureText("新闻🙂", "characters"), 4);
  assert.equal(measureText("é", "utf8"), 2);
  assert.equal(measureText("e\u0301", "utf8"), 3);
  assert.equal(measureText(null, "utf8"), 0);
  const messages = [{ role: "system", content: "请总结\n" }, { role: "user", content: "[1] ABC\n新闻🙂" }];
  assert.equal(measureMessages(messages, { unit: "utf8" }), 28);
  assert.equal(measureMessages(messages, { unit: "characters" }), 16);
  assert.equal(measureMessages([], { unit: "utf8" }), 0);
});

test("checkpoint input policies accept old budgets and larger safe integers with recognised units", () => {
  for (const unit of ["characters", "utf8"]) {
    for (const budget of [4096, 24000, 24576, 1000000, 1000001, 4194304, 9999999]) assert.ok(validInputPolicy({ unit, budget }));
    for (const budget of [4095, Number.MAX_SAFE_INTEGER + 1, 24000.5, "24000", 0, -1, NaN, Infinity, undefined]) assert.equal(validInputPolicy({ unit, budget }), false);
  }
  for (const policy of [null, undefined, false, 24000, "utf8", [], {}, { unit: "tokens", budget: 24000 }, { unit: "UTF8", budget: 24000 }]) {
    assert.equal(validInputPolicy(policy), false);
  }
});

test("stored settings migrate to auto and retain valid manual capacity", () => {
  assert.equal(settingsState.get().aiContextWindow, "auto");
  const malformed = decodeSettings(JSON.stringify({ aiContextWindow: "4M", aiOutputLimit: -9, aiModelContext: {}, aiModelOutput: [] }));
  assert.equal(malformed.aiContextWindow, "auto");
  assert.equal(malformed.aiOutputLimit, "auto");
  assert.equal(malformed.aiModelContext, null);
  assert.equal(malformed.aiModelOutput, null);
  for (const input of ["{broken", "null", "[]", "{}", '{"aiContextWindow":"broken"}', '{"aiContextWindow":{}}']) {
    assert.equal(decodeSettings(input).aiContextWindow, "auto");
  }
  for (const value of [128000, "128000", 4194304, "4567890"]) {
    assert.equal(decodeSettings(JSON.stringify({ aiModel: "custom", aiContextWindow: value })).aiContextWindow, String(value));
  }
});

test("manual capacities are encoded while switching back to auto removes the optional field", () => {
  const previous = settingsState.get();
  try {
    settingsState.set({ ...previous, aiContextWindow: "1000000" });
    assert.equal(JSON.parse(getPreference("settings")).aiContextWindow, "1000000");
    settingsState.set({ ...previous, aiContextWindow: "auto" });
    const saved = getPreference("settings");
    assert.equal(Object.hasOwn(JSON.parse(saved), "aiContextWindow"), false);
    assert.equal(decodeSettings(saved).aiContextWindow, "auto");
  } finally { settingsState.set(previous); }
});

test("reasoning effort normalises known values and omits auto on encoding", () => {
  assert.deepEqual(
    AI_REASONING_EFFORT_OPTIONS.map((o) => o.value),
    ["auto", "none", "minimal", "low", "medium", "high", "xhigh"],
  );
  for (const value of ["auto", "none", "minimal", "low", "medium", "high", "xhigh"]) {
    assert.equal(normalizeAiReasoningEffort(value), value);
    assert.equal(normalizeAiReasoningEffort(` ${value.toUpperCase()} `), value);
  }
  for (const invalid of [undefined, null, "", "extreme", 42, {}, []]) {
    assert.equal(normalizeAiReasoningEffort(invalid), "auto");
  }
  const previous = settingsState.get();
  try {
    settingsState.set({ ...previous, aiReasoningEffort: "high" });
    assert.equal(JSON.parse(getPreference("settings")).aiReasoningEffort, "high");
    assert.equal(decodeSettings(getPreference("settings")).aiReasoningEffort, "high");
    settingsState.set({ ...previous, aiReasoningEffort: "auto" });
    const saved = getPreference("settings");
    assert.equal(Object.hasOwn(JSON.parse(saved), "aiReasoningEffort"), false);
    assert.equal(decodeSettings(saved).aiReasoningEffort, "auto");
  } finally { settingsState.set(previous); }
});
