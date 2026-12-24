import { settingsState } from "@/stores/settingsStore.js";
import { completionBody, streamAiCompletion, AiServiceError } from "../toolbox/ai-network.js";
import { createAiSessionContext } from "../toolbox/ai-session.js";
import { summaryMessages } from "../toolbox/summary-messages.mjs";
import { resolveSummaryPrompt } from "../toolbox/summary-prompt.mjs";

const getPlainText = (html) => {
  const template = document.createElement("template");
  template.innerHTML = String(html || "");
  template.content.querySelectorAll("script, style, iframe, object, embed, svg, math, template").forEach(node => node.remove());
  return (template.content.textContent || "").replace(/\s+/g, " ").trim();
};

// 返回字符串 str 中可以安全 emit 的前缀长度：
// 末尾可能是 tag 的部分前缀，需要保留等待后续 chunk 确认
function safeEmitLength(str, tag) {
  for (let i = Math.min(tag.length - 1, str.length); i > 0; i--) {
    if (tag.startsWith(str.slice(str.length - i))) {
      return str.length - i;
    }
  }
  return str.length;
}

// 创建一个有状态的思考内容过滤器
// 过滤 <think>…</think> 标签（DeepSeek-R1、QwQ 等模型的推理过程）
// 同时忽略 reasoning_content 字段（DeepSeek 原生 API）
// onThink, when given, receives the thinking text instead of dropping it.
function createThinkFilter(onChunk, onThink) {
  let inThinking = false;
  let pending = "";

  function push(delta) {
    pending += delta;

    while (pending) {
      if (inThinking) {
        const closeIdx = pending.indexOf("</think>");
        if (closeIdx >= 0) {
          if (closeIdx > 0) onThink?.(pending.slice(0, closeIdx));
          inThinking = false;
          // 跳过 </think> 后紧跟的换行/空格，避免多余空行
          pending = pending.slice(closeIdx + 8).replace(/^\s+/, "");
        } else {
          // 保留末尾可能是 </think> 部分前缀的内容，其余丢弃（或交给 onThink）
          const safe = safeEmitLength(pending, "</think>");
          if (safe > 0) onThink?.(pending.slice(0, safe));
          pending = pending.slice(safe);
          break;
        }
      } else {
        const openIdx = pending.indexOf("<think>");
        if (openIdx >= 0) {
          if (openIdx > 0) onChunk(pending.slice(0, openIdx));
          inThinking = true;
          pending = pending.slice(openIdx + 7);
        } else {
          // 末尾可能是 <think> 的部分前缀，暂不 emit
          const safe = safeEmitLength(pending, "<think>");
          if (safe > 0) {
            onChunk(pending.slice(0, safe));
            pending = pending.slice(safe);
          }
          break;
        }
      }
    }
  }
  push.flush = () => {
    if (pending && !inThinking) onChunk(pending);
    pending = "";
  };
  return push;
}

export const summarizeArticleStream = async (article, { onChunk, onDone, onError, signal, configuration = settingsState.get() }) => {
  const { aiPrompt } = configuration;
  const plainText = getPlainText(article.content || "");
  const title = article.title || "";
  try {
    const messages = summaryMessages(resolveSummaryPrompt(aiPrompt), title, plainText, configuration,
      () => onChunk("正文超出当前输入预算，以下摘要仅涵盖前段。可在 AI 设置中调整上下文。\n\n"));
    const { finishReason } = await streamChat(messages, { configuration, signal, onChunk });
    if (finishReason && finishReason !== "stop") throw new AiServiceError(finishReason === "length"
      ? "服务端截断了摘要，请检查模型的上下文和输出设置。" : "服务端未完成摘要。请重试。");
    onDone();
  } catch (error) {
    onError(error);
  }
};

// Streams a chat completion for prepared messages (used by today's board).
// The answer goes to onChunk; the model's thinking, from <think> tags or a
// reasoning field, goes to onThink when given, and is dropped otherwise.
// A multi-request job may pass its captured configuration so settings saved
// while it runs apply only to the next job.
// Returns the provider finish reason and, when reported, the actual total tokens.
export const streamChat = async (messages, { onChunk, onThink, signal, configuration, sessionContext, maxOutputTokens }) => {
  const settings = configuration ?? settingsState.get();
  const { aiApiKey, aiBaseUrl, aiApiProtocol } = settings;
  // A multi-request job passes one context so its batches share a session.
  // Single-request callers get a fresh conversation for this request.
  const context = sessionContext === undefined ? createAiSessionContext(aiBaseUrl) : sessionContext;
  const pushChunk = createThinkFilter(onChunk, onThink);
  const body = completionBody(settings, messages, 0.3, maxOutputTokens);
  const result = await streamAiCompletion({
    baseUrl: aiBaseUrl,
    apiKey: aiApiKey,
    protocol: aiApiProtocol,
    sessionContext: context,
    signal,
    onDelta: pushChunk,
    onReasoning: onThink,
    body,
  });
  pushChunk.flush();
  return result;
};

// Exercise the selected AI streaming protocol, not just an HTTP ping.
// No article text, stored settings or provider response is written by a test.
export async function testAiConnection(configuration, { signal, timeoutMs = 45000 } = {}) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; abort(); }, timeoutMs);
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  const started = Date.now();
  let received = false;
  try {
    const { finishReason } = await streamChat([{ role: "user", content: "Reply only with OK." }], {
      configuration,
      signal: controller.signal,
      onChunk: text => { if (text.trim()) received = true; },
    });
    if (controller.signal.aborted) throw Object.assign(new Error("AI 测试已停止。"), { code: "CANCELLED" });
    if (!received) throw Object.assign(new Error("已连接服务，但模型未返回正文。请检查模型与流式接口兼容性。"), { code: "EMPTY_RESPONSE" });
    return { elapsedMs: Date.now() - started, finishReason };
  } catch (error) {
    if (timedOut) throw Object.assign(new Error("AI 测试响应超时，请检查连接或选择响应更快的模型。"), { code: "NETWORK_TIMEOUT" });
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}
