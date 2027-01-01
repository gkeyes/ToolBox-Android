import { isGpt62Model, modelLimits, normalizeAiReasoningEffort, resolveAiOutputLimit } from "./ai-context.mjs";
import { modelProtocol, normalizeAiApiProtocol, unsupportedModelProtocol } from "./ai-protocol.mjs";

function isOpenCodeGo(url) {
  return url.origin === "https://opencode.ai" && /^\/(?:inference|zen)\/go\//.test(url.pathname);
}

export function assertAiUrl(baseUrl, resource = "chat/completions") {
  let url;
  try { url = new URL(baseUrl); } catch { throw new Error("请输入有效的 AI HTTPS 服务地址。"); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("请使用不含账号、查询参数或片段的 HTTPS 服务地址。");
  }
  let path = url.pathname.replace(/\/+$/, "");
  // Console/Go publishes a provider-neutral catalog, not a text-generation
  // endpoint. Do not accept arbitrary catalog URLs or cross-origin redirects
  // from model metadata; all requests use the configured service origin.
  if (url.origin === "https://opencode.ai") {
    const inferenceRoot = /^(\/inference(?:\/go)?)(?:\/(?:openai|anthropic))?(?:\/v1)?$/.exec(path)?.[1];
    const zenRoot = /^(\/zen(?:\/go)?)\/(?:openai|anthropic)\/v1$/.exec(path)?.[1];
    const root = inferenceRoot || zenRoot;
    if (root) {
      if (resource === "models") path = `${root}/v1`;
      else if (resource === "messages") path = `${root}/anthropic/v1`;
      else if (resource === "chat/completions" || resource === "responses") path = `${root}/openai/v1`;
    }
  }
  url.pathname = `${path}/${resource}`;
  return url.href;
}

const SAFE_PARAMETERS = new Set([
  "model", "messages", "temperature", "top_p", "logprobs", "top_logprobs",
  "max_tokens", "max_completion_tokens", "reasoning_effort", "response_format", "stream", "stream_options",
  "input", "max_output_tokens", "store", "instructions", "reasoning",
]);

export class AiServiceError extends Error {}
function safeError(code, status, parameter, detail) {
  const param = SAFE_PARAMETERS.has(parameter) ? parameter : "请求";
  const messages = {
    CANCELLED: "AI 请求已停止。",
    PERMISSION_DENIED: "请在小工具权限中开启网络访问。",
    NETWORK_TIMEOUT: "AI 服务响应超时，请稍后重试。",
    QUOTA_EXCEEDED: "可用资源不足，无法继续接收 AI 响应，请稍后重试。",
    INVALID_RESPONSE: "AI 服务返回的数据格式无效。",
    INVALID_REQUEST: "ToolBox 未接受本次 AI 网络请求，请检查服务地址或更新 ToolBox 和 NextFlux。",
    INVALID_SESSION_CONTEXT: "AI 会话元数据与当前服务地址不匹配或格式无效。",
    INCOMPLETE_STREAM: "AI 响应意外中断，请重新生成。",
    AI_REFUSAL: "AI 模型拒绝生成该内容，请检查请求或选择其他模型。",
    NETWORK_BLOCKED: "AI 服务连接失败，请检查 HTTPS 地址。",
    CONTEXT_LENGTH_EXCEEDED: "本次输入超过 AI 服务的上下文容量，请调低模型上下文设置后重试。",
    UNSUPPORTED_PARAMETER: `当前模型不支持 ${param} 参数，请检查 AI 模型配置或更新应用。`,
    UNSUPPORTED_VALUE: `当前模型不接受 ${param} 的参数值，请检查 AI 模型配置或更新应用。`,
    MODEL_NOT_FOUND: "模型不存在或当前 API Key 无权使用，请检查模型名称和账号权限。",
    INVALID_API_KEY: "API Key 无效或已失效，请检查服务商的密钥。",
    INSUFFICIENT_QUOTA: "AI 账户额度不足或已达到余额/账单上限，请充值或切换模型配置。",
    RATE_LIMITED: "AI 服务请求频率达到上限，请稍后重试。",
    API_ACCESS_DENIED: "服务商拒绝访问，请检查 API Key 的模型权限及账户状态。",
    SERVICE_UNAVAILABLE: "AI 服务暂不可用，请稍后重试。",
    MISSING_PROVIDER_SESSION: "服务要求客户端会话标识。NextFlux 只对 OpenCode 官方接口自动发送会话标识；请检查服务地址后重试。",
    SUBSCRIPTION_REQUIRED: "此 API Key 没有所请求的订阅权限，请确认服务方案与密钥归属。",
    MODEL_PRIVACY_REQUIREMENT: "Beam Contributor 需要在 OpenCode 工作区的「设置 → 隐私」开启「允许将请求数据用于训练的付费端点」。该模型还受地区限制。",
    PROTOCOL_MISMATCH: "当前模型与所选接口协议不匹配，请在模型列表重新选择或切换「接口协议」后重试。",
    PROVIDER_ERROR: "AI 服务返回错误。",
    MODEL_REJECTED: "AI 模型拒绝了本次请求，请检查所选模型、协议和参数设置后重试。",
  };
  const classified = ["CONTEXT_LENGTH_EXCEEDED", "UNSUPPORTED_PARAMETER", "UNSUPPORTED_VALUE", "MODEL_NOT_FOUND",
    "INVALID_API_KEY", "INSUFFICIENT_QUOTA", "RATE_LIMITED", "API_ACCESS_DENIED", "SERVICE_UNAVAILABLE", "MISSING_PROVIDER_SESSION", "SUBSCRIPTION_REQUIRED", "MODEL_PRIVACY_REQUIREMENT", "PROTOCOL_MISMATCH", "PROVIDER_ERROR", "MODEL_REJECTED"].includes(code);
  const httpMessage = status === 401 ? "AI API Key 无效或鉴权失败（HTTP 401），请检查设置。"
    : status === 403 ? "AI 服务拒绝访问（HTTP 403），请检查模型权限及账户状态。"
    : status === 402 ? "AI 服务要求付款（HTTP 402），请检查余额和账单。"
    : status === 400 || status === 422 ? `AI 服务未接受请求（HTTP ${status}），请检查模型名称、请求参数和接口兼容性。`
    : status === 404 ? "AI 服务地址或模型不可用（HTTP 404），请检查服务地址和模型设置。"
    : status === 429 ? "AI 服务限流或可用额度不足（HTTP 429），请检查额度或稍后重试。"
    : status >= 500 ? `AI 服务端异常（HTTP ${status}），请稍后重试。`
    : `AI 服务请求失败（HTTP ${status}），请稍后重试。`;
  const safeDetail = typeof detail === "string" && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(detail) ? detail : "";
  const error = new AiServiceError(status && !classified ? httpMessage :
    (messages[code] || "无法连接 AI 服务，请检查网络和设置后重试。") +
    (classified ? `（${status ? `HTTP ${status} · ` : ""}${safeDetail ? `${safeDetail} · ` : ""}${code}）` : ""));
  error.code = status && !classified ? "HTTP_ERROR" : (Object.hasOwn(messages, code) ? code : "NETWORK_UNAVAILABLE");
  if (status) error.status = status;
  return error;
}

// Integration boundary for the OpenCode adapter. It accepts only explicit,
// origin-bound, namespaced session metadata, not arbitrary request headers.
// NextFlux's official OpenCode requests supply a locally generated context;
// reader settings never choose a provider header or value.
function sessionMetadata(url, sessionContext) {
  if (sessionContext == null) return {};
  const { origin, headerName, id } = sessionContext;
  if (origin !== new URL(url).origin ||
      typeof headerName !== "string" || !/^X-[A-Za-z0-9-]{1,48}-Session(?:-Id)?$/i.test(headerName) ||
      typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)) {
    throw safeError("INVALID_SESSION_CONTEXT");
  }
  return { [headerName]: id };
}

// The only place a generation length is chosen. Unset means that the actual
// endpoint (not a per-feature estimate of the answer length) picks its default.
export function completionBody(settings, messages, temperature = 0.3, limit = resolveAiOutputLimit(settings)) {
  const model = settings.aiModel.trim().replace(/^openai\//i, "");
  const body = { model: settings.aiModel, messages };
  if (!/^(?:gpt-[5-9](?:[.-]|$)|o\d+(?:-|$))/i.test(model)) body.temperature = temperature;
  if (limit !== undefined) {
    if (!Number.isSafeInteger(limit) || limit <= 0) throw new RangeError("Invalid output token limit");
    body[/^(?:gpt-|o\d+(?:-|$))/i.test(model) ? "max_completion_tokens" : "max_tokens"] = limit;
  }
  const effort = normalizeAiReasoningEffort(settings?.aiReasoningEffort);
  if (effort !== "auto") body.reasoning_effort = effort;
  return body;
}

function toAnthropicMessages(messages) {
  const systemParts = [];
  const converted = [];
  for (const msg of Array.isArray(messages) ? messages : []) {
    if (!msg || typeof msg !== "object") continue;
    const text = typeof msg.content === "string" ? msg.content : textFragments(msg.content).join("");
    if (msg.role === "system" || msg.role === "developer") {
      if (text.trim()) systemParts.push(text);
    } else if (msg.role === "user" || msg.role === "assistant") {
      converted.push({ role: msg.role, content: text });
    }
  }
  return {
    system: systemParts.length ? systemParts.join("\n\n") : undefined,
    messages: converted,
  };
}

function payload({ baseUrl, apiKey, body, protocol, sessionContext }) {
  const resource = protocol === "responses"
    ? "responses"
    : protocol === "messages"
      ? "messages"
      : "chat/completions";
  const url = assertAiUrl(baseUrl, resource);
  const parsedUrl = new URL(url);
  if (typeof apiKey !== "string" || !apiKey.trim()) throw new Error("请先填写 AI API Key。");
  let request = { ...body };
  if (typeof request.model !== "string" || !request.model.trim()) throw new Error("请先填写 AI 模型名称。");
  let headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${apiKey}`,
    ...sessionMetadata(url, sessionContext),
  };
  // GPT-6.2 Chat Completions rejects these options. Keep all AI entry points
  // compatible without changing a caller's frozen input or other models.
  if (protocol === "responses") {
    // Current call sites supply text messages only. Responses accepts the
    // same role/content message inputs. Forward only explicit Responses
    // options (output token limit and user-selected reasoning effort).
    const { model, messages, max_completion_tokens, max_tokens, reasoning_effort, reasoning } = request;
    request = { model, input: messages, stream: true, store: false };
    const maxOutput = max_completion_tokens ?? max_tokens;
    if (Number.isInteger(maxOutput) && maxOutput > 0) request.max_output_tokens = maxOutput;
    const effort = normalizeAiReasoningEffort(reasoning?.effort ?? reasoning_effort);
    if (effort !== "auto") request.reasoning = { effort };
  } else if (protocol === "messages") {
    const { model, messages, max_completion_tokens, max_tokens } = request;
    const mapped = toAnthropicMessages(messages);
    const maxOutput = max_completion_tokens ?? max_tokens;
    request = {
      model,
      messages: mapped.messages,
      max_tokens: Number.isInteger(maxOutput) && maxOutput > 0 ? maxOutput : 8192,
      stream: true,
    };
    if (mapped.system) request.system = mapped.system;
    headers = {
      "Content-Type": "application/json",
      "anthropic-version": "2023-06-01",
      "x-api-key": apiKey,
      ...(parsedUrl.origin === "https://api.anthropic.com" ? {} : { Authorization: `Bearer ${apiKey}` }),
      ...sessionMetadata(url, sessionContext),
    };
  } else {
    const openCode = parsedUrl.origin === "https://opencode.ai";
    // OpenCode models differ in which sampling options they accept (some
    // reasoning models reject temperature). Let the model default stand
    // instead of sending options the selected model may refuse. The gateway
    // serves several base paths (/inference/…, /zen/v1/…), so key the
    // adaptation on the origin rather than one path prefix.
    if (isGpt62Model(request.model) || openCode) {
      for (const name of ["temperature", "top_p", "logprobs", "top_logprobs"]) delete request[name];
    }
    if (openCode) delete request.reasoning_effort;
  }
  return { url, method: "POST", headers, body: JSON.stringify(request) };
}

function bridge() {
  const network = globalThis.window?.ToolBox?.network;
  if (!network) throw new Error("请在 ToolBox 中使用 AI 功能。");
  return network;
}

function waitForRead(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(safeError("CANCELLED"));
  return new Promise((resolve, reject) => {
    const abort = () => reject(safeError("CANCELLED"));
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

// Keep provider errors private. Only this narrow category permits the board
// to split an input and try again; a generic 400, quota or rate-limit failure
// must never turn into more AI requests.
function isContextLimit(value) {
  const error = value?.error;
  if (!error || typeof error !== "object" || Array.isArray(error)) return false;
  if (error.code === "context_length_exceeded") return true;
  if (error.code != null && ![400, 413, 422, "invalid_request_error", "invalid_argument"].includes(error.code)) return false;
  if (error.type && error.type !== "invalid_request_error") return false;
  if (error.status && error.status !== "INVALID_ARGUMENT") return false;
  const message = typeof error.message === "string" ? error.message : "";
  const number = (text) => Number(text.replaceAll(",", ""));
  // OpenAI / compatible gateways: compare requested tokens to the stated
  // context length instead of matching the word "context" alone.
  const openai = message.match(/maximum context length (?:is|of) ([\d,]+) tokens\b[\s\S]{0,200}?(?:you requested(?: about)?|your messages resulted in) ([\d,]+) tokens\b/i);
  if (openai && number(openai[2]) > number(openai[1])) return true;
  // Gemini's INVALID_ARGUMENT response names both the input count and limit.
  const gemini = message.match(/input token count \(([\d,]+)\) exceeds the maximum number of tokens allowed \(([\d,]+)\)/i);
  return Boolean(gemini && number(gemini[1]) > number(gemini[2]));
}

function providerError(value, status) {
  // OpenCode's gateway can return its typed errors at the top level rather
  // than inside an OpenAI error envelope. Only allow known types, not the
  // provider's arbitrary message or session information.
  const providerTypes = [value?.type, value?.code, value?.error?.type, value?.error?.code];
  if ((!status || status === 400) && providerTypes.includes("MissingSessionID")) {
    return safeError("MISSING_PROVIDER_SESSION", status);
  }
  if ((!status || status === 403) && providerTypes.includes("EntitlementError")) {
    return safeError("SUBSCRIPTION_REQUIRED", status);
  }
  const error = value?.error;
  if (!error || typeof error !== "object" || Array.isArray(error)) return null;
  // Context retries are allowed only for input errors, never auth, quota or server failures.
  if ((!status || [400, 413, 422].includes(status)) && isContextLimit(value)) return safeError("CONTEXT_LENGTH_EXCEEDED", status);
  const tags = [error.code, error.type, error.status];
  const has = (...codes) => tags.some(tag => typeof tag === "string" && codes.includes(tag.toLowerCase()));
  if (has("invalid_api_key", "invalid_authentication", "authentication_error", "unauthenticated", "unauthorized")) return safeError("INVALID_API_KEY", status);
  if (has("insufficient_quota", "billing_hard_limit_reached", "insufficient_balance", "quota_exceeded", "payment_required")) return safeError("INSUFFICIENT_QUOTA", status);
  if (has("rate_limit_exceeded", "rate_limit_error", "too_many_requests", "rate_limited", "ratelimiterror")) return safeError("RATE_LIMITED", status);
  if (has("permission_denied", "access_denied", "forbidden")) return safeError("API_ACCESS_DENIED", status);
  if (has("model_not_found", "unknown_model")) return safeError("MODEL_NOT_FOUND", status);
  if (has("server_error", "service_unavailable", "overloaded_error", "unavailable", "overloaded")) return safeError("SERVICE_UNAVAILABLE", status);
  if (has("entitlementerror", "entitlement_error", "subscription_required")) return safeError("SUBSCRIPTION_REQUIRED", status);
  if (has("model_rejected_request")) {
    const hint = typeof error.message === "string"
      ? error.message.match(/['"`]([A-Za-z_][A-Za-z0-9_]{0,40})['"`]/)?.[1]
      : "";
    return safeError("MODEL_REJECTED", status, undefined, SAFE_PARAMETERS.has(hint) ? hint : undefined);
  }
  if ((!status || status === 400 || status === 404 || status === 422) && typeof error.message === "string"
    && /not supported on (?:this|the) endpoint|use the (?:responses|messages|chat\/completions) endpoint|endpoint mismatch|unsupported protocol/i.test(error.message)) {
    return safeError("PROTOCOL_MISMATCH", status);
  }
  if (error.code === "unsupported_parameter" || error.code === "unsupported_value" || error.type === "unsupported_parameter" || error.type === "unsupported_value") {
    if (SAFE_PARAMETERS.has(error.param)) {
      if (error.code === "unsupported_parameter" || error.type === "unsupported_parameter") return safeError("UNSUPPORTED_PARAMETER", status, error.param);
      return safeError("UNSUPPORTED_VALUE", status, error.param);
    }
    return null;
  }
  // Unknown typed provider failures still carry a useful, bounded type name.
  // Never show the provider's message or any request value.
  const label = [error.type, error.code].find(candidate =>
    typeof candidate === "string" && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(candidate) && candidate.toLowerCase() !== "error");
  // HTTP error codes keep their existing status-based local guidance. A typed
  // error in a 2xx stream/body is the case where "invalid response" used to
  // hide the provider's actual failure category.
  if (label && (!status || status === 200)) return safeError("PROVIDER_ERROR", status, undefined, label);
  return null;
}

const ERROR_BODY_BYTES = 16 * 1024;
const ERROR_BODY_TIMEOUT = 2000;
async function httpError(network, streamId, status, signal) {
  const fallback = safeError(null, status);
  if (![400, 401, 402, 403, 404, 413, 422, 429].includes(status) || !streamId) return fallback;
  let timer;
  let abort;
  let accepting = true;
  const stopped = new Promise((resolve, reject) => {
    timer = setTimeout(() => resolve(null), ERROR_BODY_TIMEOUT);
    abort = () => reject(safeError("CANCELLED"));
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
  const inspect = async () => {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let remaining = ERROR_BODY_BYTES;
    let text = "";
    // Bound immediate empty chunks too: a broken bridge must not starve the
    // deadline timer by resolving reads forever without yielding any bytes.
    for (let reads = 0; accepting && !signal?.aborted && remaining > 0 && reads < 64; reads += 1) {
      const chunk = await network.readStream(streamId, { expectedChunkBytes: remaining });
      if (!accepting || signal?.aborted) return null;
      const bytes = chunk?.data || new Uint8Array();
      if (!(bytes instanceof Uint8Array) || bytes.byteLength > remaining) return null;
      remaining -= bytes.byteLength;
      text += decoder.decode(bytes, { stream: !chunk.done });
      if (chunk.done) return providerError(JSON.parse(text), status);
    }
    return null;
  };
  try {
    const classified = await Promise.race([inspect().catch(() => null), stopped]);
    if (signal?.aborted) throw safeError("CANCELLED");
    return classified || fallback;
  } finally {
    accepting = false;
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

function textFragments(value, depth = 0) {
  if (depth > 4 || value == null) return [];
  if (typeof value === "string") return value ? [value] : [];
  if (Array.isArray(value)) return value.flatMap((item) => textFragments(item, depth + 1));
  if (typeof value !== "object") return [];
  // OpenAI-compatible providers use several shapes for reasoning blocks.
  // Read only known textual keys so IDs/signatures/metadata are never shown as prose.
  for (const key of ["text", "content", "reasoning_content", "reasoning", "summary"]) {
    if (value[key] != null) {
      const parts = textFragments(value[key], depth + 1);
      if (parts.length) return parts;
    }
  }
  return [];
}

function plainResponsesText(result) {
  if (typeof result?.output_text === "string" && result.output_text) return result.output_text;
  if (!Array.isArray(result?.output)) return "";
  return result.output.flatMap(item => item?.type === "message" && Array.isArray(item.content)
    ? item.content.filter(part => part?.type === "output_text" && typeof part.text === "string").map(part => part.text)
    : []).join("");
}

export function extractReasoningText(choice) {
  const delta = choice?.delta;
  const message = choice?.message;
  const source = delta || message;
  // Providers name the field reasoning_content, reasoning or reasoning_details;
  // some send the same text under two names, which is shown once.
  const texts = [source?.reasoning_content, source?.reasoning, source?.reasoning_details]
    .map((value) => textFragments(value).join(""))
    .filter(Boolean);
  return [...new Set(texts)].join("");
}

export function extractContentText(choice) {
  const delta = choice?.delta;
  const message = choice?.message;
  const value = delta ? delta.content : message?.content;
  return textFragments(value).join("");
}

// A single JSON document has to fit in memory during decoding and parsing.
// Bound that allocation independently from small HTTP error diagnostics. A
// streamed completion can contain any number of these frames.
const DOCUMENT_BYTES = 16 * 1024 * 1024;
const FRAME_CHARS = DOCUMENT_BYTES / 2;
const validCount = n => Number.isSafeInteger(n) && n >= 0;
function reportedTokens(usage) {
  if (validCount(usage?.total_tokens)) return usage.total_tokens;
  const input = usage?.prompt_tokens ?? usage?.input_tokens;
  const output = usage?.completion_tokens ?? usage?.output_tokens;
  // Reasoning is already part of completion_tokens. Never add it again.
  return validCount(input) && validCount(output) && validCount(input + output) ? input + output : undefined;
}

// Decode complete SSE events, preserving multibyte characters across native chunks.
// onReasoning receives only provider-exposed reasoning fields; it never reconstructs
// or invents hidden reasoning when the provider does not send them.
export async function streamAiCompletion({ baseUrl, apiKey, body, signal, onDelta, onReasoning, protocol, sessionContext }) {
  if (signal?.aborted) throw safeError("CANCELLED");
  const apiProtocol = normalizeAiApiProtocol(protocol);
  const responses = apiProtocol === "responses";
  const anthropic = apiProtocol === "messages";
  const data = payload({ baseUrl, apiKey, body: { ...body, stream: true }, protocol: apiProtocol, sessionContext });
  const network = bridge();
  if (signal?.aborted) throw safeError("CANCELLED");
  let streamId;
  let cancelled = false;
  const cancel = () => {
    if (streamId && !cancelled) {
      cancelled = true;
      return network.cancelStream(streamId).catch(() => {});
    }
  };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    let response;
    try { response = await network.openStream(data, { signal }); }
    catch (error) { throw safeError(signal?.aborted ? "CANCELLED" : error?.code); }
    streamId = response.streamId;
    if (signal?.aborted) throw safeError("CANCELLED");
    if (response.status < 200 || response.status >= 300) {
      const error = await httpError(network, streamId, response.status, signal);
      if ((response.status === 400 || response.status === 403)
        && (error.code === "HTTP_ERROR" || error.code === "API_ACCESS_DENIED")
        && body.model.trim() === "beam-contributor" && isOpenCodeGo(new URL(data.url))) {
        throw safeError("MODEL_PRIVACY_REQUIREMENT", response.status);
      }
      throw error;
    }
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let pending = "";
    let emptyReads = 0;
    let eventLines = [];
    let eventLength = 0;
    let sawData = false;
    let jsonBody = "";
    let totalTokens;
    let anthropicInputTokens;
    let anthropicOutputTokens;
    const resultWithUsage = result => totalTokens === undefined ? result : { ...result, totalTokens };

    let complete = false;
    let finishedChoice = false;
    let finishReason = null;

    // Only an explicit size limit permits the caller to split and resend.
    const incompleteReason = response => {
      const reason = response.incomplete_details?.reason;
      if (reason === "max_output_tokens") return "length";
      if (reason === "content_filter") return "content_filter";
      throw safeError("INCOMPLETE_STREAM");
    };

    // Some compatible gateways ignore stream:true and answer with one JSON
    // document. Accept the ordinary Chat Completions / Responses bodies, but
    // only after the SSE path has seen no data lines at all.
    const acceptPlainResponse = (result) => {
      if (!result || typeof result !== "object" || Array.isArray(result)) return null;
      if (responses) {
        if (result.object !== "response" && !Array.isArray(result.output) && typeof result.output_text !== "string") return null;
        if (result.status === "failed" || result.error) {
          throw providerError({ error: result.error || result }) || safeError("INVALID_RESPONSE");
        }
        if (result.status && result.status !== "completed" && result.status !== "incomplete") return null;
        const text = plainResponsesText(result);
        if (text && typeof onDelta === "function") onDelta(text);
        return { finishReason: result.status === "incomplete" ? incompleteReason(result) : "stop" };
      }
      if (anthropic) {
        if (result.type !== "message" || !Array.isArray(result.content)) return null;
        for (const block of result.content) {
          if (block?.type === "thinking" && typeof block.thinking === "string" && block.thinking) onReasoning?.(block.thinking);
          else if (block?.type === "text" && typeof block.text === "string" && block.text) onDelta?.(block.text);
        }
        if (result.stop_reason === "refusal") throw safeError("AI_REFUSAL");
        return { finishReason: result.stop_reason === "max_tokens" ? "length" : (result.stop_reason === "end_turn" || !result.stop_reason ? "stop" : result.stop_reason) };
      }
      const choice = result.choices?.[0];
      if (!choice || (!choice.message && !choice.delta)) return null;
      const reasoning = extractReasoningText(choice);
      if (reasoning && typeof onReasoning === "function") onReasoning(reasoning);
      const content = extractContentText(choice);
      if (content && typeof onDelta === "function") onDelta(content);
      return { finishReason: choice.finish_reason || "stop" };
    };

    const dispatch = () => {
      if (!eventLines.length) return;
      const event = eventLines.join("\n");
      eventLines = [];
      eventLength = 0;

      if (event.trim() === "[DONE]") {
        // Responses and Messages have explicit terminal events. A Chat sentinel
        // alone would otherwise silently accept an interrupted/mismatched stream.
        if (responses || anthropic) throw safeError("INCOMPLETE_STREAM");
        complete = true;
        return;
      }
      let json;
      try { json = JSON.parse(event); } catch { throw safeError("INVALID_RESPONSE"); }
      if (!json || typeof json !== "object" || Array.isArray(json)) throw safeError("INVALID_RESPONSE");
      if (json?.error) throw providerError(json) || safeError("INVALID_RESPONSE");
      if (anthropic) {
        const type = json?.type;
        if (type === "error") {
          throw providerError(json) || safeError("INVALID_RESPONSE");
        }
        if (type === "message_start") {
          const input = json.message?.usage?.input_tokens;
          if (validCount(input)) anthropicInputTokens = input;
        } else if (type === "content_block_delta") {
          const delta = json.delta;
          if (delta?.type === "text_delta" && typeof delta.text === "string" && delta.text) {
            onDelta?.(delta.text);
          } else if (delta?.type === "thinking_delta" && typeof delta.thinking === "string" && delta.thinking) {
            onReasoning?.(delta.thinking);
          }
        } else if (type === "message_delta") {
          const stop = json.delta?.stop_reason;
          if (stop === "refusal") throw safeError("AI_REFUSAL");
          if (stop) {
            finishedChoice = true;
            finishReason = stop === "max_tokens" ? "length" : (stop === "end_turn" ? "stop" : stop);
          }
          const out = json.usage?.output_tokens;
          if (validCount(out)) anthropicOutputTokens = out;
          if (validCount(anthropicInputTokens) && validCount(anthropicOutputTokens) && validCount(anthropicInputTokens + anthropicOutputTokens)) {
            totalTokens = anthropicInputTokens + anthropicOutputTokens;
          }
        } else if (type === "message_stop") {
          finishedChoice = true;
          if (!finishReason) finishReason = "stop";
          complete = true;
        }
        return;
      }
      if (responses) {
        const type = json?.type;
        if (type === "error" || type === "response.failed") {
          // Responses error events expose either the error fields directly
          // or a response.error envelope. Reuse the existing safe classifier.
          throw providerError({ error: json.response?.error || json.error || json }) || safeError("INVALID_RESPONSE");
        }
        if (type === "response.refusal.delta" || type === "response.refusal.done") {
          throw safeError("AI_REFUSAL");
        }
        if (type === "response.output_text.delta") {
          if (typeof json.delta !== "string") throw safeError("INVALID_RESPONSE");
          if (json.delta) onDelta?.(json.delta);
        } else if (type === "response.reasoning_summary_text.delta") {
          if (typeof json.delta !== "string") throw safeError("INVALID_RESPONSE");
          if (json.delta) onReasoning?.(json.delta);
        } else if (type === "response.completed" || type === "response.incomplete") {
          const response = json.response;
          if (!response || response.status !== (type === "response.completed" ? "completed" : "incomplete")) {
            throw safeError("INVALID_RESPONSE");
          }
          if (response.error) throw providerError({ error: response.error }) || safeError("INVALID_RESPONSE");
          if (Array.isArray(response.output) && response.output.some(item => item?.type === "message" &&
              Array.isArray(item.content) && item.content.some(part => part?.type === "refusal"))) {
            throw safeError("AI_REFUSAL");
          }
          finishReason = type === "response.incomplete" ? incompleteReason(response) : "stop";
          totalTokens = reportedTokens(response.usage);
          complete = true;
        }
        // Ignore *.done snapshots, encrypted reasoning, and unrelated events;
        // output text must be streamed exactly once.
        return;
      }
      totalTokens = reportedTokens(json.usage) ?? totalTokens;
      const choice = json.choices?.[0];
      const reasoning = extractReasoningText(choice);
      if (reasoning && typeof onReasoning === "function") onReasoning(reasoning);
      const content = extractContentText(choice);
      if (content && typeof onDelta === "function") onDelta(content);
      if (choice?.finish_reason) { finishedChoice = true; finishReason = choice.finish_reason; }
    };
    const processLine = (line) => {
      if (!line) { dispatch(); return; }
      if (line.startsWith("data:")) {
        const value = line.slice(5).replace(/^ /, "");
        if (!value.trim()) return; // Heartbeat, not another buffered event line.
        sawData = true;
        jsonBody = "";
        eventLength += line.length + 1;
        if (eventLength > FRAME_CHARS) throw safeError("QUOTA_EXCEEDED");
        eventLines.push(value);
      } else if (!sawData && (jsonBody || line.trimStart().startsWith("{"))) {
        if (jsonBody.length + line.length + 1 > FRAME_CHARS) throw safeError("QUOTA_EXCEEDED");
        jsonBody += line + "\n";
      }
    };
    while (!complete) {
      let chunk;
      try { chunk = await waitForRead(network.readStream(streamId), signal); }
      catch (error) { throw safeError(signal?.aborted ? "CANCELLED" : error?.code); }
      if (signal?.aborted) throw safeError("CANCELLED");
      emptyReads = chunk?.data?.byteLength || chunk?.done ? 0 : emptyReads + 1;
      if (!chunk || emptyReads > 32) throw safeError("INCOMPLETE_STREAM");

      let text;
      try { text = decoder.decode(chunk.data || new Uint8Array(), { stream: !chunk.done }); }
      catch { throw safeError("INVALID_RESPONSE"); }
      // Scan each byte once, including gateways returning a long single line.
      for (let start = 0; !complete && start < text.length;) {
        const index = text.indexOf("\n", start);
        const end = index < 0 ? text.length : index;
        if (pending.length + end - start > FRAME_CHARS) throw safeError("QUOTA_EXCEEDED");
        pending += text.slice(start, end);
        if (index < 0) break;
        processLine(pending.replace(/\r$/, ""));
        pending = "";
        start = end + 1;
      }

      if (chunk.done) {
        if (!complete && pending) processLine(pending.replace(/\r$/, ""));
        if (!complete) dispatch();
        if (!complete && !finishedChoice) {
          if (!sawData && jsonBody) {
            let body;
            try { body = JSON.parse(jsonBody); } catch { /* malformed response */ }
            if (body) {
              if (body.error) throw (jsonBody.length <= ERROR_BODY_BYTES && providerError(body)) || safeError("INVALID_RESPONSE");
              totalTokens = reportedTokens(body.usage);
              const plain = acceptPlainResponse(body);
              if (plain) return resultWithUsage(plain);
            }
            throw safeError("INVALID_RESPONSE");
          }
          throw safeError("INCOMPLETE_STREAM");
        }
        break;
      }
    }
    // "length" means the provider cut the answer at its token limit.
    return resultWithUsage({ finishReason });
  } finally {
    signal?.removeEventListener("abort", cancel);
    await cancel();
  }
}

// Compatibility for internal consumers/tests still using the original name.
// Both paths share the same request and SSE transport.
export const streamChatCompletion = streamAiCompletion;

// GET /models is optional for compatible gateways. Keep manual model entry
// available. Retain only the ID, supported protocol and numeric token limits.
export async function listAiModels(configuration, { signal } = {}) {
  const url = assertAiUrl(configuration.aiBaseUrl, "models");
  const catalogUrl = new URL(url);
  const openCodeGo = isOpenCodeGo(catalogUrl)
    && /^\/(?:inference|zen)\/go\/v1\/models$/.test(catalogUrl.pathname);
  const apiKey = configuration.aiApiKey?.trim();
  if (!apiKey) throw new Error("请先填写 AI API Key。");
  if (signal?.aborted) throw safeError("CANCELLED");
  const network = bridge();
  let streamId;
  try {
    let response;
    try {
      response = await network.openStream({ url, method: "GET", timeoutMs: 20000,
        maxResponseBytes: DOCUMENT_BYTES, headers: { Accept: "application/json", Authorization: `Bearer ${apiKey}` } }, { signal });
    } catch (error) { throw safeError(signal?.aborted ? "CANCELLED" : error?.code); }
    streamId = response.streamId;
    if (signal?.aborted) throw safeError("CANCELLED");
    if (response.status < 200 || response.status >= 300) throw await httpError(network, streamId, response.status, signal);
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let remaining = DOCUMENT_BYTES;
    let text = "";
    let done = false;
    let emptyReads = 0;
    while (!done && remaining > 0) {
      let chunk;
      try { chunk = await waitForRead(network.readStream(streamId, { expectedChunkBytes: Math.min(remaining, 64 * 1024) }), signal); }
      catch (error) { throw safeError(signal?.aborted ? "CANCELLED" : error?.code); }
      if (signal?.aborted) throw safeError("CANCELLED");
      const data = chunk.data || new Uint8Array();
      if (!(data instanceof Uint8Array) || data.byteLength > remaining) throw safeError("INVALID_RESPONSE");
      emptyReads = data.byteLength ? 0 : emptyReads + 1;
      if (!chunk.done && emptyReads > 32) throw safeError("INCOMPLETE_STREAM");
      remaining -= data.byteLength;
      done = Boolean(chunk.done);
      try { text += decoder.decode(data, { stream: !done }); } catch { throw safeError("INVALID_RESPONSE"); }
    }
    if (!done) throw safeError("INVALID_RESPONSE");
    let result;
    try { result = JSON.parse(text); } catch { throw safeError("INVALID_RESPONSE"); }
    if (result?.error) throw providerError(result) || safeError("INVALID_RESPONSE");
    if (!Array.isArray(result?.data)) throw safeError("INVALID_RESPONSE");
    const catalog = new Map();
    const nonTextTypes = new Set(["embedding", "embeddings", "decision", "image", "audio", "video", "speech", "transcription", "moderation", "rerank"]);
    for (const item of result.data) {
      const id = item?.id;
      if (typeof id !== "string" || !id.trim() || id.length > 256 || /[\x00-\x1f\x7f]/.test(id) ||
          nonTextTypes.has(item.type)) continue;
      const existing = catalog.get(id);
      const protocol = existing?.protocol ?? modelProtocol(item);
      const unsupported = protocol ? null : (existing?.unsupportedProtocol ?? unsupportedModelProtocol(item));
      const rawName = typeof item.name === "string" ? item.name.trim().replace(/[\x00-\x1f\x7f]/g, "").slice(0, 120) : "";
      const limits = modelLimits(item);
      const model = {
        ...existing,
        id,
        protocol,
        ...(rawName && rawName !== id ? { name: existing?.name || rawName } : {}),
        ...(unsupported ? { unsupportedProtocol: unsupported } : {}),
        ...(openCodeGo && item.go?.training === true ? { trainingData: true } : {}),
        ...(openCodeGo && item.go?.limited_regions === true ? { regionRestricted: true } : {}),
      };
      for (const [key, value] of Object.entries(limits)) {
        // Duplicated listings may advertise different routes for one model.
        model[key] = Math.min(existing?.[key] ?? value, value);
      }
      catalog.set(id, model);
    }
    return [...catalog.values()].sort((a, b) => a.id.localeCompare(b.id));
  } finally {
    if (streamId) await network.cancelStream(streamId).catch(() => {});
  }
}
