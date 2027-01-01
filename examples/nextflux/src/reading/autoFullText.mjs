import { isTelegramArticleUrl } from "./adapters/telegram.mjs";

// Telegram post entries normally open as short summaries. Default them to one
// automatic full-text attempt even without the per-feed switch; every other
// feed keeps its existing opt-in setting.
export function shouldAutoFullText({ article, feedId, feedEnabled } = {}) {
  if (article?.id == null || article?.shownOriginal) return false;
  if (isTelegramArticleUrl(article?.url)) return true;
  return feedId != null && feedEnabled === true;
}
