import test from "node:test";
import assert from "node:assert/strict";
import { createNativeArticleCache, NATIVE_META_KEY } from "../src/toolbox/native-cache.js";
import { createArticleCache, CACHE_PREFIX, ROOT_KEY } from "../src/toolbox/cache.js";

/**
 * In-memory reference implementation matching RoomToolRecordRepository semantics
 * (composite sort with numeric recordId tie-break, native dedupe, counts, patch, delete).
 */
function createMemoryRecordStorage() {
  const kv = new Map();
  const cols = new Map();
  const colMap = (name) => {
    if (!cols.has(name)) cols.set(name, new Map());
    return cols.get(name);
  };
  const compareRows = (a, b, sortBy, descending) => {
    const field = sortBy === "secondary" ? "sortSecondary" : "sortPrimary";
    const left = a[field] ?? "";
    const right = b[field] ?? "";
    let cmp = left < right ? -1 : left > right ? 1 : 0;
    if (cmp === 0) {
      const numA = Number.parseInt(a.id, 10);
      const numB = Number.parseInt(b.id, 10);
      const aInt = Number.isFinite(numA) ? numA : 0;
      const bInt = Number.isFinite(numB) ? numB : 0;
      cmp = aInt - bInt;
      if (cmp === 0) cmp = a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    }
    return descending ? -cmp : cmp;
  };
  const computeHidden = (rows, mode) => {
    if (!mode || mode === "none" || rows.length < 2) return new Set();
    const check1 = mode === "key1" || mode === "either";
    const check2 = mode === "key2" || mode === "either";
    const seen1 = new Set();
    const seen2 = new Set();
    const hidden = new Set();
    for (const row of rows) {
      const k1 = check1 ? row.dedupeKey1 : "";
      const k2 = check2 ? row.dedupeKey2 : "";
      if ((k1 && seen1.has(k1)) || (k2 && seen2.has(k2))) {
        hidden.add(row.id);
      } else {
        if (k1) seen1.add(k1);
        if (k2) seen2.add(k2);
      }
    }
    return hidden;
  };
  const toWire = (row) => ({
    id: row.id,
    groupKey: row.groupKey,
    tag1: row.tag1,
    tag2: row.tag2,
    sortPrimary: row.sortPrimary,
    sortSecondary: row.sortSecondary,
    value: structuredClone(row.value),
    updatedAt: row.updatedAt,
  });

  const stats = { getCalls: 0, queryCalls: 0, countCalls: 0 };

  const storage = {
    kv,
    cols,
    stats,
    async get(key) { return kv.has(key) ? structuredClone(kv.get(key)) : null; },
    async getMany(keys) { return keys.map((key) => (kv.has(key) ? structuredClone(kv.get(key)) : null)); },
    async apply({ set = [], remove = [] } = {}) {
      for (const key of remove) kv.delete(key);
      for (const item of set) kv.set(item.key, structuredClone(item.value));
    },
    async set(key, value) { kv.set(key, structuredClone(value)); },
    async remove(key) { kv.delete(key); },
    async keys() { return [...kv.keys()]; },
    async clear() { kv.clear(); },
    records: {
      async get({ collection, ids }) {
        stats.getCalls += 1;
        const map = colMap(collection);
        return ids.map((id) => map.get(String(id))).filter(Boolean).map(toWire);
      },
      async put({ collection, items }) {
        const map = colMap(collection);
        const now = Date.now();
        for (const item of items) {
          map.set(String(item.id), {
            id: String(item.id),
            groupKey: item.groupKey ?? "",
            tag1: item.tag1 ?? "",
            tag2: item.tag2 ?? "",
            sortPrimary: item.sortPrimary ?? "",
            sortSecondary: item.sortSecondary ?? "",
            searchText: item.searchText ?? "",
            dedupeKey1: item.dedupeKey1 ?? "",
            dedupeKey2: item.dedupeKey2 ?? "",
            value: structuredClone(item.value),
            updatedAt: now,
          });
        }
      },
      async patch({ collection, patches }) {
        const map = colMap(collection);
        const now = Date.now();
        const updated = [];
        for (const patch of patches) {
          const cur = map.get(String(patch.id));
          if (!cur) continue;
          const next = {
            ...cur,
            ...(patch.groupKey !== undefined ? { groupKey: patch.groupKey } : {}),
            ...(patch.tag1 !== undefined ? { tag1: patch.tag1 } : {}),
            ...(patch.tag2 !== undefined ? { tag2: patch.tag2 } : {}),
            ...(patch.sortPrimary !== undefined ? { sortPrimary: patch.sortPrimary } : {}),
            ...(patch.sortSecondary !== undefined ? { sortSecondary: patch.sortSecondary } : {}),
            ...(patch.searchText !== undefined ? { searchText: patch.searchText } : {}),
            ...(patch.dedupeKey1 !== undefined ? { dedupeKey1: patch.dedupeKey1 } : {}),
            ...(patch.dedupeKey2 !== undefined ? { dedupeKey2: patch.dedupeKey2 } : {}),
            ...(patch.value !== undefined ? { value: structuredClone(patch.value) } : {}),
            updatedAt: now,
          };
          map.set(next.id, next);
          updated.push(toWire(next));
        }
        return updated;
      },
      async delete({ collection, ids, groupKeys, tag1, tag2, all }) {
        const map = colMap(collection);
        let deleted = 0;
        if (all) { deleted = map.size; map.clear(); return { deleted }; }
        const idSet = ids ? new Set(ids.map(String)) : null;
        const groupSet = groupKeys ? new Set(groupKeys.map(String)) : null;
        for (const [id, row] of [...map.entries()]) {
          if (idSet && !idSet.has(id)) continue;
          if (groupSet && !groupSet.has(row.groupKey)) continue;
          if (tag1 !== undefined && row.tag1 !== tag1) continue;
          if (tag2 !== undefined && row.tag2 !== tag2) continue;
          map.delete(id);
          deleted += 1;
        }
        return { deleted };
      },
      async query(req) {
        stats.queryCalls += 1;
        const map = colMap(req.collection);
        const sortBy = req.sortBy ?? "primary";
        const descending = req.descending ?? true;
        const sortCol = sortBy === "secondary" ? "sortSecondary" : "sortPrimary";
        const allRows = [...map.values()].sort((a, b) => compareRows(a, b, sortBy, descending));
        let hidden = new Set();
        if (req.dedupe && req.dedupe !== "none") {
          const scopeGroups = req.dedupeGroupKeys ?? req.groupKeys;
          const scopeGroupSet = scopeGroups ? new Set(scopeGroups.map(String)) : null;
          const scopeRows = allRows.filter((row) =>
            (!scopeGroupSet || scopeGroupSet.has(row.groupKey)) &&
            (req.tag1Not === undefined || row.tag1 !== req.tag1Not) &&
            (req.dedupeTag2Only === undefined || row.tag2 === req.dedupeTag2Only));
          hidden = computeHidden(scopeRows, req.dedupe);
        }
        const idSet = req.ids ? new Set(req.ids.map(String)) : null;
        const groupSet = req.groupKeys ? new Set(req.groupKeys.map(String)) : null;
        const needle = req.search ? req.search.trim().toLowerCase() : null;
        const matching = allRows.filter((row) => {
          if (hidden.has(row.id)) return false;
          if (idSet && !idSet.has(row.id)) return false;
          if (groupSet && !groupSet.has(row.groupKey)) return false;
          if (req.tag1 !== undefined && row.tag1 !== req.tag1) return false;
          if (req.tag1Not !== undefined && row.tag1 === req.tag1Not) return false;
          if (req.tag2 !== undefined && row.tag2 !== req.tag2) return false;
          if (needle && !row.searchText.includes(needle)) return false;
          if (req.sortMin !== undefined && row[sortCol] < req.sortMin) return false;
          if (req.sortMax !== undefined && row[sortCol] > req.sortMax) return false;
          return true;
        });
        const total = matching.length;
        const offset = req.offset ?? 0;
        const limit = req.limit ?? 50;
        const slice = matching.slice(offset, offset + limit);
        return {
          items: req.idsOnly ? [] : slice.map(toWire),
          ids: slice.map((row) => row.id),
          total,
          hasMore: offset + slice.length < total,
        };
      },
      async counts(req) {
        stats.countCalls += 1;
        const map = colMap(req.collection);
        const sortBy = req.sortBy ?? "primary";
        const descending = req.descending ?? true;
        const allRows = [...map.values()].sort((a, b) => compareRows(a, b, sortBy, descending));
        const scopeGroups = req.dedupeGroupKeys ?? req.groupKeys;
        const scopeGroupSet = scopeGroups ? new Set(scopeGroups.map(String)) : null;
        const scopeRows = allRows.filter((row) =>
          (!scopeGroupSet || scopeGroupSet.has(row.groupKey)) &&
          (req.tag1Not === undefined || row.tag1 !== req.tag1Not) &&
          (req.tag2 === undefined || row.tag2 === req.tag2));
        const hidden = computeHidden(scopeRows, req.dedupe);
        const targetGroups = req.groupKeys ? new Set(req.groupKeys.map(String)) : null;
        const byGroup = {};
        let total = 0;
        for (const row of scopeRows) {
          if (hidden.has(row.id)) continue;
          if (targetGroups && !targetGroups.has(row.groupKey)) continue;
          if (req.tag1 !== undefined && row.tag1 !== req.tag1) continue;
          byGroup[row.groupKey] = (byGroup[row.groupKey] || 0) + 1;
          total += 1;
        }
        return { byGroup, total };
      },
      async clear(collection) {
        if (collection) cols.delete(collection);
        else cols.clear();
      },
    },
  };
  return storage;
}

const sampleFeeds = [
  { id: 1, title: "Feed One", category: { id: 10, title: "Tech" }, hide_globally: false },
  { id: 2, title: "Feed Two", category: { id: 10, title: "Tech" }, hide_globally: false },
  { id: 3, title: "Hidden Feed", category: { id: 20, title: "Noise" }, hide_globally: true },
];
const sampleCategories = [
  { id: 10, title: "Tech", hide_globally: false },
  { id: 20, title: "Noise", hide_globally: true },
];

function makeArticle(id, overrides = {}) {
  return {
    id,
    feedId: 1,
    title: `Article ${id}`,
    url: `https://example.test/a/${id}`,
    status: "unread",
    starred: 0,
    published_at: `2026-12-24T10:${String(id % 60).padStart(2, "0")}:00Z`,
    created_at: `2026-12-24T10:${String(id % 60).padStart(2, "0")}:00Z`,
    changed_at: `2026-12-24T10:${String(id % 60).padStart(2, "0")}:00Z`,
    content: `<p>Body for article ${id}</p>`,
    enclosures: [],
    ...overrides,
  };
}

test("native cache supports sync, pagination, readArticle, dedupe, counts, and snapshot-stable scroll", async () => {
  const storage = createMemoryRecordStorage();
  const cache = createNativeArticleCache(storage);
  const account = { serverUrl: "https://miniflux.example", userId: 7 };
  await cache.initialize(account);

  const token = await cache.prepareSync({ account, syncedAt: "2026-12-24T12:00:00Z" });
  await cache.applySyncBatch(token, [
    makeArticle(1, { feedId: 1, title: "Same Story", url: "https://example.test/s/1", published_at: "2026-12-24T10:01:00Z" }),
    makeArticle(2, { feedId: 2, title: "Same Story", url: "https://example.test/s/2", published_at: "2026-12-24T10:02:00Z" }),
    makeArticle(3, { feedId: 1, title: "Unique Beta", published_at: "2026-12-24T10:03:00Z", starred: 1 }),
    makeArticle(4, { feedId: 2, title: "Unique Gamma", published_at: "2026-12-24T10:04:00Z" }),
    makeArticle(5, { feedId: 3, title: "Hidden Feed Story", published_at: "2026-12-24T10:05:00Z" }),
  ]);
  const meta = await cache.commitSync(token, { feeds: sampleFeeds, categories: sampleCategories });
  assert.equal(meta.version, 4);
  assert.equal(meta.lastSyncTime, "2026-12-24T12:00:00Z");

  // With hideDuplicates across visible feeds [1, 2]: article 2 (10:02) keeps "Same Story", article 1 (10:01) is hidden.
  const counts = await cache.counts([1, 2], { hideDuplicates: true, match: "either", field: "published_at", direction: "desc", feedIds: [1, 2] });
  assert.deepEqual(counts, { unread: { 1: 1, 2: 2 }, starred: { 1: 1, 2: 0 } });

  // Open paginated unread query (pageSize: 2) and mark page 1 read before reading page 2.
  const q = await cache.openQuery({
    catalogScope: "visible", type: "all", filter: "unread",
    hideDuplicates: true, duplicateMatch: "either", field: "published_at", direction: "desc", pageSize: 2,
  });
  assert.equal(q.total, 3);
  const page1 = await cache.readQueryPage(q.queryId, 1);
  assert.deepEqual(page1.items.map((a) => a.id), [4, 3]);
  assert.equal(page1.hasMore, true);

  // Marking article 2 read hides its unread duplicate (article 1) from unread counts too!
  const patchRes = await cache.patchState([{ id: 2, status: "read" }], {
    hideDuplicates: true, match: "either", field: "published_at", direction: "desc", feedIds: [1, 2],
  });
  assert.equal(patchRes.counts.unread[1], 1);
  assert.equal(patchRes.counts.unread[2], 1);

  // Snapshot stability: page 2 still returns article 2 without skipping!
  const page2 = await cache.readQueryPage(q.queryId, 2);
  assert.deepEqual(page2.items.map((a) => a.id), [2]);
  assert.equal(page2.hasMore, false);
  await cache.closeQuery(q.queryId);

  // readArticle fetches body + attaches feed.
  const full = await cache.readArticle(3);
  assert.equal(full.content, "<p>Body for article 3</p>");
  assert.equal(full.feed.title, "Feed One");
});

test("native cache handles arrivalRange, boardDay with non-UTC offsets, and backlog projections", async () => {
  const storage = createMemoryRecordStorage();
  const cache = createNativeArticleCache(storage);
  const account = { serverUrl: "https://miniflux.example", userId: 8 };
  await cache.initialize(account);

  const token = await cache.prepareSync({ account, syncedAt: "2026-12-24T18:00:00Z" });
  await cache.applySyncBatch(token, [
    makeArticle(10, { feedId: 1, title: "Yesterday", created_at: "2026-12-23T12:00:00Z", published_at: "2026-12-23T12:00:00Z" }),
    // 2026-12-24T15:30:00-02:00 == 2026-12-24T17:30:00Z (after start 16:00Z!)
    makeArticle(11, { feedId: 1, title: "Offset Arrival", created_at: "2026-12-24T15:30:00-02:00", published_at: "2026-12-24T15:30:00-02:00" }),
    makeArticle(12, { feedId: 2, title: "UTC Arrival", created_at: "2026-12-24T17:00:00Z", published_at: "2026-12-24T17:00:00Z" }),
  ]);
  await cache.commitSync(token, { feeds: sampleFeeds, categories: sampleCategories });

  const start = Date.parse("2026-12-24T16:00:00Z");
  const now = Date.parse("2026-12-24T18:00:00Z");

  const boardRows = await cache.selectMetadata({ catalogScope: "visible", boardDay: { start, now }, projection: "board" });
  assert.deepEqual(boardRows.map((r) => r.id).sort((a, b) => a - b), [11, 12]);
  assert.equal("coverSources" in boardRows[0], false);

  const todayQ = await cache.openQuery({
    catalogScope: "visible", filter: "unread", arrivalRange: { start, now },
    field: "published_at", direction: "desc", pageSize: 10,
  });
  const todayPage = await cache.readQueryPage(todayQ.queryId, 1);
  assert.deepEqual(todayPage.items.map((r) => r.id).sort((a, b) => a - b), [11, 12]);

  const scopeQ = await cache.openQuery({
    ids: [10, 11, 12], catalogScope: "visible", filter: "unread", backlog: "scope", pageSize: 10,
  });
  const scopePage = await cache.readQueryPage(scopeQ.queryId, 1);
  assert.deepEqual(scopePage.items.sort((a, b) => a - b), [10, 11, 12]);
});

test("native cache enforces retention pruning, sync conflict protection, and one-time legacy v3 migration", async () => {
  const storage = createMemoryRecordStorage();
  const account = { serverUrl: "https://miniflux.example", userId: 9 };

  // Seed a legacy v3 KV cache first.
  const legacy = createArticleCache(storage, { autoGc: false });
  await legacy.initialize(account);
  const legacyToken = await legacy.prepareSync({ account, syncedAt: "2026-12-24T08:00:00Z" });
  await legacy.applySyncBatch(legacyToken, [
    makeArticle(101, { status: "read", starred: 0, title: "Old Read" }),
    makeArticle(102, { status: "read", starred: 1, title: "Old Starred" }),
    makeArticle(103, { status: "unread", starred: 0, title: "Fresh Unread" }),
  ]);
  await legacy.commitSync(legacyToken, { feeds: sampleFeeds, categories: sampleCategories });
  assert.equal(storage.kv.has(ROOT_KEY), true);

  // Initialize native v4 cache on top of legacy v3 KV storage -> streaming metadata-first migration!
  const progressEvents = [];
  const deferredCache = createNativeArticleCache(storage, { legacyBodyMigrationDelayMs: 60_000 });
  const migratedMeta = await deferredCache.initialize(account, {
    onProgress: (event) => progressEvents.push(event),
  });
  assert.equal(migratedMeta.version, 4);
  assert.equal(migratedMeta.lastSyncTime, "2026-12-24T08:00:00Z");
  assert.equal(storage.kv.has(NATIVE_META_KEY), true);
  assert.equal(progressEvents.some((e) => e.stage === "migrate" && e.count === 3), true);
  // Startup finished with metadata indexed and WITHOUT blocking on eager body reads!
  assert.equal(storage.cols.get("articles").size, 3);
  assert.equal(storage.cols.get("bodies")?.size ?? 0, 0);
  // Public metadata never leaks internal legacyBodyRef.
  const meta103 = await deferredCache.readMetadata(103);
  assert.equal(Object.hasOwn(meta103, "legacyBodyRef"), false);
  // On-demand readArticle works immediately before background body migration finishes.
  const onDemand103 = await deferredCache.readArticle(103);
  assert.equal(onDemand103.title, "Fresh Unread");
  assert.equal(onDemand103.content, "<p>Body for article 103</p>");
  assert.equal(Object.hasOwn(onDemand103, "legacyBodyRef"), false);
  deferredCache.dispose();

  // Reopen with immediate background migration -> migrates remaining bodies and deletes all legacy v3 KV keys.
  const nativeCache = createNativeArticleCache(storage, { legacyBodyMigrationDelayMs: 0 });
  await nativeCache.initialize(account);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal([...storage.kv.keys()].some((k) => k.startsWith(CACHE_PREFIX)), false);
  assert.equal(storage.cols.get("bodies").size, 3);
  assert.equal(storage.kv.get(NATIVE_META_KEY).legacyBodyMigrationPending, undefined);
  assert.equal(storage.kv.get(NATIVE_META_KEY).legacyCleanupPending, undefined);

  const migratedArticle = await nativeCache.readArticle(102);
  assert.equal(migratedArticle.title, "Old Starred");
  assert.equal(migratedArticle.content, "<p>Body for article 102</p>");

  // Sync with oldestServerReadId=102 should prune 101 (read, unstarred) while keeping 102 (starred) and 103 (unread).
  const syncToken = await nativeCache.prepareSync({ account, syncedAt: "2026-12-24T09:00:00Z" });
  await nativeCache.applySyncBatch(syncToken, [makeArticle(104, { status: "unread" })]);
  await nativeCache.commitSync(syncToken, {
    feeds: sampleFeeds,
    categories: sampleCategories,
    oldestServerReadId: 102,
  });
  assert.equal(await nativeCache.readMetadata(101), null);
  assert.notEqual(await nativeCache.readMetadata(102), null);
  assert.notEqual(await nativeCache.readMetadata(103), null);
  assert.notEqual(await nativeCache.readMetadata(104), null);

  // Interactive conflict during sync throws SYNC_STATE_CONFLICT when feed is removed.
  const conflictToken = await nativeCache.prepareSync({ account, syncedAt: "2026-12-24T10:00:00Z" });
  await nativeCache.patchState([{ id: 103, starred: 1 }]);
  await assert.rejects(
    nativeCache.commitSync(conflictToken, { feeds: sampleFeeds.filter((f) => f.id !== 1), categories: sampleCategories }),
    (err) => err.code === "SYNC_STATE_CONFLICT",
  );
  await nativeCache.abortSync(conflictToken);

  // Clear wipes records & metadata cleanly.
  await nativeCache.clear();
  assert.equal(storage.cols.size, 0);
  assert.equal(await nativeCache.readMetadata(103), null);
});
