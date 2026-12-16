import assert from "node:assert/strict";
import test from "node:test";
import { createAiSessionContext } from "../src/toolbox/ai-session.js";

test("creates NextFlux's own session ID only for official OpenCode inference URLs", async (t) => {
  const context = createAiSessionContext("https://opencode.ai/inference/go/openai/v1/");
  assert.deepEqual(
    { origin: context.origin, headerName: context.headerName },
    { origin: "https://opencode.ai", headerName: "X-OpenCode-Session" },
  );
  assert.match(context.id, /^nf_[0-9a-f]{32}$/);
  assert.notEqual(createAiSessionContext("https://opencode.ai/inference/go/openai/v1/").id, context.id);

  for (const url of [
    "http://opencode.ai/inference/go/openai/v1",
    "https://opencode.ai.example.test/inference/go/openai/v1",
    "https://other.opencode.ai/inference/go/openai/v1",
    "https://opencode.ai:444/inference/go/openai/v1",
    "https://opencode.ai/v1",
    "https://example.test/inference/go/openai/v1",
    "not a url",
  ]) {
    await t.test(url, () => assert.equal(createAiSessionContext(url), undefined));
  }
});
