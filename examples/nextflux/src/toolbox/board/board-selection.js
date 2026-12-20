import { feedCatalog } from "../../lib/feedScope.mjs";
import { getArticleById, getCachedArticleMetadata, getFeeds } from "@/db/storage.js";
import { boardArticle, rankedUnread, todaysUnread } from "./board.mjs";
import { createBoardFullTextReader } from "./board-fulltext.mjs";

// Lazy-load full-text extractors only when an article actually needs web/server
// full-text enrichment, keeping startup lean and test stubs decoupled.
async function fetchBestArticleFullText(article, { signal } = {}) {
  const [{ default: minifluxAPI }, { loadBestFullText }] = await Promise.all([
    import("@/api/miniflux"),
    import("@/reading/fulltext.mjs"),
  ]);
  return loadBestFullText({ article, api: minifluxAPI, signal });
}

const fullTextReader = createBoardFullTextReader({
  getCached: (article) => getArticleById(article.id),
  fetchFullText: fetchBestArticleFullText,
});

// History supplies an explicit set of IDs; today uses the local calendar day.
// Both produce the same source records and apply the same reader preferences.
export async function loadBoardArticles(settings, { ids, today = false } = {}) {
  if (ids?.length === 0) return [];
  const feeds = feedCatalog(await getFeeds(), settings.showHiddenFeeds);
  const rows = await getCachedArticleMetadata({ ids, filter: "unread" });
  const rank = today ? todaysUnread : rankedUnread;
  return rank(rows, {
    isVisibleFeed: (id) => feeds.has(id),
    hideDuplicates: settings.hideDuplicateArticles !== false,
    duplicateMatch: settings.duplicateMatch,
  }).map((row) => boardArticle(row, feeds));
}

export async function readBoardBody(article, limit, options = {}) {
  return fullTextReader.read(article, limit, options);
}

export function clearBoardFullTextCache() {
  fullTextReader.clear();
}
