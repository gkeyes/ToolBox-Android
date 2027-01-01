// Presets are shortcuts, not an allow-list. Do not round catalog values to them.
export const AI_CONTEXT_OPTIONS = [
  { value: "auto", label: "自动" },
  { value: "32000", label: "32K" },
  { value: "64000", label: "64K" },
  { value: "128000", label: "128K" },
  { value: "256000", label: "256K" },
  { value: "512000", label: "512K" },
  { value: "1000000", label: "1M" },
  { value: "2000000", label: "2M" },
  { value: "4000000", label: "4M" },
];

export const AI_REASONING_EFFORT_OPTIONS = [
  { value: "auto", label: "默认（模型决定）" },
  { value: "none", label: "关闭" },
  { value: "minimal", label: "极低" },
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
  { value: "xhigh", label: "极高" },
];

const REASONING_EFFORT_VALUES = new Set(AI_REASONING_EFFORT_OPTIONS.map((option) => option.value));

export function normalizeAiReasoningEffort(value) {
  if (typeof value !== "string") return "auto";
  const normalized = value.trim().toLowerCase();
  return REASONING_EFFORT_VALUES.has(normalized) ? normalized : "auto";
}

function tokens(value) {
  if (typeof value === "string" && /^\d+$/.test(value.trim())) value = Number(value);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

// Extract only capabilities, never the remote object, URLs or default request
// parameters. `max_tokens` alone is ambiguous (total, default or output).
export function modelLimits(item) {
  const context = tokens(item?.context_window) ?? tokens(item?.context_length) ?? tokens(item?.max_context_length)
    ?? tokens(item?.max_model_len) ?? tokens(item?.contextWindow) ?? tokens(item?.contextLength)
    ?? tokens(item?.limit?.context) ?? tokens(item?.limits?.context) ?? tokens(item?.top_provider?.context_length);
  const output = tokens(item?.max_output_tokens) ?? tokens(item?.max_completion_tokens) ?? tokens(item?.maxOutputTokens)
    ?? tokens(item?.limit?.output) ?? tokens(item?.limits?.output) ?? tokens(item?.top_provider?.max_completion_tokens);
  return { ...(context && { aiModelContext: context }), ...(output && { aiModelOutput: output }) };
}

export function isGpt62Model(model) {
  return typeof model === "string" && /^(?:openai\/)?gpt-6\.2-(?:sol|astra)$/.test(model.trim().toLowerCase());
}

export function normalizeAiContextWindow(value) {
  return String(tokens(value) ?? "auto");
}

export function normalizeAiOutputLimit(value) {
  return value === "max" ? "max" : String(tokens(value) ?? "auto");
}

export function normalizeAiLimits(settings = {}) {
  return {
    aiContextWindow: normalizeAiContextWindow(settings.aiContextWindow),
    aiOutputLimit: normalizeAiOutputLimit(settings.aiOutputLimit),
    aiModelContext: tokens(settings.aiModelContext),
    aiModelOutput: tokens(settings.aiModelOutput),
  };
}

// Only documented model families and explicit provider prefixes are matched.
// Proxies may impose smaller limits; explicit user settings take precedence.
// OpenAI: developers.openai.com/api/docs/models/gpt-4.1, /gpt-4o-mini and /gpt-6.2-sol
// Google: ai.google.dev/gemini-api/docs/tokens (separate input and output limits)
// DeepSeek: api-docs.deepseek.com/quick_start/agent_integrations/codex/ and /api/create-chat-completion
export function officialModelLimits(model) {
  const name = typeof model === "string" ? model.trim().toLowerCase() : "";
  if (isGpt62Model(name)) return { context: 1050000, input: 922000, output: 128000 };
  if (/^(?:openai\/)?gpt-4\.1(?:-(?:mini|nano))?(?:-\d{4}-\d{2}-\d{2})?$/.test(name)) return { context: 1047576, output: 32768 };
  if (/^(?:openai\/)?gpt-4o(?:-mini)?$/.test(name)) return { context: 128000, output: 16384 };
  if (/^(?:openai\/)?gpt-4o(?:-mini)?-\d{4}-\d{2}-\d{2}$/.test(name)) return { context: 128000 };
  if (/^(?:google\/)?gemini-2\.5-(?:pro|flash(?:-lite)?)(?:-\d{4}-\d{2}-\d{2})?$/.test(name)) {
    return { context: 1048576, separateOutput: true, output: 65536 };
  }
  if (/^(?:deepseek\/)?deepseek-(?:flash|v4-pro|v4-flash(?:-vision-exp)?)$/.test(name)) {
    return { context: 1048576, output: 393216, reserve: 65536 };
  }
  return {};
}

export function resolveAiContextWindow(settings = {}) {
  return tokens(settings?.aiContextWindow) ?? tokens(settings?.aiModelContext) ?? officialModelLimits(settings?.aiModel).context ?? null;
}

export function resolveAiOutputLimit(settings = {}) {
  return settings?.aiOutputLimit === "max"
    ? tokens(settings.aiModelOutput) ?? officialModelLimits(settings.aiModel).output
    : tokens(settings?.aiOutputLimit) ?? undefined;
}

const FRAMING = 1024;
const MIN_INPUT = 4096;

export function boardInputPolicy(settings = {}) {
  const context = resolveAiContextWindow(settings);
  if (context === null) return { unit: "characters", budget: 256000 };
  const known = officialModelLimits(settings.aiModel);
  // A proxy can offer a different window even under an official model ID.
  const standard = context === known.context ? known : {};
  // In auto mode reserve room locally, but never send a guessed output cap.
  // For DeepSeek use its ordinary thinking default, not its 384K maximum.
  const reserve = resolveAiOutputLimit(settings) ?? Math.min(
    standard.reserve ?? 8192, tokens(settings.aiModelOutput) ?? known.output ?? Infinity,
    Math.max(1, context - FRAMING - MIN_INPUT),
  );
  const input = standard.separateOutput ? context : context - reserve;
  const budget = Math.min(input, standard.input ?? Infinity) - FRAMING;
  if (budget < MIN_INPUT) throw new RangeError("模型上下文不足，请增大上下文或调低输出上限，至少为输入留出 4096 tokens。");
  // UTF-8 bytes conservatively estimate input tokens without a tokenizer.
  return { unit: "utf8", budget };
}

const encoder = new TextEncoder();

export function measureText(text, unit) {
  const value = String(text ?? "");
  return unit === "utf8" ? encoder.encode(value).length : value.length;
}

export function measureMessages(messages, policy) {
  return messages.reduce((size, message) => size + measureText(message?.content, policy?.unit), 0);
}

export function validInputPolicy(policy) {
  return Boolean(policy && typeof policy === "object" && !Array.isArray(policy)
    && (policy.unit === "utf8" || policy.unit === "characters")
    && Number.isSafeInteger(policy.budget) && policy.budget >= MIN_INPUT);
}
