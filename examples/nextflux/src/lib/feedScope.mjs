// The same catalogue membership drives lists, board sources and bulk actions.
export function feedCatalog(feeds, showHidden = false) {
  const catalog = new Map();
  for (const feed of feeds) if (showHidden || !feed.hide_globally) catalog.set(feed.id, feed);
  return catalog;
}

export function scopedFeedIds(catalog, type, id) {
  if (type === "feed") return catalog.has(id) ? [id] : [];
  if (type !== "category") return Array.from(catalog.keys());
  const ids = [];
  for (const feed of catalog.values()) if (feed.categoryId === id) ids.push(feed.id);
  return ids;
}
