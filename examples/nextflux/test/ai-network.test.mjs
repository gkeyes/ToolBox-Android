import assert from "node:assert/strict";
import test from "node:test";
import { assertAiUrl, completionBody, streamChatCompletion, listAiModels } from "../src/toolbox/ai-network.js";
import { mergeMeter } from "../src/toolbox/ai-usage.mjs";

const encode = (value) => new TextEncoder().encode(value);
const turn = () => new Promise((resolve) => setImmediate(resolve));
const contextBody = { error: { code: "context_length_exceeded", message: "private-provider-message" } };
const successStream = encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "完成" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);

function fixture(t, { status = 400, value = contextBody, bytes = encode(JSON.stringify(value)), chunkSize = 4096 } = {}) {
  const previous = globalThis.window;
  let offset = 0;
  const state = { opens: [], reads: [], cancels: [], content: [], thinking: [] };
  const api = {
    async openStream(request) { state.opens.push(request); return { status, streamId: "ai-error-test" }; },
    async readStream(id, options) {
      state.reads.push({ id, options });
      const size = Math.min(chunkSize, options?.expectedChunkBytes ?? Infinity);
      const data = bytes.subarray(offset, offset + size);
      offset += data.byteLength;
      return { data, done: offset >= bytes.byteLength };
    },
    async cancelStream(id) { state.cancels.push(id); },
  };
  globalThis.window = { ToolBox: { network: api } };
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
  return {
    api, state,
    run: (options = {}) => streamChatCompletion({
      baseUrl: "https://example.test/v1", apiKey: "synthetic-secret-key",
      body: { model: "synthetic-model", messages: [{ role: "user", content: "private-input" }] },
      onDelta: (text) => state.content.push(text), onReasoning: (text) => state.thinking.push(text),
      ...options,
    }),
  };
}

function assertPrivate(error) {
  assert.doesNotMatch(`${error.message} ${JSON.stringify(error)}`, /private-|synthetic-secret|Authorization/);
  assert.equal(error.raw, undefined);
}

test("GPT-6.2 requests omit unsupported sampling fields without changing the caller or other request fields", async (t) => {
  for (const model of ["gpt-6.2-sol", "gpt-6.2-astra", "openai/gpt-6.2-sol", "openai/gpt-6.2-astra"]) {
    await t.test(model, async (t) => {
      const f = fixture(t, { status: 200, bytes: successStream });
      const messages = Object.freeze([Object.freeze({ role: "user", content: "合成测试文章" })]);
      const body = Object.freeze({ model, messages, temperature: 0.3, top_p: 0.8, logprobs: true,
        top_logprobs: 3, max_completion_tokens: 2048, reasoning_effort: "medium", stream: false });
      const before = JSON.stringify(body);
      assert.deepEqual(await f.run({ body }), { finishReason: "stop" });
      assert.equal(f.state.opens.length, 1, "compatibility is applied before the first request, not by retrying");
      const request = f.state.opens[0];
      assert.equal(request.url, "https://example.test/v1/chat/completions");
      assert.equal(request.headers.Authorization, "Bearer synthetic-secret-key");
      assert.deepEqual(JSON.parse(request.body), { model, messages, max_completion_tokens: 2048, reasoning_effort: "medium", stream: true });
      assert.equal(JSON.stringify(body), before);
      assert.deepEqual(f.state.content, ["完成"]);
      assert.equal(f.state.cancels.length, 1);
    });
  }
});

test("other providers and nearby model IDs keep their requested temperature and sampling fields", async (t) => {
  for (const model of ["gpt-4o-mini", "gemini-2.5-pro", "custom-model", "gpt-6.2-sol-custom", "vendor/gpt-6.2-sol"]) {
    await t.test(model, async (t) => {
      const f = fixture(t, { status: 200, bytes: successStream });
      const body = { model, messages: [{ role: "user", content: "合成输入" }], temperature: 0.3, top_p: 0.9, logprobs: true, top_logprobs: 2 };
      const before = structuredClone(body);
      await f.run({ body });
      assert.deepEqual(JSON.parse(f.state.opens[0].body), { ...before, stream: true });
      assert.deepEqual(body, before);
      assert.equal(f.state.opens.length, 1);
    });
  }
});

test("OpenCode chat requests omit sampling options that reasoning models may reject", async (t) => {
  for (const model of ["deepseek-v4.1-flash", "minimax-m4", "glm-5.3"]) {
    await t.test(model, async (t) => {
      const f = fixture(t, { status: 200, bytes: successStream });
      const messages = Object.freeze([Object.freeze({ role: "user", content: "合成输入" })]);
      const body = Object.freeze({ model, messages, temperature: 0.3, top_p: 0.9, logprobs: true, top_logprobs: 2 });
      await f.run({ body, baseUrl: "https://opencode.ai/inference/go/openai/v1" });
      assert.deepEqual(JSON.parse(f.state.opens[0].body), { model, messages, stream: true });
      assert.equal(f.state.opens[0].url, "https://opencode.ai/inference/go/openai/v1/chat/completions");
      assert.equal(body.temperature, 0.3, "the caller's frozen input is not mutated");
    });
  }
});

test("OpenCode gateway paths other than /inference/ also omit rejected sampling options", async (t) => {
  const f = fixture(t, { status: 200, bytes: successStream });
  const messages = Object.freeze([Object.freeze({ role: "user", content: "合成输入" })]);
  const body = Object.freeze({ model: "anthropic/claude-sonnet-4.5", messages, temperature: 0.3, top_p: 0.9, logprobs: true, top_logprobs: 2, reasoning_effort: "high", max_tokens: 2000 });
  await f.run({ body, baseUrl: "https://opencode.ai/zen/v1" });
  assert.equal(f.state.opens[0].url, "https://opencode.ai/zen/v1/chat/completions");
  assert.deepEqual(JSON.parse(f.state.opens[0].body), { model: "anthropic/claude-sonnet-4.5", messages, max_tokens: 2000, stream: true });
  assert.equal(body.temperature, 0.3, "the caller's frozen input is not mutated");
});

test("known unsupported parameters use only local messages and never become context retries", async (t) => {
  for (const [code, param, expected] of [
    ["unsupported_parameter", "temperature", "UNSUPPORTED_PARAMETER"],
    ["unsupported_value", "top_p", "UNSUPPORTED_VALUE"],
    ["unsupported_parameter", "logprobs", "UNSUPPORTED_PARAMETER"],
    ["unsupported_parameter", "top_logprobs", "UNSUPPORTED_PARAMETER"],
    ["unsupported_parameter", "max_tokens", "UNSUPPORTED_PARAMETER"],
  ]) {
    await t.test(`${code}: ${param}`, async (t) => {
      const value = { error: { code, param, message: "private-provider-message synthetic-secret-key; maximum context length is 1 tokens. However, you requested 2 tokens." } };
      const f = fixture(t, { value });
      await assert.rejects(f.run(), (error) => {
        assert.equal(error.code, expected);
        assert.equal(error.status, 400);
        assert.ok(error.message.includes(param));
        assert.match(error.message, /检查 AI 模型配置/);
        assertPrivate(error);
        return true;
      });
      assert.equal(f.state.opens.length, 1);
      assert.deepEqual(f.state.content, []);
      assert.equal(f.state.cancels.length, 1);
    });
  }
});

test("unsupported errors with absent or unrecognised parameter names do not echo untrusted fields", async (t) => {
  const parameters = [undefined, "private-param-synthetic-secret-key", "temperature[private-value]", { private: "synthetic-secret-key" }];
  for (const [index, param] of parameters.entries()) {
    await t.test(`unrecognised parameter ${index + 1}`, async (t) => {
      const f = fixture(t, { value: { error: { code: "unsupported_parameter", param, message: "private-provider-message" } } });
      await assert.rejects(f.run(), (error) => {
        assert.equal(error.code, "HTTP_ERROR");
        assert.match(error.message, /HTTP 400.*模型名称.*请求参数/);
        assert.doesNotMatch(error.message, /稍后重试/);
        assertPrivate(error);
        return true;
      });
    });
  }
});

test("model_not_found reports model or account access from bounded 404 and 400 bodies", async (t) => {
  for (const status of [404, 400]) {
    await t.test(`HTTP ${status}`, async (t) => {
      const f = fixture(t, { status, chunkSize: 9, value: { error: {
        code: "model_not_found", param: "model", message: "private-model-name synthetic-secret-key",
      } } });
      await assert.rejects(f.run(), (error) => {
        assert.equal(error.code, "MODEL_NOT_FOUND");
        assert.equal(error.status, status);
        assert.match(error.message, /模型名称和账号权限/);
        assertPrivate(error);
        return true;
      });
      assert.ok(f.state.reads.length > 1);
      assert.equal(f.state.reads[0].options.expectedChunkBytes, 16 * 1024);
      assert.equal(f.state.opens.length, 1);
      assert.equal(f.state.cancels.length, 1);
    });
  }
});

test("unknown 400, 404 and 429 responses give actionable local guidance without a retry", async (t) => {
  for (const [status, guidance] of [
    [400, /模型名称.*请求参数/], [404, /服务地址和模型设置/], [429, /限流.*额度/],
  ]) {
    await t.test(`HTTP ${status}`, async (t) => {
      const f = fixture(t, { status, value: { error: { code: "unknown_error", message: "private-provider-message" } } });
      await assert.rejects(f.run(), (error) => {
        assert.equal(error.code, "HTTP_ERROR");
        assert.equal(error.status, status);
        assert.match(error.message, guidance);
        assertPrivate(error);
        return true;
      });
      assert.equal(f.state.opens.length, 1);
      if (status === 429) assert.ok(f.state.reads.length > 0);
    });
  }
});

test("a bounded multi-chunk HTTP context error becomes a safe code without exposing the provider body", async (t) => {
  const f = fixture(t, { value: { error: { code: "context_length_exceeded", message: "private-中文正文 synthetic-secret-key" } }, chunkSize: 7 });
  await assert.rejects(f.run(), (error) => {
    assert.equal(error.code, "CONTEXT_LENGTH_EXCEEDED");
    assert.equal(error.status, 400);
    assertPrivate(error);
    return true;
  });
  assert.ok(f.state.reads.length > 1);
  assert.equal(f.state.reads[0].options.expectedChunkBytes, 16 * 1024);
  assert.ok(f.state.reads.at(-1).options.expectedChunkBytes < 16 * 1024);
  assert.deepEqual(f.state.content, []);
  assert.deepEqual(f.state.thinking, []);
  assert.deepEqual(f.state.cancels, ["ai-error-test"]);
});

test("known OpenAI and Gemini input-limit messages require a real numeric overflow", async (t) => {
  const cases = [
    { error: { code: null, type: "invalid_request_error", message: "This model's maximum context length is 128000 tokens. However, you requested 140000 tokens (140000 in the messages)." } },
    { error: { message: "This model's maximum context length is 16,385 tokens. However, your messages resulted in 17,000 tokens." } },
    { error: { code: 400, status: "INVALID_ARGUMENT", message: "The input token count (1050000) exceeds the maximum number of tokens allowed (1048576)." } },
  ];
  for (const [index, value] of cases.entries()) {
    await t.test(`provider shape ${index + 1}`, async (t) => {
      const f = fixture(t, { value });
      await assert.rejects(f.run(), { code: "CONTEXT_LENGTH_EXCEEDED" });
      assert.equal(f.state.opens.length, 1, "transport itself never retries");
    });
  }
});

test("ordinary HTTP errors and ambiguous context text retain their existing safe category", async (t) => {
  const cases = [
    { value: { error: { code: "invalid_api_key", message: "private-invalid-key" } }, status: 401, expected: "INVALID_API_KEY" },
    { value: contextBody, status: 429 },
    { value: contextBody, status: 503, reads: 0 },
    { value: contextBody, status: 404 },
    { value: { error: { code: "insufficient_quota", message: "private-quota; maximum context length is 100 tokens. However, you requested 500 tokens." } }, expected: "INSUFFICIENT_QUOTA" },
    { value: { error: { type: "insufficient_quota", message: "private-quota; maximum context length is 100 tokens. However, you requested 500 tokens." } }, expected: "INSUFFICIENT_QUOTA" },
    { value: { error: { code: "invalid_request_error", message: "Please supply context to the request. private-body" } } },
    { value: { error: { message: "maximum context length is 128000 tokens. However, you requested 3000 tokens." } } },
    { value: { error: { code: 400, message: "input token count (10) exceeds the maximum number of tokens allowed (100)" } } },
    { value: { error: "context_length_exceeded private-string" } },
    { bytes: encode('{"error":{"code":"context_length_exceeded"} malformed private-body') },
    { value: null },
  ];
  for (const [index, options] of cases.entries()) {
    await t.test(`non-retryable response ${index + 1}`, async (t) => {
      const f = fixture(t, options);
      await assert.rejects(f.run(), (error) => {
        assert.equal(error.code, options.expected || "HTTP_ERROR");
        assert.equal(error.status, options.status || 400);
        assertPrivate(error);
        return true;
      });
      if (options.reads === 0) assert.equal(f.state.reads.length, 0);
      assert.deepEqual(f.state.cancels, ["ai-error-test"]);
    });
  }
});

test("oversized and invalid UTF-8 error bodies are not retained or partially classified", async (t) => {
  for (const [index, bytes] of [
    encode(JSON.stringify({ error: { ...contextBody.error, message: "private-".repeat(5000) } })),
    new Uint8Array([0xff, 0xfe, 0xfd]),
  ].entries()) {
    await t.test(`invalid body ${index + 1}`, async (t) => {
      const f = fixture(t, { bytes });
      await assert.rejects(f.run(), { code: "HTTP_ERROR", status: 400 });
      assert.ok(f.state.reads.length <= 4);
      assert.deepEqual(f.state.content, []);
      assert.equal(f.state.cancels.length, 1);
    });
  }
});

test("a failed error-body read preserves the HTTP error instead of reporting a context limit", async (t) => {
  const f = fixture(t);
  f.api.readStream = async () => { throw Object.assign(new Error("private-transport"), { code: "NETWORK_TIMEOUT" }); };
  await assert.rejects(f.run(), (error) => {
    assert.equal(error.code, "HTTP_ERROR");
    assert.equal(error.status, 400);
    assertPrivate(error);
    return true;
  });
  assert.equal(f.state.cancels.length, 1);
});

test("an unending error-body read stops at the shared two-second deadline and ignores late data", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t);
  let release;
  let entered;
  const reading = new Promise((resolve) => { entered = resolve; });
  let reads = 0;
  f.api.readStream = () => {
    reads += 1;
    entered();
    return new Promise((resolve) => { release = resolve; });
  };
  const failure = assert.rejects(f.run(), { code: "HTTP_ERROR", status: 400 });
  await reading;
  t.mock.timers.tick(2000);
  await failure;
  assert.equal(f.state.cancels.length, 1);
  release({ data: encode(JSON.stringify(contextBody)), done: false });
  await turn();
  assert.equal(reads, 1, "a late response cannot start another read after timeout");
  assert.deepEqual(f.state.content, []);
});

test("immediate empty error chunks have a call limit as well as a time limit", async (t) => {
  const f = fixture(t);
  let reads = 0;
  f.api.readStream = async () => { reads += 1; return { data: new Uint8Array(), done: false }; };
  await assert.rejects(f.run(), { code: "HTTP_ERROR", status: 400 });
  assert.equal(reads, 64);
  assert.equal(f.state.cancels.length, 1);
});

test("cancelling while inspecting an error closes its stream and does not wait for the body", async (t) => {
  const controller = new AbortController();
  const f = fixture(t);
  let release;
  let entered;
  const reading = new Promise((resolve) => { entered = resolve; });
  let reads = 0;
  f.api.readStream = () => {
    reads += 1;
    entered();
    return new Promise((resolve) => { release = resolve; });
  };
  const failure = assert.rejects(f.run({ signal: controller.signal }), { code: "CANCELLED" });
  await reading;
  controller.abort();
  await failure;
  assert.deepEqual(f.state.cancels, ["ai-error-test"]);
  release({ data: encode(JSON.stringify(contextBody)), done: false });
  await turn();
  assert.equal(reads, 1);
});

test("SSE provider errors share the narrow classifier without emitting their content", async (t) => {
  const cases = [
    [contextBody, "CONTEXT_LENGTH_EXCEEDED"],
    [{ error: { code: "insufficient_quota", message: "private-quota" } }, "INSUFFICIENT_QUOTA"],
    [{ error: { code: "unsupported_parameter", param: "temperature", message: "private-provider-message" } }, "UNSUPPORTED_PARAMETER"],
    [{ error: { code: "unsupported_value", param: "top_p", message: "private-provider-message" } }, "UNSUPPORTED_VALUE"],
    [{ error: { code: "model_not_found", message: "private-model-name" } }, "MODEL_NOT_FOUND"],
    [{ error: { code: "unsupported_value", param: "private-param", message: "private-provider-message" } }, "INVALID_RESPONSE"],
  ];
  for (const [index, [value, expected]] of cases.entries()) {
    await t.test(`stream error ${index + 1}`, async (t) => {
      const f = fixture(t, { status: 200, bytes: encode(`data: ${JSON.stringify(value)}\n\n`), chunkSize: 11 });
      await assert.rejects(f.run(), (error) => {
        assert.equal(error.code, expected);
        assertPrivate(error);
        return true;
      });
      assert.deepEqual(f.state.content, []);
      assert.deepEqual(f.state.thinking, []);
      assert.equal(f.state.cancels.length, 1);
    });
  }
});

test("successful SSE text and reasoning still decode normally across UTF-8 chunks", async (t) => {
  const events = [
    { choices: [{ delta: { reasoning_content: "先核对" } }] },
    { choices: [{ delta: { content: "完成分析" }, finish_reason: "stop" }] },
  ].map((value) => `data: ${JSON.stringify(value)}\n\n`).join("") + "data: [DONE]\n\n";
  const f = fixture(t, { status: 200, bytes: encode(events), chunkSize: 7 });
  assert.deepEqual(await f.run(), { finishReason: "stop" });
  assert.deepEqual(f.state.content, ["完成分析"]);
  assert.deepEqual(f.state.thinking, ["先核对"]);
  assert.equal(f.state.cancels.length, 1);
});

test("provider authentication, permission, rate limit and billing errors show status and safe category", async (t) => {
  for (const [status, providerCode, expected] of [
    [401, "invalid_api_key", "INVALID_API_KEY"],
    [403, "permission_denied", "API_ACCESS_DENIED"],
    [402, "insufficient_balance", "INSUFFICIENT_QUOTA"],
    [429, "insufficient_quota", "INSUFFICIENT_QUOTA"],
    [429, "rate_limit_exceeded", "RATE_LIMITED"],
  ]) {
    await t.test(providerCode, async t => {
      const f = fixture(t, { status, value: { error: { code: providerCode, message: "private-provider-message synthetic-secret-key" } }, chunkSize: 11 });
      await assert.rejects(f.run(), error => {
        assert.equal(error.code, expected);
        assert.equal(error.status, status);
        assert.match(error.message, new RegExp(`HTTP ${status}.*${expected}`));
        assertPrivate(error);
        return true;
      });
      assert.equal(f.state.opens.length, 1);
      assert.equal(f.state.cancels.length, 1);
    });
  }
});

test("GET models uses the draft endpoint/key and deduplicates model IDs without mutating drafts", async t => {
  const f = fixture(t, { status: 200, chunkSize: 17, value: { data: [
    { id: "z-model" }, { id: "a-model" }, { id: "a-model" }, { id: "中文模型" }, { id: "" }, { id: 42 }, { id: "bad\nmodel" },
  ] } });
  const draft = Object.freeze({ aiBaseUrl: "https://example.test/compat/v1/", aiApiKey: "synthetic-secret-key", aiModel: "original" });
  assert.deepEqual(await listAiModels(draft), ["a-model", "z-model", "中文模型"].sort((a,b) => a.localeCompare(b)).map(id => ({ id, protocol: null })));
  assert.deepEqual(f.state.opens[0], {
    url: "https://example.test/compat/v1/models", method: "GET", timeoutMs: 20000,
    maxResponseBytes: 16 * 1024 * 1024, headers: { Accept: "application/json", Authorization: "Bearer synthetic-secret-key" },
  });
  assert.deepEqual(f.state.cancels, ["ai-error-test"]);
  assert.equal(draft.aiModel, "original");
});
test("large catalog parses beyond 4096 short reads without leaking untrusted model attributes", async t => {
  const f = fixture(t, { status: 200, chunkSize: 211, value: { data: [
    { id: "large", context_window: 4194304, description: "x".repeat(1100000), price: 3 },
    { id: "large", max_output_tokens: "393216", recommended_api: "responses" },
    { id: "large", context_length: 8000000, max_output_tokens: -1 },
  ] } });
  assert.deepEqual(await listAiModels({ aiBaseUrl: "https://example.test/v1", aiApiKey: "fake" }),
    [{ id: "large", protocol: "responses", aiModelContext: 4194304, aiModelOutput: 393216 }]);
  assert.ok(f.state.reads.length > 4096);
});

test("JSON fallback accepts long Chat and Responses replies; usage is counted once, not including reasoning twice", async t => {
  const content = "🌿正文".repeat(32000);
  for (const protocol of ["chat", "responses"]) await t.test(protocol, async t => {
    const value = protocol === "chat" ? {
      choices: [{ message: { content }, finish_reason: "stop" }], usage: { prompt_tokens: 400, completion_tokens: 100, completion_tokens_details: { reasoning_tokens: 90 } },
    } : { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: content }] }], usage: { input_tokens: 400, output_tokens: 100 } };
    const f = fixture(t, { value, status: 200, chunkSize: 331 });
    assert.deepEqual(await f.run({ protocol }), { finishReason: "stop", totalTokens: 500 });
    assert.equal(f.state.content.join(""), content);
    assert.equal(f.state.cancels.length, 1);
  });
});

test("stream usage accepts a terminal Chat chunk or Responses event, and incomplete accounting stays hidden", async t => {
  let now = 10;
  const meter = mergeMeter(() => now);
  for (const protocol of ["chat", "responses"]) await t.test(protocol, async t => {
    const usage = { total_tokens: 500 };
    const events = protocol === "chat" ? [
      { choices: [{ delta: { content: "ok" }, finish_reason: "stop" }], usage }, { choices: [], usage },
    ] : [{ type: "response.output_text.delta", delta: "ok" }, { type: "response.completed", response: { status: "completed", usage } }];
    const f = fixture(t, { status: 200, bytes: encode(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join("")), chunkSize: 11 });
    meter.start(); meter.record(await f.run({ protocol }));
  });
  now += 2160;
  assert.deepEqual(meter.snapshot(), { requests: 2, seconds: 2.2, tokens: 1000 });
  meter.start(); meter.record({ totalTokens: "negative" });
  assert.equal(meter.snapshot().tokens, null);
});

test("empty bridge reads stop, SSE heartbeats are ignored and null events fail safely", async t => {
  const stalled = fixture(t, { status: 200, chunkSize: 0 });
  await assert.rejects(stalled.run(), { code: "INCOMPLETE_STREAM" });
  assert.equal(stalled.state.reads.length, 33);
  assert.equal(stalled.state.cancels.length, 1);
  const live = fixture(t, { status: 200, bytes: encode("data:  \n\n".repeat(1024) + new TextDecoder().decode(successStream)) });
  assert.equal((await live.run()).finishReason, "stop");
  assert.deepEqual(live.state.content, ["完成"]);
  await assert.rejects(fixture(t, { status: 200, bytes: encode("data: null\n\n") }).run(), { code: "INVALID_RESPONSE" });
});

test("malformed unbounded line and multiline event are cancelled before parsing; long streams are not capped in aggregate", async t => {
  for (const frame of ["x".repeat(9000000), ("data: " + "x".repeat(64000) + "\n").repeat(140)]) {
    const f = fixture(t, { status: 200, bytes: encode(frame), chunkSize: 65536 });
    await assert.rejects(f.run(), { code: "QUOTA_EXCEEDED" });
    assert.equal(f.state.cancels.length, 1);
  }
  const chunk = `data: ${JSON.stringify({ choices: [{ delta: { content: "x".repeat(65536) } }] })}\n\n`;
  const f = fixture(t, { status: 200, bytes: encode(chunk.repeat(140) + "data: [DONE]\n\n"), chunkSize: 65536 });
  await f.run();
  assert.equal(f.state.content.length, 140);
});

test("model-list failure uses the same safe diagnostics", async t => {
  const f = fixture(t, { status: 429, value: { error: { code: "insufficient_quota", message: "private-provider-message synthetic-secret-key" } } });
  await assert.rejects(listAiModels({ aiBaseUrl: "https://example.test/v1", aiApiKey: "synthetic-secret-key" }), error => {
    assert.equal(error.code, "INSUFFICIENT_QUOTA");
    assertPrivate(error);
    return true;
  });
  assert.equal(f.state.cancels.length, 1);
});

test("HTTP 200 JSON gateway errors still provide a safe diagnostic instead of reporting a broken stream", async t => {
  const f = fixture(t, { status: 200, bytes: encode(JSON.stringify({ error: { code: "insufficient_quota", message: "private-provider-message" } }, null, 2)), chunkSize: 8 });
  await assert.rejects(f.run(), error => {
    assert.equal(error.code, "INSUFFICIENT_QUOTA");
    assertPrivate(error);
    return true;
  });
  assert.equal(f.state.cancels.length, 1);
});

test("unknown typed gateway errors keep only a bounded provider type", async t => {
  for (const [label, bytes] of [
    ["JSON body", encode(JSON.stringify({ type: "error", error: { type: "UpstreamGatewayError", message: "private-provider-message synthetic-secret-key" } }))],
    ["SSE event", encode(`data: ${JSON.stringify({ type: "error", error: { type: "UpstreamGatewayError", message: "private-provider-message" } })}\n\n`)],
  ]) {
    await t.test(label, async (t) => {
      const f = fixture(t, { status: 200, bytes });
      await assert.rejects(f.run(), error => {
        assert.equal(error.code, "PROVIDER_ERROR");
        assert.match(error.message, /UpstreamGatewayError/);
        assertPrivate(error);
        return true;
      });
      assert.equal(f.state.cancels.length, 1);
    });
  }
});

test("model_rejected_request becomes an actionable error without provider text", async t => {
  for (const [value, expectedHint] of [
    [{ error: { type: "model_rejected_request", message: "Invalid value for 'temperature'. private-provider-message" } }, "temperature"],
    [{ error: { type: "model_rejected_request", message: "private-provider-message synthetic-secret-key" } }, null],
  ]) {
    await t.test(expectedHint || "no hint", async (t) => {
      const f = fixture(t, { status: 200, value });
      await assert.rejects(f.run(), error => {
        assert.equal(error.code, "MODEL_REJECTED");
        assert.match(error.message, /模型拒绝/);
        if (expectedHint) assert.match(error.message, new RegExp(expectedHint));
        assertPrivate(error);
        return true;
      });
      assert.equal(f.state.cancels.length, 1);
    });
  }
});

test("a plain JSON completion body is accepted when a gateway ignores stream:true", async t => {
  const f = fixture(t, { status: 200, bytes: encode(JSON.stringify({
    choices: [{ message: { role: "assistant", content: "完成" }, finish_reason: "stop" }],
  })) });
  assert.deepEqual(await f.run(), { finishReason: "stop" });
  assert.deepEqual(f.state.content, ["完成"]);
  assert.equal(f.state.cancels.length, 1);
});

test("OpenCode Go typed gateway errors identify the access requirement without exposing provider text", async t => {
  for (const [status, value, expected] of [
    [400, { type: "MissingSessionID", message: "private-provider-message synthetic-secret-key" }, "MISSING_PROVIDER_SESSION"],
    [400, { error: { type: "MissingSessionID", message: "private-provider-message" } }, "MISSING_PROVIDER_SESSION"],
    [403, { error: { type: "EntitlementError", message: "private-provider-message" } }, "SUBSCRIPTION_REQUIRED"],
  ]) {
    await t.test(expected, async t => {
      const f = fixture(t, { status, value });
      await assert.rejects(f.run(), error => {
        assert.equal(error.code, expected);
        assert.match(error.message, new RegExp(`HTTP ${status}`));
        assertPrivate(error);
        return true;
      });
      assert.equal(f.state.cancels.length, 1);
    });
  }
});

const responseEvents = (...events) => encode(events.map(event =>
  `event: ${event.type}\r\ndata: ${JSON.stringify(event)}\r\n\r\n`).join(""));
const completed = { type: "response.completed", response: { status: "completed" } };

test("Responses sends the native text input shape, requests no server-side storage, and emits only deltas across UTF-8 chunks", async t => {
  const f = fixture(t, { status: 200, chunkSize: 7, bytes: responseEvents(
    { type: "response.created", response: { status: "in_progress" } },
    { type: "response.reasoning_summary_text.delta", delta: "公开总结" },
    { type: "response.reasoning_summary_text.done", text: "公开总结" },
    { type: "response.reasoning_text.delta", delta: "private-raw-reasoning" },
    { type: "response.output_text.delta", delta: "完" },
    { type: "response.output_text.delta", delta: "成" },
    { type: "response.output_text.done", text: "完成" },
    { ...completed, response: { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "完成" }] }] } },
  ) });
  const messages = Object.freeze([{ role: "system", content: "分析" }, { role: "user", content: "合成输入" }].map(Object.freeze));
  const body = Object.freeze({ model: "subq-savant-1.4-free", messages, temperature: 0.3, top_p: 0.9, max_completion_tokens: 2000, stream: false });
  assert.deepEqual(await f.run({ protocol: "responses", body, baseUrl: "https://opencode.ai/inference/go/openai/v1/" }), { finishReason: "stop" });
  assert.deepEqual(f.state.content, ["完", "成"]);
  assert.deepEqual(f.state.thinking, ["公开总结"]);
  assert.deepEqual(f.state.opens, [{
    url: "https://opencode.ai/inference/go/openai/v1/responses",
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer synthetic-secret-key" },
    body: JSON.stringify({ model: body.model, input: messages, stream: true, store: false, max_output_tokens: 2000 }),
  }]);
  assert.deepEqual(f.state.cancels, ["ai-error-test"]);
});

test("non-streaming Responses distinguishes output exhaustion from filtering and unknown interruptions", async t => {
  for (const reason of ["content_filter", "max_output_tokens", "other", undefined]) {
    await t.test(String(reason), async t => {
      const f = fixture(t, { status: 200, value: { object: "response", status: "incomplete", output_text: "[]", incomplete_details: { reason } } });
      const run = f.run({ protocol: "responses" });
      if (reason === "content_filter") assert.equal((await run).finishReason, "content_filter");
      else if (reason === "max_output_tokens") assert.equal((await run).finishReason, "length");
      else await assert.rejects(run, { code: "INCOMPLETE_STREAM" });
      assert.equal(f.state.opens.length, 1);
      assert.equal(f.state.cancels.length, 1);
    });
  }
});

test("Responses preserves known incomplete reasons but rejects missing and mismatched terminal events", async t => {
  for (const [reason, finishReason] of [["max_output_tokens", "length"], ["content_filter", "content_filter"]]) {
    await t.test(reason, async t => {
      const f = fixture(t, { status: 200, bytes: responseEvents(
        { type: "response.output_text.delta", delta: "partial" },
        { type: "response.incomplete", response: { status: "incomplete", incomplete_details: { reason } } },
      ) });
      assert.deepEqual(await f.run({ protocol: "responses" }), { finishReason });
      assert.equal(f.state.cancels.length, 1);
    });
  }
  for (const [index, bytes] of [
    responseEvents({ type: "response.output_text.delta", delta: "not finished" }),
    encode("data: [DONE]\n\n"),
    responseEvents({ type: "response.incomplete", response: { status: "incomplete", incomplete_details: { reason: "unknown_reason" } } }),
    successStream,
  ].entries()) {
    await t.test(`incomplete ${index}`, async t => {
      const f = fixture(t, { status: 200, bytes });
      await assert.rejects(f.run({ protocol: "responses" }), { code: "INCOMPLETE_STREAM" });
      assert.equal(f.state.cancels.length, 1);
      assert.equal(f.state.opens.length, 1);
    });
  }
  const f = fixture(t, { status: 200, bytes: responseEvents({ type: "response.completed", response: { status: "failed" } }) });
  await assert.rejects(f.run({ protocol: "responses" }), { code: "INVALID_RESPONSE" });
  assert.equal(f.state.cancels.length, 1);
});

test("Responses error and refusal events report safe diagnostics without emitting provider details or retrying", async t => {
  for (const [event, code] of [
    [{ type: "error", code: "invalid_api_key", message: "private-key-msg" }, "INVALID_API_KEY"],
    [{ type: "error", code: "unsupported_parameter", param: "store", message: "private-error" }, "UNSUPPORTED_PARAMETER"],
    [{ type: "response.failed", response: { status: "failed", error: { code: "insufficient_quota", message: "private-quota" } } }, "INSUFFICIENT_QUOTA"],
    [{ type: "response.failed", response: { status: "failed", error: { code: "context_length_exceeded", message: "private-limit" } } }, "CONTEXT_LENGTH_EXCEEDED"],
    [{ type: "response.refusal.delta", delta: "private-refusal" }, "AI_REFUSAL"],
    [{ type: "response.completed", response: { status: "completed", output: [{ type: "message", content: [{ type: "refusal", refusal: "private-refusal" }] }] } }, "AI_REFUSAL"],
  ]) {
    await t.test(code, async t => {
      const f = fixture(t, { status: 200, bytes: responseEvents(event), chunkSize: 11 });
      await assert.rejects(f.run({ protocol: "responses" }), error => {
        assert.equal(error.code, code);
        assertPrivate(error);
        return true;
      });
      assert.deepEqual(f.state.content, []);
      assert.deepEqual(f.state.thinking, []);
      assert.equal(f.state.opens.length, 1);
      assert.equal(f.state.cancels.length, 1);
    });
  }
});

test("OpenCode catalog uses the documented /v1/models URL, filters non-text models and reads protocol hints without trusting metadata URLs", async t => {
  const value = { data: [
    { id: "subq-savant-1.4-free", type: "chat", recommended_api: "responses", api: { responses: { base_url: "https://other.example.test/v1" } } },
    { id: "deepseek-model", type: "chat", recommended_api: "chat-completions" },
    { id: "anthropic-model", type: "chat", recommended_api: "messages" },
    { id: "responses-only", api: { responses: {} } },
    { id: "dual-model", api: { "chat-completions": {}, responses: {} } },
    { id: "text-embedding", type: "embedding", recommended_api: "embeddings" },
    { id: "decision-model", type: "decision", recommended_api: "systemone" },
  ] };
  for (const [base, expectedUrl] of [
    ["https://opencode.ai/inference/go/openai/v1/", "https://opencode.ai/inference/go/v1/models"],
    ["https://opencode.ai/inference/openai/v1", "https://opencode.ai/inference/v1/models"],
    ["https://opencode.ai.example.test/inference/go/openai/v1", "https://opencode.ai.example.test/inference/go/openai/v1/models"],
    ["https://opencode.ai:444/inference/go/openai/v1", "https://opencode.ai:444/inference/go/openai/v1/models"],
  ]) {
    await t.test(base, async t => {
      const f = fixture(t, { status: 200, value, chunkSize: 19 });
      assert.deepEqual(await listAiModels({ aiBaseUrl: base, aiApiKey: "synthetic-secret-key" }), [
        { id: "anthropic-model", protocol: "messages" },
        { id: "deepseek-model", protocol: "chat-completions" },
        { id: "dual-model", protocol: null },
        { id: "responses-only", protocol: "responses" },
        { id: "subq-savant-1.4-free", protocol: "responses" },
      ]);
      assert.equal(f.state.opens.length, 1);
      assert.equal(f.state.opens[0].url, expectedUrl);
      assert.equal(f.state.cancels.length, 1);
    });
  }
});

test("OpenCode Go reports Beam privacy requirements without masking specific HTTP errors", async t => {
  const go = "https://opencode.ai/inference/go";
  const model = "beam-contributor";
  const cases = [
    [400, go, model, "invalid_request_error", "MODEL_PRIVACY_REQUIREMENT"],
    [403, go, model, "permission_denied", "MODEL_PRIVACY_REQUIREMENT"],
    [400, "https://opencode.ai/inference", model, "invalid_request_error", "HTTP_ERROR"],
    [400, "https://opencode.ai.example.test/inference/go", model, "invalid_request_error", "HTTP_ERROR"],
    [400, go, "glm-5.4", "invalid_request_error", "HTTP_ERROR"],
    [400, go, model, "MissingSessionID", "MISSING_PROVIDER_SESSION"],
    [401, go, model, "invalid_api_key", "INVALID_API_KEY"],
    [403, go, model, "EntitlementError", "SUBSCRIPTION_REQUIRED"],
  ];
  for (const [status, baseUrl, id, type, code] of cases) {
    await t.test(`${status} ${baseUrl} ${id} ${type}`, async t => {
      const response = fixture(t, {
        status, value: { error: { type, message: "private-provider-message synthetic-secret-key" } },
      });
      await assert.rejects(response.run({
        baseUrl,
        body: { model: id, messages: [{ role: "user", content: "Reply only with OK." }] },
      }), error => {
        assert.equal(error.status, status);
        assert.equal(error.code, code);
        if (code === "MODEL_PRIVACY_REQUIREMENT") {
          assert.match(error.message, /设置 → 隐私.*允许将请求数据用于训练/);
        }
        assert.doesNotMatch(error.message, /private-provider-message|synthetic-secret-key/);
        return true;
      });
      assert.equal(response.state.opens.length, 1);
    });
  }
});

test("only official OpenCode Go catalogs can mark models with privacy requirements", async t => {
  const value = { data: [
    { id: "beam-contributor", recommended_api: "chat-completions", go: { training: true, limited_regions: true } },
    { id: "glm-5.4", recommended_api: "chat-completions", go: { training: false, limited_regions: false } },
  ] };
  for (const [baseUrl, expected] of [
    ["https://opencode.ai/inference/go/openai/v1", { trainingData: true, regionRestricted: true }],
    ["https://opencode.ai/zen/go/v1", { trainingData: true, regionRestricted: true }],
    ["https://opencode.ai.example.test/inference/go", {}],
  ]) {
    await t.test(baseUrl, async t => {
      fixture(t, { status: 200, value });
      assert.deepEqual(await listAiModels({ aiBaseUrl: baseUrl, aiApiKey: "synthetic-secret-key" }), [
        { id: "beam-contributor", protocol: "chat-completions", ...expected },
        { id: "glm-5.4", protocol: "chat-completions" },
      ]);
    });
  }
});

test("the native RPC INVALID_REQUEST rejection is distinct from a provider HTTP error", async t => {
  const f = fixture(t, { status: 200, value: { data: [] } });
  f.api.openStream = async () => { throw Object.assign(new Error("private-rpc-detail"), { code: "INVALID_REQUEST" }); };
  await assert.rejects(listAiModels({ aiBaseUrl: "https://example.test/v1", aiApiKey: "synthetic-secret-key" }), error => {
    assert.equal(error.code, "INVALID_REQUEST");
    assert.match(error.message, /ToolBox 未接受/);
    assert.equal(error.status, undefined);
    assertPrivate(error);
    return true;
  });
  assert.deepEqual(f.state.cancels, []);
});

test("future authorized integration can explicitly supply origin-bound session metadata without changing authentication or client identity", async t => {
  const f = fixture(t, { status: 200, bytes: responseEvents(
    { type: "response.output_text.delta", delta: "OK" }, completed,
  ) });
  await f.run({ protocol: "responses", sessionContext: {
    origin: "https://example.test", headerName: "X-Example-Session", id: "official-session-123",
  } });
  assert.deepEqual(f.state.opens[0].headers, {
    "Content-Type": "application/json", Authorization: "Bearer synthetic-secret-key", "X-Example-Session": "official-session-123",
  });
  assert.equal(f.state.opens.length, 1);
  assert.equal(f.state.cancels.length, 1);
});

test("session metadata rejects other origins, authentication/client-identity headers, and malformed identifiers before any request", async t => {
  const valid = { origin: "https://example.test", headerName: "X-Example-Session", id: "valid-session" };
  for (const [name, context] of [
    ["other origin", { ...valid, origin: "https://other.example.test" }],
    ["different port", { ...valid, origin: "https://example.test:444" }],
    ["URL instead of origin", { ...valid, origin: "https://example.test/v1" }],
    ["authorization", { ...valid, headerName: "Authorization" }],
    ["cookie", { ...valid, headerName: "Cookie" }],
    ["client identity", { ...valid, headerName: "User-Agent" }],
    ["malformed field", { ...valid, headerName: "X-Example-Session\nAuthorization" }],
    ["malformed identifier", { ...valid, id: "valid\nprivate-value" }],
    ["long identifier", { ...valid, id: "z".repeat(129) }],
    ["missing context", false],
  ]) {
    await t.test(name, async t => {
      const f = fixture(t, { status: 200, bytes: successStream });
      await assert.rejects(f.run({ sessionContext: context }), { code: "INVALID_SESSION_CONTEXT" });
      assert.deepEqual(f.state.opens, []);
    });
  }
});

test("reasoning effort forwards reasoning_effort on Chat and reasoning.effort on Responses, omitting auto", async (t) => {
  const messages = [{ role: "user", content: "测试" }];
  assert.equal(Object.hasOwn(completionBody({ aiModel: "o3-mini", aiReasoningEffort: "auto" }, messages), "reasoning_effort"), false);
  assert.equal(completionBody({ aiModel: "o3-mini", aiReasoningEffort: "high" }, messages).reasoning_effort, "high");

  const chat = fixture(t, { status: 200, bytes: successStream });
  await chat.run({ body: completionBody({ aiModel: "gpt-6.2-sol", aiReasoningEffort: "xhigh" }, messages) });
  assert.equal(JSON.parse(chat.state.opens[0].body).reasoning_effort, "xhigh");

  const resp = fixture(t, { status: 200, bytes: responseEvents(
    { type: "response.output_text.delta", delta: "OK" }, completed,
  ) });
  await resp.run({
    protocol: "responses",
    body: completionBody({ aiModel: "gpt-6.2-sol", aiReasoningEffort: "low" }, messages),
  });
  assert.deepEqual(JSON.parse(resp.state.opens[0].body).reasoning, { effort: "low" });
  assert.equal(Object.hasOwn(JSON.parse(resp.state.opens[0].body), "reasoning_effort"), false);

  const respAuto = fixture(t, { status: 200, bytes: responseEvents(
    { type: "response.output_text.delta", delta: "OK" }, completed,
  ) });
  await respAuto.run({
    protocol: "responses",
    body: completionBody({ aiModel: "gpt-6.2-sol", aiReasoningEffort: "auto" }, messages),
  });
  assert.equal(Object.hasOwn(JSON.parse(respAuto.state.opens[0].body), "reasoning"), false);
});

test("OpenCode catalog and provider roots route all supported text protocols", () => {
  for (const root of ["/inference", "/inference/go"]) {
    for (const suffix of ["", "/v1", "/openai/v1", "/anthropic/v1"]) {
      const base = `https://opencode.ai${root}${suffix}/`;
      assert.equal(assertAiUrl(base, "models"), `https://opencode.ai${root}/v1/models`);
      assert.equal(assertAiUrl(base, "chat/completions"), `https://opencode.ai${root}/openai/v1/chat/completions`);
      assert.equal(assertAiUrl(base, "responses"), `https://opencode.ai${root}/openai/v1/responses`);
      assert.equal(assertAiUrl(base, "messages"), `https://opencode.ai${root}/anthropic/v1/messages`);
    }
  }
  assert.equal(assertAiUrl("https://opencode.ai/zen/v1", "chat/completions"), "https://opencode.ai/zen/v1/chat/completions");
  assert.equal(assertAiUrl("https://opencode.ai.example.test/inference/go", "messages"), "https://opencode.ai.example.test/inference/go/messages");
});

test("OpenCode routes Anthropic Messages models to /anthropic/v1/messages and flags unsupported Gemini models", async t => {
  const sseBytes = (events) => new TextEncoder().encode(
    events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""),
  );
  const f = fixture(t, {
    status: 200,
    bytes: sseBytes([
      { type: "message_start", message: { usage: { input_tokens: 12 } } },
      { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Step 1" } },
      { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "OK" } },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 4 } },
      { type: "message_stop" },
    ]),
  });
  const res = await f.run({
    protocol: "messages",
    baseUrl: "https://opencode.ai/inference/go/openai/v1",
    body: completionBody({ aiModel: "claude-haiku-5-5", aiReasoningEffort: "high" }, [
      { role: "system", content: "Be brief." },
      { role: "user", content: "Reply OK." },
    ]),
  });
  assert.deepEqual(res, { finishReason: "stop", totalTokens: 16 });
  assert.equal(f.state.opens[0].url, "https://opencode.ai/inference/go/anthropic/v1/messages");
  const reqBody = JSON.parse(f.state.opens[0].body);
  assert.equal(reqBody.system, "Be brief.");
  assert.deepEqual(reqBody.messages, [{ role: "user", content: "Reply OK." }]);
  assert.equal(reqBody.max_tokens, 8192);
  assert.equal(Object.hasOwn(reqBody, "temperature"), false);
  assert.equal(Object.hasOwn(reqBody, "reasoning_effort"), false);
  assert.equal(f.state.opens[0].headers["anthropic-version"], "2023-06-01");
  assert.equal(f.state.opens[0].headers["x-api-key"], "synthetic-secret-key");
  assert.deepEqual(f.state.thinking, ["Step 1"]);
  assert.deepEqual(f.state.content, ["OK"]);

  // Switching back to Chat Completions from an /anthropic/v1 base uses /openai/v1
  const back = fixture(t, { status: 200, bytes: new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Hi"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n') });
  await back.run({
    protocol: "chat-completions",
    baseUrl: "https://opencode.ai/inference/go/anthropic/v1",
    body: completionBody({ aiModel: "deepseek-v4.1-flash", aiReasoningEffort: "high" }, [{ role: "user", content: "Hi" }]),
  });
  assert.equal(back.state.opens[0].url, "https://opencode.ai/inference/go/openai/v1/chat/completions");
  assert.equal(Object.hasOwn(JSON.parse(back.state.opens[0].body), "reasoning_effort"), false);

  // Legacy /zen/ catalog normalization and Gemini unsupportedProtocol flagging
  const cat = fixture(t, {
    status: 200,
    value: { data: [
      { id: "gemini-4-argon", name: "Gemini 4 Argon", type: "chat", recommended_api: "interactions", api: { interactions: {}, "generate-content": {} } },
      { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", type: "chat", recommended_api: "messages", api: { messages: {} } },
    ] },
  });
  const list = await listAiModels({ aiBaseUrl: "https://opencode.ai/zen/go/openai/v1", aiApiKey: "synthetic-secret-key" });
  assert.equal(cat.state.opens[0].url, "https://opencode.ai/zen/go/v1/models");
  assert.deepEqual(list, [
    { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", protocol: "messages" },
    { id: "gemini-4-argon", name: "Gemini 4 Argon", protocol: null, unsupportedProtocol: "interactions" },
  ]);

  // 400 endpoint mismatch surfaces PROTOCOL_MISMATCH
  const mismatch = fixture(t, {
    status: 400,
    value: { error: { type: "invalid_request_error", message: "This model is not supported on this endpoint. Please use the responses endpoint." } },
  });
  await assert.rejects(mismatch.run({ protocol: "chat-completions", body: completionBody({ aiModel: "gpt-6-luna" }, [{ role: "user", content: "hi" }]) }),
    (err) => err.code === "PROTOCOL_MISMATCH");
});
