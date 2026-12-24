import assert from "node:assert/strict";
import test from "node:test";
import { register } from "node:module";

// Keep only the settings boundary synthetic. The request, think filtering,
// SSE decoding and native stream cleanup all use their production modules.
register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    if (specifier === "@/stores/settingsStore.js") return {
      url: "data:text/javascript," + encodeURIComponent(
        "export const settingsState = { get: () => globalThis.__openaiSettings, set: value => { globalThis.__openaiSettings = value; } };"
      ), shortCircuit: true,
    };
    return next(specifier, context);
  }
`));

const { streamChat, testAiConnection } = await import("../src/api/openai.js");
const { settingsState } = await import("@/stores/settingsStore.js");
const { createAiSessionContext } = await import("../src/toolbox/ai-session.js");
const A = { aiApiKey: "synthetic-key-a", aiBaseUrl: "https://a.example.test/v1", aiModel: "synthetic-large-model" };
const B = { aiApiKey: "synthetic-key-b", aiBaseUrl: "https://b.example.test/compatible/v1", aiModel: "synthetic-small-model" };
const messages = [{ role: "system", content: "分析给出的文章。" }, { role: "user", content: "合成测试文章。" }];

function fixture(t, chunks = ["<thi", "nk>标签内", "推理</th", "ink>\n完成", "分析"]) {
  const previousWindow = globalThis.window;
  const previousSettings = globalThis.__openaiSettings;
  const requests = [];
  const cancelled = [];
  const streams = new Map();
  const reply = [
    { choices: [{ delta: { reasoning_content: "服务端思考。" } }] },
    ...chunks.map((content) => ({ choices: [{ delta: { content } }] })),
    { choices: [{ delta: {}, finish_reason: "stop" }] },
  ].map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n";
  globalThis.window = { ToolBox: { network: {
    async openStream(request) {
      requests.push(request);
      const streamId = `configuration-${requests.length}`;
      streams.set(streamId, new TextEncoder().encode(reply));
      return { status: 200, streamId };
    },
    async readStream(id) {
      const bytes = streams.get(id);
      const data = bytes.subarray(0, 13);
      streams.set(id, bytes.subarray(data.byteLength));
      return { data, done: data.byteLength === bytes.byteLength };
    },
    async cancelStream(id) { cancelled.push(id); streams.delete(id); },
  } } };
  settingsState.set({ ...A });
  t.after(() => {
    if (previousWindow === undefined) delete globalThis.window; else globalThis.window = previousWindow;
    if (previousSettings === undefined) delete globalThis.__openaiSettings; else globalThis.__openaiSettings = previousSettings;
  });
  const run = async (options = {}) => {
    const content = [];
    const thinking = [];
    const result = await streamChat(messages, {
      onChunk: (value) => content.push(value), onThink: (value) => thinking.push(value), ...options,
    });
    return { result, content: content.join(""), thinking: thinking.join("") };
  };
  return { requests, cancelled, run };
}

test("the actual profile controls Chat and Responses output; automatic output sends no parameter", async t => {
  const f = fixture(t);
  for (const [aiModel, aiApiProtocol, key, value] of [
    ["deepseek-v4-pro", "chat", "max_tokens", 393216], ["large", "chat", "max_tokens", 700123],
    ["gpt-6.2-astra", "chat", "max_completion_tokens", 128000], ["large", "responses", "max_output_tokens", 700123],
  ]) {
    if (aiApiProtocol === "responses") window.ToolBox.network.readStream = async () => ({ done: true,
      data: new TextEncoder().encode('data: {"type":"response.completed","response":{"status":"completed"}}\n\n') });
    for (const aiOutputLimit of ["auto", "max", "12345"]) {
      const configuration = { ...A, aiApiProtocol, aiModel, aiOutputLimit, ...(aiModel === "large" && { aiModelContext: 4194304, aiModelOutput: value }) };
      await f.run({ configuration });
      const sent = JSON.parse(f.requests.at(-1).body);
      assert.deepEqual(Object.keys(sent).filter(name => name.startsWith("max_")), aiOutputLimit === "auto" ? [] : [key]);
      assert.equal(sent[key], aiOutputLimit === "max" ? value : aiOutputLimit === "auto" ? undefined : 12345);
    }
  }
});

function assertRequest(request, configuration) {
  assert.equal(request.url, `${configuration.aiBaseUrl}/chat/completions`);
  assert.equal(request.method, "POST");
  assert.deepEqual(request.headers, {
    "Content-Type": "application/json", Authorization: `Bearer ${configuration.aiApiKey}`,
  });
  assert.deepEqual(JSON.parse(request.body), { model: configuration.aiModel, messages, temperature: 0.3, stream: true });
}

test("a captured configuration keeps a running job on its original model, endpoint and key", async (t) => {
  const f = fixture(t);
  const configuration = { ...settingsState.get() };
  settingsState.set({ ...B });
  for (let request = 0; request < 2; request += 1) {
    assert.deepEqual(await f.run({ configuration }), {
      result: { finishReason: "stop" }, content: "完成分析", thinking: "服务端思考。标签内推理",
    });
    assertRequest(f.requests[request], A);
  }
  assert.deepEqual(settingsState.get(), B, "sending with a snapshot does not restore or mutate current settings");
  assert.deepEqual(f.cancelled, ["configuration-1", "configuration-2"]);
});

test("a new request without a captured configuration uses the latest saved settings", async (t) => {
  const f = fixture(t);
  settingsState.set({ ...B });
  assert.deepEqual(await f.run(), {
    result: { finishReason: "stop" }, content: "完成分析", thinking: "服务端思考。标签内推理",
  });
  assertRequest(f.requests[0], B);
  assert.deepEqual(f.cancelled, ["configuration-1"]);
});

test("merge caps reach the wire exactly once, using the selected protocol and model", async t => {
  const f = fixture(t, ["[[2,1]]"]);
  for (const [aiModel, key] of [["openai/gpt-6.2-astra", "max_completion_tokens"], ["o3-mini", "max_completion_tokens"],
    ["gpt-4.1", "max_completion_tokens"], ["deepseek-chat", "max_tokens"], ["compatible-service", "max_tokens"]]) {
    const result = await f.run({ configuration: { ...A, aiModel }, maxOutputTokens: 2526 });
    assert.equal(result.content, "[[2,1]]");
    const body = JSON.parse(f.requests.at(-1).body);
    assert.deepEqual(Object.keys(body).filter(name => name.startsWith("max_")), [key]);
    assert.equal(body[key], 2526);
    if (aiModel === "o3-mini" || aiModel === "openai/gpt-6.2-astra") assert.equal(body.temperature, undefined);
  }
  const api = window.ToolBox.network;
  api.readStream = async () => ({ data: new TextEncoder().encode(JSON.stringify({
    object: "response", status: "completed", output_text: "[]",
  })), done: true });
  const result = await f.run({ configuration: { ...B, aiApiProtocol: "responses" }, maxOutputTokens: 7026 });
  assert.equal(result.content, "[]");
  assert.deepEqual(JSON.parse(f.requests.at(-1).body), { model: B.aiModel, input: messages, max_output_tokens: 7026, stream: true, store: false });
  await assert.rejects(f.run({ maxOutputTokens: NaN }), RangeError);
  assert.equal(f.requests.length, 6);
});

test("OpenCode inference sends NextFlux's own session ID and reuses a job's explicit context", async (t) => {
  const f = fixture(t);
  const configuration = { ...A, aiBaseUrl: "https://opencode.ai/inference/go/openai/v1" };
  const sessionContext = createAiSessionContext(configuration.aiBaseUrl);

  await f.run({ configuration, sessionContext });
  await f.run({ configuration, sessionContext });
  assert.equal(f.requests.length, 2);
  for (const request of f.requests) {
    assert.equal(request.url, "https://opencode.ai/inference/go/openai/v1/chat/completions");
    assert.equal(request.headers.Authorization, "Bearer " + configuration.aiApiKey);
    assert.equal(request.headers["X-OpenCode-Session"], sessionContext.id);
  }

  await f.run({ configuration });
  const generated = f.requests[2].headers["X-OpenCode-Session"];
  assert.match(generated, /^nf_[0-9a-f]{32}$/);
  assert.notEqual(generated, sessionContext.id);
  assert.deepEqual(Object.keys(f.requests[2].headers).sort(), ["Authorization", "Content-Type", "X-OpenCode-Session"]);
});

test("an explicitly supplied configuration never borrows a key from another active configuration", async (t) => {
  const f = fixture(t);
  settingsState.set({ ...B });
  await assert.rejects(f.run({ configuration: { ...A, aiApiKey: "" } }), /请先填写 AI API Key/);
  assert.equal(f.requests.length, 0);
});

test("GPT-6.2 uses the captured configuration without the unsupported sampling parameter", async (t) => {
  const f = fixture(t);
  const configuration = { ...A, aiBaseUrl: "https://api.openai.com/v1", aiModel: "gpt-6.2-sol" };
  settingsState.set({ ...B });
  const result = await f.run({ configuration });
  assert.equal(result.content, "完成分析");
  assert.equal(f.requests[0].url, "https://api.openai.com/v1/chat/completions");
  assert.equal(f.requests[0].headers.Authorization, `Bearer ${configuration.aiApiKey}`);
  assert.deepEqual(JSON.parse(f.requests[0].body), { model: "gpt-6.2-sol", messages, stream: true });
  assert.deepEqual(settingsState.get(), B);
  assert.deepEqual(f.cancelled, ["configuration-1"]);
});

test("settings test sends only a synthetic short message using unsaved configuration", async t => {
  const f = fixture(t);
  const result = await testAiConnection(B);
  assert.ok(result.elapsedMs >= 0);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].url, B.aiBaseUrl + "/chat/completions");
  assert.equal(f.requests[0].headers.Authorization, "Bearer " + B.aiApiKey);
  assert.deepEqual(JSON.parse(f.requests[0].body).messages, [{ role: "user", content: "Reply only with OK." }]);
  assert.deepEqual(settingsState.get(), A);
  assert.equal(f.cancelled.length, 1);
});

test("a completed test with reasoning but no answer is not a successful test", async t => {
  const f = fixture(t);
  window.ToolBox.network.readStream = async () => ({ done: true, data: new TextEncoder().encode(
    'data: {"choices":[{"delta":{"reasoning_content":"thinking"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n') });
  await assert.rejects(testAiConnection(B), { code: "EMPTY_RESPONSE" });
  assert.equal(f.cancelled.length, 1);
});

test("a settings test times out and cancels a stalled stream", async t => {
  const f = fixture(t);
  window.ToolBox.network.readStream = () => new Promise(() => {});
  await assert.rejects(testAiConnection(B, { timeoutMs: 15 }), { code: "NETWORK_TIMEOUT" });
  assert.equal(f.cancelled.length, 1);
});

test("Responses mode follows the captured profile for board and unsaved test requests", async t => {
  const f = fixture(t);
  settingsState.set({ ...B });
  const responseProfile = { ...A, aiApiProtocol: "responses" };
  window.ToolBox.network.readStream = async () => ({ done: true, data: new TextEncoder().encode([
    { type: "response.reasoning_summary_text.delta", delta: "公开推理摘要" },
    { type: "response.output_text.delta", delta: "OK" },
    { type: "response.completed", response: { status: "completed" } },
  ].map(event => `data: ${JSON.stringify(event)}\n\n`).join("")) });
  assert.deepEqual(await f.run({ configuration: responseProfile }), {
    result: { finishReason: "stop" }, content: "OK", thinking: "公开推理摘要",
  });
  assert.equal(f.requests[0].url, A.aiBaseUrl + "/responses");
  assert.deepEqual(JSON.parse(f.requests[0].body), { model: A.aiModel, input: messages, stream: true, store: false });
  const tested = await testAiConnection(responseProfile);
  assert.equal(tested.finishReason, "stop");
  assert.equal(f.requests[1].url, A.aiBaseUrl + "/responses");
  assert.equal(f.requests[1].headers.Authorization, "Bearer " + A.aiApiKey);
  assert.deepEqual(JSON.parse(f.requests[1].body).input, [{ role: "user", content: "Reply only with OK." }]);
  assert.deepEqual(settingsState.get(), B);
  assert.equal(f.cancelled.length, 2);
});

test("stream tail preserves an incomplete literal tag without exposing unfinished thinking", async t => {
  const literal = fixture(t, ["answer", "<thi"]);
  assert.equal((await literal.run()).content, "answer<thi");
  const hidden = fixture(t, ["ok<think>", "hidden</th"]);
  assert.equal((await hidden.run()).content, "ok");
});
