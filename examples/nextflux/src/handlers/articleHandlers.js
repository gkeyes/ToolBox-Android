import { toast } from "sonner";
import { currentAccountCheck, onAccountInvalidated } from "../stores/syncStore.js";
import {
  activeArticle,
  updateArticleStarred,
  updateArticleStatus,
  queueArticleRead,
  markAllAsRead,
  markAboveAsRead,
  markBelowAsRead,
  fullTextLoadingId,
} from "../stores/articlesStore.js";
import minifluxAPI from "@/api/miniflux";
import { loadBestFullText } from "@/reading/fulltext.mjs";

function articleAction(operation) {
  return async (...args) => {
    try {
      await operation(...args);
    } catch (error) {
      if (error.code !== "ACCOUNT_CHANGED") toast.error(error.message || "操作失败，请检查网络后重试。");
    }
  };
}

export const handleMarkStatus = articleAction(updateArticleStatus);
// Automatic reads have an explicit target, even when a virtualized card re-enters.
export const handleMarkRead = articleAction(queueArticleRead);
export const handleToggleStar = articleAction(updateArticleStarred);
export const handleMarkAboveAsRead = articleAction(markAboveAsRead);
export const handleMarkBelowAsRead = articleAction(markBelowAsRead);
export const handleMarkAllRead = articleAction((type, id) =>
  type === "feed" || type === "category" ? markAllAsRead(type, id) : markAllAsRead());

let fullTextRequest = null;

function stopWaitingForFullText() {
  if (!fullTextRequest) return;
  fullTextRequest.controller.abort();
  fullTextRequest = null;
  fullTextLoadingId.set(null);
}

activeArticle.listen((article, previous) => {
  if (article?.id !== previous?.id) stopWaitingForFullText();
});
onAccountInvalidated(stopWaitingForFullText);

export const handleToggleContent = async (article) => {
  const current = activeArticle.get();
  if (!article || !current || current.id !== article.id) return;

  // The same action can end the wait. Its old completion must leave a new
  // request (including a retry of the same article) and its state alone.
  if (fullTextRequest) {
    stopWaitingForFullText();
    return;
  }

  const showOriginal = !current.shownOriginal;
  const check = currentAccountCheck();
  if (!showOriginal) {
    try { check(false); }
    catch (error) {
      if (error.code !== "ACCOUNT_CHANGED") throw error;
      return;
    }
    activeArticle.set({
      ...current, content: current.originalContent, shownOriginal: false,
      fullTextSource: null, fullTextBaseUrl: null, fullTextCandidates: null,
    });
    return;
  }

  const request = { controller: new AbortController() };
  fullTextRequest = request;
  fullTextLoadingId.set(current.id);
  try {
    check();
    const result = await loadBestFullText({
      article: current, api: minifluxAPI, signal: request.controller.signal,
    });
    if (fullTextRequest !== request) return;
    check(false);
    activeArticle.set({
      ...activeArticle.get(), content: result.content, shownOriginal: true,
      fullTextSource: result.source, fullTextBaseUrl: result.baseUrl, fullTextCandidates: result.candidates,
    });
  } catch (error) {
    if (fullTextRequest === request && error.code !== "ACCOUNT_CHANGED") {
      toast.error(error.message || "操作失败，请检查网络后重试。");
    }
  } finally {
    if (fullTextRequest === request) {
      fullTextRequest = null;
      fullTextLoadingId.set(null);
    }
  }
};

// Re-extract from the original URL regardless of the current mode. Media
// URLs captured at sync time (e.g. Telegram CDN links) expire or are bound
// to the fetching session, so a failed player retries by fetching fresh
// signed sources instead of replaying the stale candidates.
export const handleReloadFullText = async (article) => {
  const current = activeArticle.get();
  if (!article || !current || current.id !== article.id) return;
  if (fullTextRequest) return;
  const check = currentAccountCheck();
  const request = { controller: new AbortController() };
  fullTextRequest = request;
  fullTextLoadingId.set(current.id);
  try {
    check();
    const result = await loadBestFullText({
      article: current, api: minifluxAPI, signal: request.controller.signal,
    });
    if (fullTextRequest !== request) return;
    check(false);
    activeArticle.set({
      ...activeArticle.get(), content: result.content, shownOriginal: true,
      fullTextSource: result.source, fullTextBaseUrl: result.baseUrl, fullTextCandidates: result.candidates,
    });
  } catch (error) {
    if (fullTextRequest === request && error.code !== "ACCOUNT_CHANGED") {
      toast.error(error.message || "重新提取失败，请重试。");
    }
  } finally {
    if (fullTextRequest === request) {
      fullTextRequest = null;
      fullTextLoadingId.set(null);
    }
  }
};
