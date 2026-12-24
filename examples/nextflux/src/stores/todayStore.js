import { atom, computed } from "nanostores";
import { selectSettings } from "../lib/selectSettings.mjs";
import { openArticleQuery, readArticleQueryPage, closeArticleQuery } from "../db/storage.js";
import { settingsState } from "./settingsStore.js";
import { authState } from "./authStore.js";
import { feeds, unreadCounts } from "./feedsStore.js";
import { lastSync } from "./syncStore.js";
import { runtimeForeground } from "../toolbox/foreground.js";
import { getAcknowledgedArticleState } from "./articlesStore.js";
import { startOfDay } from "../toolbox/board/board.mjs";
import { loadTodayCache, saveTodayCache, clearTodayCache } from "../toolbox/today/storage.mjs";

export const todayUnread = atom(0);
export const localDay = () => startOfDay().getTime();
export const todayDay = atom(localDay());
export const todaySettings = selectSettings(settingsState,
  ["showHiddenFeeds", "hideDuplicateArticles", "duplicateMatch", "sortField", "sortDirection"]);
// Reloading unchanged feed objects after sync must not clear the viewport.
// A real change in visibility, unlike a title or icon update, invalidates it.
export const todayVisibility = computed([feeds, todaySettings], (list, settings) => list
  .filter(feed => settings.showHiddenFeeds || !feed.hide_globally)
  .map(feed => feed.id).sort((a, b) => a - b).join(","));
const resumed = atom(0);
export const todayRevision = computed([lastSync, resumed], (sync, wake) => ({ sync, wake }));
export const todayAccount = (auth = authState.get()) => auth?.userId ? JSON.stringify([auth.serverUrl, String(auth.userId)]) : "";
const storage = () => window.ToolBox.storage;
let pending = Promise.resolve();

export function restoreMerge(account, day) {
  return loadTodayCache(storage(), account, day);
}
export function persistMerge(account, day, value, live) {
  pending = saveTodayCache(storage(), account, day, value, live);
  return pending;
}
export function flushToday() { return pending.catch(() => {}); }
export function forgetToday(account) {
  if (account) return clearTodayCache(storage(), account);
}

function query(filter, start) {
  const settings = todaySettings.get();
  return openArticleQuery({ type: "all", filter, pageSize: 128,
    catalogScope: settings.showHiddenFeeds ? "all" : "visible",
    direction: settings.sortDirection, field: settings.sortField,
    hideDuplicates: settings.hideDuplicateArticles !== false, duplicateMatch: settings.duplicateMatch,
    arrivalRange: { start, now: Date.now() } });
}

// A separate short-lived query keeps the sidebar independent of the reader's
// pagination session. Counting does not fetch body documents or page data.
export function watchToday() {
  let version = 0, timer, midnight;
  const refresh = () => {
    clearTimeout(timer);
    const current = ++version;
    const account = todayAccount();
    if (!account) { todayUnread.set(0); return; }
    timer = setTimeout(async () => {
      try {
        const result = await query("unread", todayDay.get());
        if (version === current && todayAccount() === account) todayUnread.set(result.total);
        await closeArticleQuery(result.queryId);
      } catch { /* A failed count must not block the reader. Retry on the next change. */ }
    }, 80);
  };
  const tick = () => {
    clearTimeout(midnight);
    const day = localDay();
    if (day !== todayDay.get()) { todayDay.set(day); todayUnread.set(0); }
    const tomorrow = new Date(day);
    tomorrow.setDate(tomorrow.getDate() + 1);
    midnight = setTimeout(tick, Math.max(1, tomorrow.getTime() - Date.now() + 10));
    refresh();
  };
  const stop = [authState, feeds, unreadCounts, lastSync, todaySettings].map(store => store.listen(refresh));
  stop.push(runtimeForeground.listen(visible => {
    if (!visible) return;
    const previous = todayDay.get();
    tick();
    // A previously future-dated row may now belong to the current day.
    if (previous === todayDay.get()) resumed.set(resumed.get() + 1);
  }));
  tick();
  return () => {
    version++;
    clearTimeout(timer);
    clearTimeout(midnight);
    stop.forEach(unsubscribe => unsubscribe());
    todayUnread.set(0);
  };
}

// One frozen ID sequence, bounded worker messages, no partial list to be
// mistaken for a full-day snapshot. Apply writes acknowledged between pages.
export async function loadTodayRows(day, starred, live) {
  const { queryId } = await query(starred ? "starred" : "all", day);
  const pages = [];
  try {
    for (let page = 1; live(); page++) {
      const result = await readArticleQueryPage(queryId, page);
      pages.push(result);
      if (!result.hasMore) break;
    }
  } finally { await closeArticleQuery(queryId); }
  if (!live()) return null;
  return pages.flatMap(({ items, revision }) => items.map(row => {
    const next = getAcknowledgedArticleState(row.id);
    return next && next.revision > revision ? { ...row, status: next.status, starred: next.starred } : row;
  }));
}
