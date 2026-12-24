// The recent window is additional to unread/bookmarked articles. Zero keeps
// the existing sync policy without prefetching or pruning a recent window.
// Explicit opt-in only: the server re-sends this window on every sync. The
// cursor reader still streams it in pages instead of expanding the page size.
export const RECENT_CACHE_LIMITS = Object.freeze([50, 100, 200, 500, 1000, 2000, 5000, 10000]);
export const DEFAULT_RECENT_CACHE_LIMIT = 200;

export function normalizeRecentCacheLimit(value) {
  const candidate = typeof value === "number" || (typeof value === "string" && value.trim() !== "")
    ? Number(value) : Number.NaN;
  return candidate === 0 || RECENT_CACHE_LIMITS.includes(candidate) ? candidate : DEFAULT_RECENT_CACHE_LIMIT;
}
