import test from "node:test";
import assert from "node:assert/strict";
import { atom } from "nanostores";
import { selectSettings } from "../src/lib/selectSettings.mjs";
import { summaryMessages } from "../src/toolbox/summary-messages.mjs";
import { boardInputPolicy, measureMessages } from "../src/toolbox/ai-context.mjs";
import { resolveLocale } from "../src/i18n/locale.mjs";
import zh from "../src/i18n/locales/zh-CN.js";

test("system locales map to available resources and keep unsupported languages in English", () => {
  for (const [input, expected] of [["zh-Hans-CN", "zh-CN"], ["zh", "zh-CN"], ["fr_CA", "fr-FR"],
    ["TR", "tr-TR"], ["de-DE", "en-US"], ["en", "en-US"]]) assert.equal(resolveLocale(input), expected);
});

test("all four dictionaries include the Chinese resource keys", async () => {
  function check(source, target, path) {
    for (const [key, value] of Object.entries(source)) {
      assert.equal(typeof target[key], typeof value, path + "." + key);
      if (typeof value === "object") check(value, target[key], path + "." + key);
    }
  }
  for (const locale of ["en-US", "fr-FR", "tr-TR"]) check(zh, (await import("../src/i18n/locales/" + locale + ".js")).default, locale);
});

test("summary reserves room for the prompt and title without splitting Unicode characters", () => {
  // Default (unknown-context) budget is 256000 chars and fits this fixture
  // whole, so no truncation marker is expected there; the 32K utf8 policy
  // must truncate on a Unicode boundary and end with the marker.
  for (const [settings, truncated] of [[{}, false], [{ aiContextWindow: "32000" }, true]]) {
    const policy = boardInputPolicy(settings);
    const messages = summaryMessages("提示词", "标题", "文🌊a".repeat(10000), settings);
    assert.ok(measureMessages(messages, policy) <= policy.budget);
    if (truncated) assert.match(messages[1].content, /…$/);
    else assert.ok(messages[1].content.endsWith("文🌊a"));
    assert.ok(messages[1].content.isWellFormed());
    assert.throws(() => summaryMessages("x".repeat(policy.budget), "", "text", settings));
  }
});

test("unrelated settings edits do not notify list subscribers", () => {
  const state = atom({ fontSize: 15, titleLines: 2 });
  const view = selectSettings(state, ["titleLines"]);
  const seen = [];
  const off = view.listen(value => seen.push(value));
  state.set({ fontSize: 16, titleLines: 2 });
  state.set({ fontSize: 16, titleLines: 3 });
  off();
  assert.deepEqual(seen, [{ titleLines: 3 }]);
});
