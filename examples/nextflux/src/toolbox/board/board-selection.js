import { feedCatalog } from "../../lib/feedScope.mjs";
import { getCachedArticleMetadata, getFeeds } from "@/db/storage.js";
import { boardArticle, rankedUnread, todaysUnread } from "./board.mjs";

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
