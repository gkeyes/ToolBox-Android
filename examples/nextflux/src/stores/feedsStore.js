import { atom, computed } from "nanostores";
import { persistentAtom } from "@nanostores/persistent";
import {
  getFeeds,
  getCategories,
  getArticleCounts,
} from "../db/storage";
import { filter } from "./articleFilter.js";
import { settingsState } from "@/stores/settingsStore.js";
import { lastSync, syncCommitted } from "./syncStore.js";
import { authState } from "./authStore.js";

export const feeds = atom([]);
// The article list and the search overlay share one title index per catalog.
export const feedTitleIndex = computed(feeds, items => new Map(items.map(feed => [feed.id, feed.title])));
export const categories = atom([]);
export const error = atom(null);
export const unreadCounts = atom({});
export const starredCounts = atom({});

export const categoryExpandedState = persistentAtom(
  "categoryExpanded",
  {},
  {
    encode: (value) => JSON.stringify(value),
    decode: (str) => {
      try {
        const value = JSON.parse(str);
        return value && typeof value === "object" && !Array.isArray(value) ? value : {};
      } catch { return {}; }
    },
  },
);

// 更新分类展开状态；exclusive 用于默认手风琴模式（只保留一个分组展开）。
export const updateCategoryExpandState = (categoryId, isExpanded, { exclusive = false } = {}) => {
  if (exclusive) {
    categoryExpandedState.set(isExpanded ? { [categoryId]: true } : {});
    return;
  }
  const currentState = categoryExpandedState.get();
  categoryExpandedState.set({
    ...currentState,
    [categoryId]: isExpanded,
  });
};

export const resetCategoryExpandState = () => categoryExpandedState.set({});

// categoryExpanded is persisted globally for the single stored account, so an
// account switch must not inherit the previous account's open groups (even when
// both accounts happen to use the same numeric category id). Ignore the initial
// restore/logout transition through an empty userId and reset only when moving
// from one signed-in account to a different signed-in account.
const categoryAccountKey = (auth) => `${auth?.serverUrl || ""}|${auth?.userId || ""}`;
let lastCategoryAccount = "";
authState.subscribe((auth) => {
  if (!auth?.userId) return;
  const next = categoryAccountKey(auth);
  if (lastCategoryAccount && lastCategoryAccount !== next) resetCategoryExpandState();
  lastCategoryAccount = next;
});

export const filteredFeeds = computed(
  [feeds, filter, starredCounts, unreadCounts, settingsState],
  ($feeds, $filter, $starredCounts, $unreadCounts, $settings) => {
    const visibleFeeds = $settings.showHiddenFeeds
      ? $feeds
      : $feeds.filter((feed) => !feed.hide_globally);
    return visibleFeeds.filter((feed) => {
      switch ($filter) {
        case "starred":
          return $starredCounts[feed.id] > 0;
        case "unread":
          return $unreadCounts[feed.id] > 0;
        default:
          return true;
      }
    });
  },
);

export const feedsByCategory = computed(
  [filteredFeeds, categories, unreadCounts, starredCounts],
  ($filteredFeeds, $categories, $unreadCounts, $starredCounts) => {
    const titles = new Map();
    for (const category of $categories) {
      if (!titles.has(category.id)) titles.set(category.id, category.title);
    }
    const groups = Object.create(null);
    for (const feed of $filteredFeeds) {
      const id = String(feed.categoryId || "uncategorized");
      const group = groups[id] ??= {
        id, title: titles.has(feed.categoryId) ? titles.get(feed.categoryId) : "未分类", isActive: false, feeds: [],
      };
      group.feeds.push({
        ...feed, unreadCount: $unreadCounts[feed.id] || 0, starredCount: $starredCounts[feed.id] || 0,
      });
    }
    return Object.values(groups).sort((a, b) => a.title.localeCompare(b.title));
  },
);

export const getCategoryCount = computed(
  [feeds, filter, starredCounts, unreadCounts],
  ($feeds, $filter, $starredCounts, $unreadCounts) => {
    const counts = $filter === "starred" ? $starredCounts : $unreadCounts;
    const totals = new Map();
    let uncategorized = 0;
    for (const feed of $feeds) {
      const count = counts[feed.id] || 0;
      totals.set(feed.categoryId, (totals.get(feed.categoryId) || 0) + count);
      if (!feed.categoryId) uncategorized += count;
    }
    return (id) => id === "uncategorized" ? uncategorized : totals.get(parseInt(id)) || 0;
  },
);

export const getFeedCount = computed(
  [filter, starredCounts, unreadCounts],
  ($filter, $starredCounts, $unreadCounts) => {
    const counts = $filter === "starred" ? $starredCounts : $unreadCounts;
    return (id) => counts[id] || 0;
  },
);

export const totalUnreadCount = computed([unreadCounts], ($unreadCounts) => {
  return Object.values($unreadCounts).reduce((sum, count) => sum + count, 0);
});

export const totalStarredCount = computed([starredCounts], ($starredCounts) => {
  return Object.values($starredCounts).reduce((sum, count) => sum + count, 0);
});

// How counts treat duplicates: with 隐藏重复条目 on, a hidden copy is not
// counted unread (toolbox/dedupe.mjs). Null when the filter is off.
export function duplicateView() {
  const settings = settingsState.get();
  if (settings.hideDuplicateArticles === false) return null;
  const list = feeds.get();
  return {
    hideDuplicates: true, match: settings.duplicateMatch, field: settings.sortField, direction: settings.sortDirection,
    feedIds: list.length ? list.filter((feed) => settings.showHiddenFeeds || !feed.hide_globally).map((feed) => feed.id) : undefined,
  };
}

export async function loadFeeds() {
  try {
    const [storedFeeds, storedCategories] = await Promise.all([getFeeds(), getCategories()]);
    feeds.set(storedFeeds || []);
    categories.set(storedCategories || []);
    const filteredFeeds = settingsState.get().showHiddenFeeds
      ? storedFeeds
      : storedFeeds.filter((feed) => !feed.hide_globally);

    const counts = await getArticleCounts(filteredFeeds.map((feed) => feed.id), duplicateView());
    unreadCounts.set(counts.unread);
    starredCounts.set(counts.starred);
  } catch (err) {
    error.set("加载订阅源失败");
    console.error(err);
  }
}

// A committed sync (first login, manual/background sync, OPML import) replaces the
// cached feeds/categories. Refresh the sidebar tree and list source names as soon
// as the cache commit lands, coalescing the lastSync + syncCommitted pair.
let refreshQueued = false;
function refreshFeedsSoon() {
  if (refreshQueued) return;
  refreshQueued = true;
  queueMicrotask(() => {
    refreshQueued = false;
    void loadFeeds();
  });
}
lastSync.subscribe((next, previous) => {
  if (next && next !== previous) refreshFeedsSoon();
});
syncCommitted.subscribe((next, previous) => {
  if (next && next !== previous && next.outcome === "committed") refreshFeedsSoon();
});

// Turning 隐藏重复条目 on or off, changing 查重方式, or changing the order (which decides the
// copy that is kept), changes the counts.
let countSettings = null;
settingsState.subscribe((settings) => {
  const next = [settings.hideDuplicateArticles, settings.duplicateMatch, settings.sortField, settings.sortDirection, settings.showHiddenFeeds].join("|");
  const changed = countSettings !== null && countSettings !== next;
  countSettings = next;
  if (changed && feeds.get().length) void loadFeeds();
});
