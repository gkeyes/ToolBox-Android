import { useEffect, useMemo, useState } from "react";
import { useStore } from "@nanostores/react";
import { Check, Copy, RefreshCw, Settings, Sparkles, Square } from "lucide-react";
import { toast } from "sonner";
import { Sheet } from "./shared.jsx";
import {
  openArticleSummary,
  stopArticleSummary,
  aiSummaries,
  summaryAccount,
} from "@/stores/aiStore.js";
import { summarizeArticleStream } from "@/api/openai.js";
import { settingsState } from "@/stores/settingsStore.js";
import { renderSummaryMarkdown } from "@/toolbox/summary-markdown.mjs";
import { copyText } from "@/toolbox/actions.js";

async function copySummaryText(text) {
  if (!text) return false;
  if (typeof window !== "undefined" && window.ToolBox?.clipboard?.writeText) {
    return copyText(text);
  }
  try {
    await navigator.clipboard?.writeText?.(String(text));
    toast.success("已复制");
    return true;
  } catch {
    toast.error("复制失败，请重试。");
    return false;
  }
}

export default function SummarySheet({ open, onClose, article, onOpenAiSettings }) {
  const settings = useStore(settingsState);
  const summaries = useStore(aiSummaries);
  const account = useStore(summaryAccount);
  const [copied, setCopied] = useState(false);

  const articleId = article?.id != null ? String(article.id) : null;
  const hasAiKey = Boolean(settings.aiApiKey && String(settings.aiApiKey).trim());
  const state = articleId ? summaries[articleId] : null;
  const isLoading = Boolean(state?.loading);
  const summaryText = state?.summary || "";
  const errorText = state?.error || "";
  const interrupted = Boolean(state?.interrupted);

  useEffect(() => {
    setCopied(false);
  }, [articleId, open]);

  const normalizedArticle = useMemo(() => {
    if (!article?.id) return null;
    return {
      ...article,
      feedId: article.feedId ?? article.feed_id ?? article.feed?.id ?? null,
    };
  }, [article]);

  useEffect(() => {
    if (!open || !normalizedArticle?.id || !hasAiKey || !account) return;
    const current = aiSummaries.get()[String(normalizedArticle.id)];
    if (current?.loading || current?.error || current?.interrupted) return;
    openArticleSummary(normalizedArticle, summarizeArticleStream);
  }, [open, normalizedArticle, hasAiKey, account]);

  const renderedMarkdown = useMemo(() => {
    if (!summaryText) return null;
    return renderSummaryMarkdown(summaryText, article?.fullTextBaseUrl || article?.url);
  }, [summaryText, article?.fullTextBaseUrl, article?.url]);

  const handleRegenerate = () => {
    if (!normalizedArticle?.id || !hasAiKey) return;
    setCopied(false);
    openArticleSummary(normalizedArticle, summarizeArticleStream, { regenerate: true });
  };

  const handleStop = () => {
    if (!article?.id) return;
    stopArticleSummary(article.id);
  };

  const handleCopy = async () => {
    if (!summaryText) return;
    const ok = await copySummaryText(summaryText);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <Sheet open={open} onClose={onClose} title="AI 摘要" glass={true}>
      {!hasAiKey ? (
        <div className="v2Empty" style={{ padding: "36px 12px" }}>
          <Sparkles size={30} color="var(--accent)" />
          <h3>尚未配置 AI 摘要</h3>
          <p>配置 OpenAI 兼容服务与 API Key 后，即可流式生成文章要点摘要。</p>
          <button
            type="button"
            className="v2PrimaryBtn"
            style={{ marginTop: 8, maxWidth: 240, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6 }}
            onClick={() => {
              onClose?.();
              onOpenAiSettings?.();
            }}
          >
            <Settings size={16} />
            前往配置 AI
          </button>
        </div>
      ) : !article ? (
        <div className="v2Empty" style={{ padding: "36px 12px" }}>
          <p>当前没有可总结的文章。</p>
        </div>
      ) : !account ? (
        <div className="v2Empty" style={{ padding: "36px 12px" }}>
          <p>请先登录账号后再使用 AI 摘要。</p>
        </div>
      ) : (
        <>
          {isLoading && (
            <div
              className="summaryProgress ai-rim"
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                padding: "8px 12px",
                borderRadius: 14,
                color: "var(--accent)",
                fontSize: 13.5,
                fontWeight: 600,
              }}
            >
              <span className="ai-orb ai-orb-sm" aria-hidden="true" />
              <span className="ai-shimmer">{summaryText ? "正在生成摘要…" : "正在梳理文章要点…"}</span>
              <button
                type="button"
                className="summaryStop ai-rim"
                onClick={handleStop}
                style={{
                  marginLeft: "auto",
                  padding: "0 12px",
                  border: 0,
                  borderRadius: 999,
                  color: "var(--ink)",
                  fontSize: 12.5,
                  fontWeight: 600,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                }}
              >
                <Square size={11} fill="currentColor" />
                停止
              </button>
            </div>
          )}

          {renderedMarkdown && (
            <div
              className={`aiMd${isLoading ? " ai-streaming" : ""}`}
              style={{ fontSize: `${Number(settings.summaryFontSize) || 15}px` }}
            >
              {renderedMarkdown}
            </div>
          )}

          {!isLoading && errorText && (
            <div className="v2Empty" style={{ padding: renderedMarkdown ? "16px 8px" : "32px 12px" }}>
              <p style={{ color: "var(--danger)" }}>{errorText}</p>
            </div>
          )}

          {!isLoading && interrupted && !errorText && (
            <div style={{ fontSize: 12.5, color: "var(--muted)", textAlign: "center", padding: "4px 0" }}>
              摘要生成已停止，可重新生成完整内容。
            </div>
          )}

          {!isLoading && state?.unsaved && (
            <div style={{ fontSize: 12, color: "var(--muted)", textAlign: "center" }}>
              摘要已生成，但未能写入本地缓存。
            </div>
          )}

          {!isLoading && (
            <div className="aiActions">
              {summaryText && (
                <button
                  type="button"
                  onClick={() => { void handleCopy(); }}
                  style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6 }}
                >
                  {copied ? <Check size={15} /> : <Copy size={15} />}
                  {copied ? "已复制" : "复制摘要"}
                </button>
              )}
              <button
                type="button"
                className={!summaryText || errorText || interrupted ? "primary" : ""}
                onClick={handleRegenerate}
                style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6 }}
              >
                <RefreshCw size={15} />
                {errorText ? "重试生成" : "重新生成"}
              </button>
            </div>
          )}
        </>
      )}
    </Sheet>
  );
}
