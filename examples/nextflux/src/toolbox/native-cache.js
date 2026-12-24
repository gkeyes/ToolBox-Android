import { feedCatalog, scopedFeedIds } from "../lib/feedScope.mjs";
import { currentArticleMetadata, deriveArticleMetadata } from "./cache-metadata.js";
import { createArticleCache, CACHE_PREFIX, ROOT_KEY, LEGACY_PREFIX } from "./cache.js";
import { LEGACY_MANIFEST_KEY } from "./cache-legacy.js";
import { dedupeArticles, duplicateTitle, duplicateUrl } from "./dedupe.mjs";
import { arrivedAt } from "./arrival.mjs";
import { fingerprint } from "./today/projection.mjs";

export const NATIVE_CACHE_PREFIX = "nextflux.cache.v4.";
export const NATIVE_META_KEY = `${NATIVE_CACHE_PREFIX}meta`;
const FEEDS_KEY = `${NATIVE_CACHE_PREFIX}feeds`;
const CATEGORIES_KEY = `${NATIVE_CACHE_PREFIX}categories`;
const ICONS_KEY = `${NATIVE_CACHE_PREFIX}icons`;

const ARTICLES_COL = "articles";
const BODIES_COL = "bodies";
const BODIES_STAGE_COL = "bodies_stage";
const TABLES = ["feeds", "categories", "feedIcons"];
const WRITE_BATCH = 64;
const READ_BATCH = 128;
const QUERY_ID_PAGE = 50_000;

const encoder = new TextEncoder();
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const clone = (value) => value === undefined ? undefined : structuredClone(value);
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const fail = (message, code = "CACHE_INVALID") => Object.assign(new Error(message), { code });
const cancelled = () => fail("登录状态已改变，此次操作已停止。", "ACCOUNT_CHANGED");
const invalid = () => fail("阅读缓存格式或内容损坏，请退出登录后重新同步。");
const validId = (id) => Number.isSafeInteger(id) && id >= 0;
const keyOf = (table, row) => table === "feedIcons" ? row.feedId : row.id;

const articleIdSet = (ids) => {
  if (!Array.isArray(ids) || ids.some((id) => !validId(id))) {
    throw fail("文章缓存保留范围无效，请重新同步。", "INVALID_REQUEST");
  }
  return new Set(ids);
};

const emptyMeta = (account = null, revision = 0) => ({
  version: 4, revision, account, lastSyncTime: null,
});

const emptyCatalogs = () => ({
  feeds: new Map(),
  categories: new Map(),
  feedIcons: new Map(),
});

async function bodyDigest(value) {
  const bytes = encoder.encode(JSON.stringify(value));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((item) => item.toString(16).padStart(2, "0")).join("");
}

function toRecordItem(row) {
  return {
    id: String(row.id),
    groupKey: String(row.feedId ?? ""),
    tag1: row.status || "",
    tag2: row.starred === 1 ? "1" : "0",
    sortPrimary: row.published_at || "",
    sortSecondary: row.created_at || "",
    searchText: typeof row.title === "string" ? row.title.toLowerCase() : "",
    dedupeKey1: duplicateTitle(row),
    dedupeKey2: duplicateUrl(row),
    value: row,
  };
}

function toBodyRecordItem(id, feedId, body) {
  return {
    id: String(id),
    groupKey: String(feedId ?? ""),
    value: body,
  };
}

function mapDedupeMode(enabled, match) {
  if (!enabled) return "none";
  if (match === "title") return "key1";
  if (match === "url") return "key2";
  return "either";
}

function mapSortBy(field) {
  return field === "created_at" ? "secondary" : "primary";
}

function sortRows(rows, field = "published_at", direction = "desc") {
  rows.sort((a, b) => {
    const left = a[field] ?? "";
    const right = b[field] ?? "";
    return left < right ? -1 : left > right ? 1 : a.id - b.id;
  });
  if (direction === "desc") rows.reverse();
  return rows;
}

const matchesRow = (row, query = {}) => (!query.feedIds || query.feedIds.has(row.feedId)) &&
  (query.filter === "unread" ? row.status === "unread" :
    query.filter === "starred" ? row.starred === 1 : row.status !== "removed") &&
  (query.statusNot === undefined || row.status !== query.statusNot) &&
  (!query.keyword || row.title?.toLowerCase().includes(query.keyword)) &&
  (query.createdAfter === undefined || Date.parse(row.created_at || "") > query.createdAfter) &&
  (!query.boardDay || arrivedAt(row, query.boardDay.now) >= query.boardDay.start);

const overlayFields = (row, fields) => fields && Object.entries(fields).some(([key, value]) => row[key] !== value)
  ? { ...row, ...fields } : row;

function sameArticleRow(previous, next) {
  if (!previous) return false;
  const keys = Object.keys(next);
  return keys.length === Object.keys(previous).length && keys.every((key) => {
    const value = next[key];
    return Object.hasOwn(previous, key) && (value === previous[key] ||
      (value !== null && typeof value === "object" && same(value, previous[key])));
  });
}

export function createNativeArticleCache(storage, options = {}) {
  if (!storage?.getMany || !storage?.apply || !storage?.keys || !storage?.records?.query) {
    throw fail("当前运行环境不支持原生索引存储接口。", "UNSUPPORTED");
  }
  const records = storage.records;
  let meta = emptyMeta();
  let catalogs = emptyCatalogs();
  let loaded = null;
  let epoch = 0;
  let serial = 0;
  let writer = Promise.resolve();
  let stagingWriter = Promise.resolve();
  let syncStage = null;
  let clearing = null;
  let clearingFailed = false;
  const stages = new Set();
  const queries = new Map();
  const shortBodyDigests = new Map();
  const visibleCatalogs = new WeakMap();
  const digest = options.digest || bodyDigest;
  const deriveMetadata = options.deriveMetadata || deriveArticleMetadata;
  const tokenPrefix = options.tokenPrefix || globalThis.crypto.randomUUID().replaceAll("-", "");

  const checkEpoch = (value) => { if (value !== epoch) throw cancelled(); };
  const checkStage = (stage) => { checkEpoch(stage.epoch); if (!stages.has(stage) || stage.aborted) throw cancelled(); };
  const yieldBackground = async (expectedEpoch) => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    checkEpoch(expectedEpoch);
  };
  const enqueue = (operation) => {
    const expectedEpoch = epoch;
    const pending = writer.then(() => { checkEpoch(expectedEpoch); return operation(); });
    writer = pending.catch(() => {});
    return pending;
  };

  function visibleCatalog(feeds) {
    if (!visibleCatalogs.has(feeds)) {
      visibleCatalogs.set(feeds, feedCatalog(feeds.values()));
    }
    return visibleCatalogs.get(feeds);
  }

  function mapRows(table, values, before = new Map()) {
    if (!Array.isArray(values)) throw invalid();
    const result = new Map();
    for (const row of values) {
      if (!record(row)) throw invalid();
      const id = keyOf(table, row);
      if (!validId(id) || result.has(id)) throw invalid();
      result.set(id, same(before.get(id), row) ? before.get(id) : clone(row));
    }
    return result;
  }

  function metaValue() {
    return clone({
      version: 4,
      revision: meta.revision,
      lastSyncTime: meta.lastSyncTime,
      account: meta.account,
    });
  }

  async function persistCatalogsAndMeta(nextMeta, nextCatalogs, changedTables = TABLES, expectedEpoch = epoch) {
    const set = [{ key: NATIVE_META_KEY, value: nextMeta }];
    if (changedTables.includes("feeds")) set.push({ key: FEEDS_KEY, value: [...nextCatalogs.feeds.values()] });
    if (changedTables.includes("categories")) set.push({ key: CATEGORIES_KEY, value: [...nextCatalogs.categories.values()] });
    if (changedTables.includes("feedIcons")) set.push({ key: ICONS_KEY, value: [...nextCatalogs.feedIcons.values()] });
    await storage.apply({ set });
    checkEpoch(expectedEpoch);
    meta = nextMeta;
    catalogs = nextCatalogs;
  }

  async function putRecordsChunked(collection, items, expectedEpoch = epoch, chunkSize = WRITE_BATCH) {
    for (let offset = 0; offset < items.length; offset += chunkSize) {
      checkEpoch(expectedEpoch);
      await records.put({ collection, items: items.slice(offset, offset + chunkSize) });
      checkEpoch(expectedEpoch);
    }
  }

  async function getRecordsChunked(collection, ids, expectedEpoch = epoch, chunkSize = READ_BATCH) {
    const result = new Map();
    const unique = [...new Set(ids.map((id) => String(id)))];
    for (let offset = 0; offset < unique.length; offset += chunkSize) {
      checkEpoch(expectedEpoch);
      const batch = await records.get({ collection, ids: unique.slice(offset, offset + chunkSize) });
      checkEpoch(expectedEpoch);
      for (const item of batch || []) {
        if (item && item.value !== undefined) result.set(String(item.id), item.value);
      }
    }
    return result;
  }

  async function deleteIdsChunked(collection, ids, expectedEpoch = epoch, chunkSize = 256) {
    const unique = [...new Set(ids.map((id) => String(id)))];
    for (let offset = 0; offset < unique.length; offset += chunkSize) {
      checkEpoch(expectedEpoch);
      await records.delete({ collection, ids: unique.slice(offset, offset + chunkSize) });
      checkEpoch(expectedEpoch);
    }
  }

  async function cleanupLegacyKvKeys(expectedEpoch, clearFlag = false) {
    try {
      const keys = await storage.keys();
      checkEpoch(expectedEpoch);
      const legacyKeys = keys.filter((key) =>
        key === LEGACY_MANIFEST_KEY || key.startsWith(CACHE_PREFIX) || key.startsWith(LEGACY_PREFIX));
      for (let offset = 0; offset < legacyKeys.length; offset += 256) {
        checkEpoch(expectedEpoch);
        await storage.apply({ remove: legacyKeys.slice(offset, offset + 256) });
      }
      if (clearFlag && meta.legacyCleanupPending) {
        await enqueue(async () => {
          checkEpoch(expectedEpoch);
          if (!meta.legacyCleanupPending) return;
          const { legacyCleanupPending: _done, ...cleanMeta } = meta;
          await storage.apply({ set: [{ key: NATIVE_META_KEY, value: cleanMeta }] });
          checkEpoch(expectedEpoch);
          meta = cleanMeta;
        });
      }
    } catch (_) {
      // Best-effort reclaim of legacy KV chunks; v4 metadata is already durable.
    }
  }

  async function migrateLegacyV3IfNeeded(account, expectedEpoch) {
    const [v3Root, legacyManifest] = await storage.getMany([ROOT_KEY, LEGACY_MANIFEST_KEY]);
    checkEpoch(expectedEpoch);
    if (v3Root === null && legacyManifest === null) return false;
    if (v3Root && account !== undefined && v3Root.account !== null && !same(account, v3Root.account)) {
      throw cancelled();
    }
    const legacy = createArticleCache(storage, { autoGc: false, digest, deriveMetadata });
    const legacyMeta = await legacy.initialize(account);
    checkEpoch(expectedEpoch);
    const [feeds, categories, feedIcons] = await Promise.all([
      legacy.getCatalog("feeds"),
      legacy.getCatalog("categories"),
      legacy.getCatalog("feedIcons"),
    ]);
    const ids = await legacy.selectIds({});
    checkEpoch(expectedEpoch);

    // Clear any partial state from an interrupted prior migration.
    await records.clear();
    checkEpoch(expectedEpoch);

    const articleBatch = [];
    const bodyBatch = [];
    for (let index = 0; index < ids.length; index += 1) {
      const full = await legacy.readArticle(ids[index]);
      checkEpoch(expectedEpoch);
      if (!full) continue;
      const { content = "", enclosures = [], feed: _feed, ...row } = full;
      articleBatch.push(toRecordItem(row));
      bodyBatch.push(toBodyRecordItem(row.id, row.feedId, { content, enclosures }));
      if (articleBatch.length >= 32) {
        await records.put({ collection: ARTICLES_COL, items: articleBatch.splice(0) });
        await records.put({ collection: BODIES_COL, items: bodyBatch.splice(0) });
        await yieldBackground(expectedEpoch);
      }
    }
    if (articleBatch.length) {
      await records.put({ collection: ARTICLES_COL, items: articleBatch });
      await records.put({ collection: BODIES_COL, items: bodyBatch });
    }
    checkEpoch(expectedEpoch);

    const nextCatalogs = {
      feeds: mapRows("feeds", feeds),
      categories: mapRows("categories", categories),
      feedIcons: mapRows("feedIcons", feedIcons),
    };
    const nextMeta = {
      version: 4,
      revision: (legacyMeta.revision || 0) + 1,
      account: legacyMeta.account ?? account ?? null,
      lastSyncTime: legacyMeta.lastSyncTime ?? null,
      legacyCleanupPending: true,
    };
    await persistCatalogsAndMeta(nextMeta, nextCatalogs, TABLES, expectedEpoch);
    // Reclaim bloated legacy KV storage asynchronously after v4 root is durable.
    cleanupLegacyKvKeys(expectedEpoch, true).catch(() => {});
    return true;
  }

  function initialize(account) {
    if (clearing) return clearing.then(() => initialize(account));
    if (clearingFailed) return Promise.reject(cancelled());
    const callerEpoch = epoch;
    if (!loaded) {
      const expectedEpoch = epoch;
      loaded = (async () => {
        const [storedMeta, storedFeeds, storedCategories, storedIcons] = await storage.getMany([
          NATIVE_META_KEY, FEEDS_KEY, CATEGORIES_KEY, ICONS_KEY,
        ]);
        checkEpoch(expectedEpoch);
        if (storedMeta !== null) {
          if (!record(storedMeta) || storedMeta.version !== 4 || !Number.isSafeInteger(storedMeta.revision) ||
              storedMeta.revision < 0 || (storedMeta.lastSyncTime !== null &&
                (typeof storedMeta.lastSyncTime !== "string" || !Number.isFinite(Date.parse(storedMeta.lastSyncTime))))) {
            throw invalid();
          }
          if (account !== undefined && storedMeta.account !== null && !same(account, storedMeta.account)) {
            throw cancelled();
          }
          meta = clone(storedMeta);
          catalogs = {
            feeds: mapRows("feeds", Array.isArray(storedFeeds) ? storedFeeds : []),
            categories: mapRows("categories", Array.isArray(storedCategories) ? storedCategories : []),
            feedIcons: mapRows("feedIcons", Array.isArray(storedIcons) ? storedIcons : []),
          };
          // Discard any leftover staging bodies from an interrupted sync.
          await records.clear(BODIES_STAGE_COL).catch(() => {});
          if (meta.legacyCleanupPending) {
            cleanupLegacyKvKeys(expectedEpoch, true).catch(() => {});
          }
        } else {
          const migrated = await migrateLegacyV3IfNeeded(account, expectedEpoch);
          if (!migrated) {
            meta = emptyMeta(account ?? null, 0);
            catalogs = emptyCatalogs();
          }
        }
        checkEpoch(expectedEpoch);
        return metaValue();
      })().catch((error) => { loaded = null; throw error; });
    }
    return loaded.then(async () => {
      checkEpoch(callerEpoch);
      if (account !== undefined && meta.account !== null && !same(account, meta.account)) throw cancelled();
      if (account !== undefined && account !== null && meta.account === null) {
        const countCheck = await records.counts({ collection: ARTICLES_COL });
        checkEpoch(callerEpoch);
        if (countCheck.total > 0 || catalogs.feeds.size > 0) throw cancelled();
        meta = { ...meta, account: clone(account) };
      }
      return metaValue();
    });
  }

  function prepareQuery(query = {}) {
    const wanted = {
      ...query,
      ids: query.ids ? new Set(query.ids) : null,
      feedIds: query.feedIds ? new Set(query.feedIds) : null,
      keyword: query.keyword?.toLowerCase(),
    };
    if (query.catalogScope !== "all" && query.catalogScope !== "visible") return wanted;
    const feeds = query.catalogScope === "all" ? catalogs.feeds : visibleCatalog(catalogs.feeds);
    wanted.feedIds = query.type === "feed" || query.type === "category"
      ? new Set(scopedFeedIds(feeds, query.type, query.sourceId)) : new Set(feeds.keys());
    if (query.type && query.hideDuplicates && query.duplicateFeedIds === undefined) {
      wanted.duplicateFeedIds = Array.from(feeds.keys());
    }
    return wanted;
  }

  function buildNativeQuerySpec(wanted, field = "published_at", direction = "desc", includeDedupe = false) {
    const spec = {
      collection: ARTICLES_COL,
      sortBy: mapSortBy(field),
      descending: direction !== "asc",
    };
    if (wanted.ids) spec.ids = [...wanted.ids].map(String);
    if (wanted.feedIds) spec.groupKeys = [...wanted.feedIds].map(String);
    if (wanted.filter === "unread") {
      spec.tag1 = "unread";
      spec.tag1Not = "removed";
    } else if (wanted.filter === "starred") {
      spec.tag2 = "1";
      spec.tag1Not = "removed";
    } else {
      spec.tag1Not = "removed";
    }
    if (wanted.statusNot !== undefined) {
      if (wanted.statusNot === "removed") spec.tag1Not = "removed";
      else if (!spec.tag1) spec.tag1Not = wanted.statusNot;
    }
    if (wanted.keyword) spec.search = wanted.keyword;
    if (includeDedupe && wanted.hideDuplicates === true) {
      spec.dedupe = mapDedupeMode(true, wanted.duplicateMatch);
      if (Array.isArray(wanted.duplicateFeedIds)) {
        spec.dedupeGroupKeys = wanted.duplicateFeedIds.map(String);
      }
      if (wanted.filter === "starred") spec.dedupeTag2Only = "1";
    }
    return spec;
  }

  async function queryAllIds(spec, expectedEpoch) {
    const all = [];
    let offset = 0;
    while (true) {
      checkEpoch(expectedEpoch);
      const page = await records.query({ ...spec, limit: QUERY_ID_PAGE, offset, idsOnly: true });
      checkEpoch(expectedEpoch);
      const batch = page?.ids || [];
      for (const id of batch) all.push(id);
      if (!page?.hasMore || !batch.length) break;
      offset += batch.length;
    }
    return all;
  }

  async function loadArrivalCandidates(wanted, start, now, expectedEpoch) {
    // Query both sortSecondary (created_at) and sortPrimary (published_at) with a
    // 15h timezone-offset buffer so non-UTC ISO strings are never missed, while
    // keeping only recent candidates crossing the bridge.
    const startIso = new Date(Math.max(0, start - 15 * 60 * 60 * 1000)).toISOString();
    const base = {
      collection: ARTICLES_COL,
      tag1Not: "removed",
      ...(wanted.feedIds ? { groupKeys: [...wanted.feedIds].map(String) } : {}),
      ...(wanted.filter === "starred" ? { tag2: "1" } : {}),
      ...(wanted.keyword ? { search: wanted.keyword } : {}),
      sortMin: startIso,
    };
    const [byCreated, byPublished] = await Promise.all([
      queryAllIds({ ...base, sortBy: "secondary", descending: true }, expectedEpoch),
      queryAllIds({ ...base, sortBy: "primary", descending: true }, expectedEpoch),
    ]);
    checkEpoch(expectedEpoch);
    const candidateIds = [...new Set([...byCreated, ...byPublished])];
    if (!candidateIds.length) return [];
    const byId = await getRecordsChunked(ARTICLES_COL, candidateIds, expectedEpoch);
    return [...byId.values()];
  }

  async function selectArrivalRows(wanted, field, direction, expectedEpoch) {
    const { start, now } = wanted.arrivalRange ?? {};
    if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(now) || now < start) {
      throw fail("今日文章时间范围无效。", "INVALID_REQUEST");
    }
    const scope = wanted.filter === "unread" ? { ...wanted, filter: "all" } : wanted;
    const visible = wanted.catalogScope === "all" ? catalogs.feeds : visibleCatalog(catalogs.feeds);
    const candidates = await loadArrivalCandidates(scope, start, now, expectedEpoch);
    const arrivals = candidates.filter((row) => {
      if (!visible.has(row.feedId) || !matchesRow(row, scope)) return false;
      const at = arrivedAt(row, now);
      return at !== 0 && at >= start;
    });
    const kept = dedupeArticles(sortRows(arrivals, field, direction), {
      enabled: wanted.hideDuplicates === true,
      match: wanted.duplicateMatch,
    });
    return wanted.filter === "unread" ? kept.filter((row) => row.status === "unread") : kept;
  }

  async function ensureArticleMetadataRows(rows, expectedEpoch) {
    const outdated = rows.filter((row) => row && !currentArticleMetadata(row));
    if (!outdated.length) return rows;
    const bodies = await getRecordsChunked(BODIES_COL, outdated.map((row) => row.id), expectedEpoch);
    const upgraded = new Map();
    const patches = [];
    for (const row of outdated) {
      const body = bodies.get(String(row.id));
      if (!record(body) || typeof body.content !== "string" || !Array.isArray(body.enclosures)) continue;
      const next = { ...row, ...deriveMetadata({ ...row, ...body }) };
      upgraded.set(row.id, next);
      patches.push(toRecordItem(next));
    }
    if (patches.length) {
      await putRecordsChunked(ARTICLES_COL, patches, expectedEpoch);
    }
    return rows.map((row) => (row && upgraded.has(row.id) ? upgraded.get(row.id) : row));
  }

  async function computeCounts(feedIds, view, expectedEpoch = epoch) {
    const targetFeedIds = feedIds ? feedIds.map(Number) : [...catalogs.feeds.keys()];
    const unread = Object.fromEntries(targetFeedIds.map((id) => [id, 0]));
    const starred = Object.fromEntries(targetFeedIds.map((id) => [id, 0]));
    if (!targetFeedIds.length) return { unread, starred };

    const groupKeys = targetFeedIds.map(String);
    const dedupe = mapDedupeMode(view?.hideDuplicates === true, view?.match ?? view?.duplicateMatch);
    const sortBy = mapSortBy(view?.field ?? "published_at");
    const descending = (view?.direction ?? "desc") !== "asc";
    const dedupeGroupKeys = Array.isArray(view?.feedIds) ? view.feedIds.map(String) : undefined;

    const [unreadCounts, starredCounts] = await Promise.all([
      records.counts({
        collection: ARTICLES_COL,
        groupKeys,
        tag1: "unread",
        tag1Not: "removed",
        dedupe,
        dedupeGroupKeys,
        sortBy,
        descending,
      }),
      records.counts({
        collection: ARTICLES_COL,
        groupKeys,
        tag1Not: "removed",
        tag2: "1",
        dedupe,
        dedupeGroupKeys,
        sortBy,
        descending,
      }),
    ]);
    checkEpoch(expectedEpoch);
    for (const [key, count] of Object.entries(unreadCounts?.byGroup || {})) {
      const id = Number(key);
      if (id in unread) unread[id] = count;
    }
    for (const [key, count] of Object.entries(starredCounts?.byGroup || {})) {
      const id = Number(key);
      if (id in starred) starred[id] = count;
    }
    return { unread, starred };
  }

  async function patchState(patches, view) {
    return enqueue(async () => {
      const expectedEpoch = epoch;
      await initialize();
      if (!Array.isArray(patches)) throw invalid();
      const validated = [];
      for (const patch of patches) {
        if (!record(patch) || !validId(patch.id) ||
            (patch.status !== undefined && !["read", "unread", "removed"].includes(patch.status)) ||
            (patch.starred !== undefined && patch.starred !== 0 && patch.starred !== 1)) {
          throw invalid();
        }
        validated.push(patch);
      }
      const existing = await getRecordsChunked(ARTICLES_COL, validated.map((item) => item.id), expectedEpoch);
      const changes = new Map();
      const confirmed = new Map();
      for (const patch of validated) {
        const previous = changes.has(patch.id) ? changes.get(patch.id) : existing.get(String(patch.id));
        if (!previous) continue;
        const fields = {
          ...(patch.status === undefined ? {} : { status: patch.status }),
          ...(patch.starred === undefined ? {} : { starred: patch.starred }),
        };
        confirmed.set(patch.id, { ...confirmed.get(patch.id), ...fields });
        const next = { ...previous, ...fields };
        changes.set(patch.id, next.status === "removed" ? null : next);
      }

      const toPatch = [];
      const toDelete = [];
      const updatedArticles = [];
      for (const [id, after] of changes) {
        const before = existing.get(String(id));
        if (after && before.status === after.status && before.starred === after.starred) {
          changes.delete(id);
          continue;
        }
        if (after === null) {
          toDelete.push(String(id));
        } else {
          toPatch.push({
            id: String(id),
            tag1: after.status || "",
            tag2: after.starred === 1 ? "1" : "0",
            value: after,
          });
          updatedArticles.push(clone(after));
        }
      }

      if (toPatch.length) {
        for (let offset = 0; offset < toPatch.length; offset += WRITE_BATCH) {
          await records.patch({ collection: ARTICLES_COL, patches: toPatch.slice(offset, offset + WRITE_BATCH) });
          checkEpoch(expectedEpoch);
        }
      }
      if (toDelete.length) {
        await deleteIdsChunked(ARTICLES_COL, toDelete, expectedEpoch);
        await deleteIdsChunked(BODIES_COL, toDelete, expectedEpoch);
      }
      if (changes.size) {
        const nextMeta = { ...meta, revision: meta.revision + 1 };
        await storage.apply({ set: [{ key: NATIVE_META_KEY, value: nextMeta }] });
        checkEpoch(expectedEpoch);
        meta = nextMeta;
      }
      if (syncStage) {
        for (const [id, fields] of confirmed) {
          syncStage.confirmed.set(id, { ...syncStage.confirmed.get(id), ...fields });
        }
      }
      const counts = await computeCounts(undefined, view, expectedEpoch);
      return { articles: updatedArticles, counts, revision: meta.revision };
    });
  }

  async function updateCatalog(change) {
    return enqueue(async () => {
      const expectedEpoch = epoch;
      await initialize();
      if (syncStage) throw fail("同步正在保存，请稍后重试。", "BUSY");
      const nextCatalogs = { ...catalogs };
      const changedTables = [];
      for (const table of TABLES) {
        if (change[table] !== undefined) {
          nextCatalogs[table] = mapRows(table, change[table], nextCatalogs[table]);
          changedTables.push(table);
        }
      }
      if (change.upsertFeedIcons !== undefined) {
        nextCatalogs.feedIcons = new Map(nextCatalogs.feedIcons);
        for (const [id, icon] of mapRows("feedIcons", change.upsertFeedIcons, nextCatalogs.feedIcons)) {
          nextCatalogs.feedIcons.set(id, icon);
        }
        if (!changedTables.includes("feedIcons")) changedTables.push("feedIcons");
      }
      const removed = new Set(change.removeFeedIds || []);
      if (removed.size) {
        nextCatalogs.feeds = new Map([...nextCatalogs.feeds].filter(([id]) => !removed.has(id)));
        nextCatalogs.feedIcons = new Map([...nextCatalogs.feedIcons].filter(([id]) => !removed.has(id)));
        if (!changedTables.includes("feeds")) changedTables.push("feeds");
        if (!changedTables.includes("feedIcons")) changedTables.push("feedIcons");
        const removedKeys = [...removed].map(String);
        await records.delete({ collection: ARTICLES_COL, groupKeys: removedKeys });
        await records.delete({ collection: BODIES_COL, groupKeys: removedKeys });
        checkEpoch(expectedEpoch);
      }
      if (change.removeIconIds?.length) {
        const ids = new Set(change.removeIconIds);
        nextCatalogs.feedIcons = new Map([...nextCatalogs.feedIcons].filter(([id]) => !ids.has(id)));
        if (!changedTables.includes("feedIcons")) changedTables.push("feedIcons");
      }
      const nextMeta = { ...meta, revision: meta.revision + 1 };
      await persistCatalogsAndMeta(nextMeta, nextCatalogs, changedTables, expectedEpoch);
      return metaValue();
    });
  }

  function newStage(settings = {}) {
    const stage = {
      token: `${tokenPrefix}.${++serial}`,
      epoch,
      changes: new Map(),
      changesAt: new Map(),
      stagedBodyIds: new Set(),
      confirmed: new Map(),
      aborted: false,
      preparing: null,
      prepared: null,
      ...settings,
    };
    stages.add(stage);
    return stage;
  }

  function requireSync(token) {
    if (!syncStage || syncStage.token !== token) throw cancelled();
    checkStage(syncStage);
    return syncStage;
  }

  async function prepareSync(settings = {}) {
    return enqueue(async () => {
      await initialize(settings.account);
      if (syncStage) throw fail("已有同步正在保存。", "BUSY");
      const syncedAt = settings.syncedAt instanceof Date ? settings.syncedAt.toISOString() : settings.syncedAt ?? null;
      if (syncedAt !== null && (typeof syncedAt !== "string" || !Number.isFinite(Date.parse(syncedAt)))) throw invalid();
      await records.clear(BODIES_STAGE_COL);
      syncStage = newStage({ syncedAt, account: settings.account ?? meta.account });
      return syncStage.token;
    });
  }

  async function buildArticleRow(stage, article, previous) {
    if (!record(article) || !validId(article.id)) throw invalid();
    const body = { content: article.content ?? "", enclosures: article.enclosures ?? [] };
    if (typeof body.content !== "string" || !Array.isArray(body.enclosures)) throw invalid();
    const small = !body.enclosures.length && body.content.length <= 256;
    let hash = small ? shortBodyDigests.get(body.content) : undefined;
    if (hash === undefined) {
      hash = await digest(body);
      checkStage(stage);
      if (small) {
        if (shortBodyDigests.size >= 256) shortBodyDigests.delete(shortBodyDigests.keys().next().value);
        shortBodyDigests.set(body.content, hash);
      }
    }
    const bodyChanged = previous?.bodyDigest !== hash;
    const { content, enclosures, feed, originalContent, bodyRef: _ignoredRef, ...metadata } = article;
    const derived = currentArticleMetadata(previous) && !bodyChanged &&
      previous.title === article.title && previous.url === article.url
      ? {
        titleText: previous.titleText,
        previewText: previous.previewText,
        coverUrl: previous.coverUrl,
        coverSources: previous.coverSources,
        metadataVersion: previous.metadataVersion,
      }
      : deriveMetadata(article);
    return {
      row: { ...metadata, ...derived, bodyDigest: hash },
      body: bodyChanged ? body : null,
    };
  }

  async function applySyncBatch(token, rows) {
    const operation = stagingWriter.then(async () => {
      const stage = requireSync(token);
      if (stage.preparing || stage.prepared) throw fail("同步结果已完成暂存。", "BUSY");
      if (!Array.isArray(rows)) throw invalid();

      const idsToLookup = [];
      for (const article of rows) {
        if (!record(article) || !validId(article.id)) throw invalid();
        if (!stage.changes.has(article.id)) idsToLookup.push(article.id);
      }
      const existing = idsToLookup.length
        ? await getRecordsChunked(ARTICLES_COL, idsToLookup, stage.epoch)
        : new Map();
      checkStage(stage);

      const stagedBodies = [];
      for (let index = 0; index < rows.length; index += 1) {
        if (index && index % 32 === 0) await yieldBackground(stage.epoch);
        checkStage(stage);
        const article = rows[index];
        const changedAt = Date.parse(article.changed_at);
        const previousTime = stage.changesAt.get(article.id);
        if (Number.isFinite(changedAt)) {
          if (previousTime !== undefined && changedAt < previousTime) continue;
          stage.changesAt.set(article.id, changedAt);
        }
        if (article.status === "removed") {
          stage.changes.set(article.id, null);
          stage.stagedBodyIds.delete(article.id);
        } else {
          const previous = stage.changes.has(article.id)
            ? stage.changes.get(article.id)
            : existing.get(String(article.id));
          const { row, body } = await buildArticleRow(stage, article, previous);
          stage.changes.set(article.id, sameArticleRow(previous, row) ? previous : row);
          if (body) {
            stagedBodies.push(toBodyRecordItem(article.id, article.feedId, body));
            stage.stagedBodyIds.add(article.id);
            if (stagedBodies.length >= 24) {
              await records.put({ collection: BODIES_STAGE_COL, items: stagedBodies.splice(0) });
              checkStage(stage);
            }
          }
        }
      }
      if (stagedBodies.length) {
        await records.put({ collection: BODIES_STAGE_COL, items: stagedBodies });
        checkStage(stage);
      }
      return { staged: stage.changes.size };
    });
    stagingWriter = operation.catch(() => {});
    return operation;
  }

  async function assertSyncConflicts(stage, nextFeeds, expectedEpoch) {
    if (!stage.confirmed.size) return;
    const missingFromChanges = [];
    for (const id of stage.confirmed.keys()) {
      if (!stage.changes.has(id)) missingFromChanges.push(id);
    }
    const existing = missingFromChanges.length
      ? await getRecordsChunked(ARTICLES_COL, missingFromChanges, expectedEpoch)
      : new Map();
    for (const [id, fields] of stage.confirmed) {
      const incoming = stage.changes.has(id) ? stage.changes.get(id) : existing.get(String(id));
      if (!incoming || fields.status === "removed" || !nextFeeds.has(incoming.feedId)) {
        throw fail("同步期间文章被删除，已保留已确认的操作，请重新同步。", "SYNC_STATE_CONFLICT");
      }
    }
  }

  async function prepareSyncCommit(token, catalog) {
    await stagingWriter;
    const stage = requireSync(token);
    if (stage.prepared) return { token };
    if (stage.preparing) { await stage.preparing; return { token }; }
    const preparation = (async () => {
      const recentIds = catalog.recentEntryIds === undefined ? null : articleIdSet(catalog.recentEntryIds);
      const protectedIds = articleIdSet(catalog.protectedArticleIds ?? []);
      const nextFeeds = mapRows("feeds", catalog.feeds, catalogs.feeds);
      const nextCategories = mapRows("categories", catalog.categories, catalogs.categories);
      await assertSyncConflicts(stage, nextFeeds, stage.epoch);
      stage.prepared = {
        nextFeeds,
        nextCategories,
        recentIds,
        protectedIds,
        oldestServerReadId: catalog.oldestServerReadId,
      };
    })();
    stage.preparing = preparation;
    try { await preparation; return { token }; }
    finally { stage.preparing = null; }
  }

  async function commitSync(token, catalog) {
    await prepareSyncCommit(token, catalog);
    return enqueue(async () => {
      const stage = requireSync(token);
      const expectedEpoch = stage.epoch;
      try {
        const { nextFeeds, nextCategories, recentIds, oldestServerReadId } = stage.prepared;
        const protectedIds = articleIdSet(catalog.protectedArticleIds ?? []);
        await assertSyncConflicts(stage, nextFeeds, expectedEpoch);

        const purgeOldRead = oldestServerReadId === Infinity || validId(oldestServerReadId);
        const removedFeedIds = [...catalogs.feeds.keys()].filter((id) => !nextFeeds.has(id));

        // Build writes & deletes for staged changes.
        const toPutArticles = [];
        const toDeleteIds = new Set();
        const bodyIdsToPromote = [];

        for (const [id, incoming] of stage.changes) {
          let row = incoming && overlayFields(incoming, stage.confirmed.get(id));
          if (row && (!nextFeeds.has(row.feedId) || row.status === "removed")) row = null;
          if (row?.status === "read" && row.starred !== 1 && !stage.confirmed.has(id)) {
            if (purgeOldRead && id < oldestServerReadId) row = null;
            else if (recentIds && !recentIds.has(id) && !protectedIds.has(id)) row = null;
          }
          if (row) {
            toPutArticles.push(toRecordItem(row));
            if (stage.stagedBodyIds.has(id)) bodyIdsToPromote.push(String(id));
          } else {
            toDeleteIds.add(String(id));
          }
        }

        // Apply confirmed interactive overlays on articles that weren't in stage.changes.
        const confirmedOnlyIds = [...stage.confirmed.keys()].filter((id) => !stage.changes.has(id));
        if (confirmedOnlyIds.length) {
          const existingConfirmed = await getRecordsChunked(ARTICLES_COL, confirmedOnlyIds, expectedEpoch);
          for (const id of confirmedOnlyIds) {
            const before = existingConfirmed.get(String(id));
            if (!before) continue;
            const after = overlayFields(before, stage.confirmed.get(id));
            if (after !== before) toPutArticles.push(toRecordItem(after));
          }
        }

        // Compute retention & server-purge deletions over read, unstarred IDs only (never loads payloads!).
        if (purgeOldRead || recentIds) {
          const readUnstarredIds = await queryAllIds({
            collection: ARTICLES_COL,
            tag1: "read",
            tag2: "0",
          }, expectedEpoch);
          for (const idStr of readUnstarredIds) {
            const id = Number(idStr);
            if (stage.changes.has(id) || stage.confirmed.has(id)) continue;
            if ((purgeOldRead && id < oldestServerReadId) ||
                (recentIds && !recentIds.has(id) && !protectedIds.has(id))) {
              toDeleteIds.add(idStr);
            }
          }
        }

        // Promote staged bodies in bounded chunks before committing article rows.
        for (let offset = 0; offset < bodyIdsToPromote.length; offset += 24) {
          checkEpoch(expectedEpoch);
          const batchIds = bodyIdsToPromote.slice(offset, offset + 24);
          const staged = await records.get({ collection: BODIES_STAGE_COL, ids: batchIds });
          checkEpoch(expectedEpoch);
          if (staged?.length) {
            await records.put({
              collection: BODIES_COL,
              items: staged.map((item) => toBodyRecordItem(item.id, item.groupKey, item.value)),
            });
          }
        }

        if (toPutArticles.length) {
          await putRecordsChunked(ARTICLES_COL, toPutArticles, expectedEpoch);
        }
        if (toDeleteIds.size) {
          const ids = [...toDeleteIds];
          await deleteIdsChunked(ARTICLES_COL, ids, expectedEpoch);
          await deleteIdsChunked(BODIES_COL, ids, expectedEpoch);
        }
        if (removedFeedIds.length) {
          const groupKeys = removedFeedIds.map(String);
          await records.delete({ collection: ARTICLES_COL, groupKeys });
          await records.delete({ collection: BODIES_COL, groupKeys });
        }

        await records.clear(BODIES_STAGE_COL).catch(() => {});

        const nextIcons = new Map([...catalogs.feedIcons].filter(([id]) => nextFeeds.has(id)));
        const nextCatalogs = { feeds: nextFeeds, categories: nextCategories, feedIcons: nextIcons };
        const nextMeta = {
          version: 4,
          revision: meta.revision + 1,
          account: stage.account,
          lastSyncTime: stage.syncedAt,
        };
        await persistCatalogsAndMeta(nextMeta, nextCatalogs, TABLES, expectedEpoch);
        return metaValue();
      } finally {
        stages.delete(stage);
        if (syncStage === stage) syncStage = null;
      }
    });
  }

  async function abortSync(token) {
    const abandoned = await enqueue(() => {
      if (!syncStage || syncStage.token !== token) return null;
      const stage = syncStage;
      stage.aborted = true;
      syncStage = null;
      return { stage, pending: [stagingWriter, stage.preparing] };
    });
    if (!abandoned) return;
    await Promise.allSettled(abandoned.pending);
    stages.delete(abandoned.stage);
    await records.clear(BODIES_STAGE_COL).catch(() => {});
  }

  function clear() {
    if (clearing) return clearing;
    clearingFailed = false;
    epoch += 1;
    shortBodyDigests.clear();
    queries.clear();
    const initializing = loaded;
    const operation = enqueue(async () => {
      await initializing?.catch(() => {});
      await stagingWriter.catch(() => {});
      await Promise.allSettled([...stages].map((stage) => stage.preparing));
      stages.clear();
      syncStage = null;
      const expectedEpoch = epoch;
      await records.clear();
      checkEpoch(expectedEpoch);
      const nextMeta = { ...emptyMeta(null, meta.revision + 1), cleared: true };
      await storage.apply({
        set: [{ key: NATIVE_META_KEY, value: nextMeta }],
        remove: [FEEDS_KEY, CATEGORIES_KEY, ICONS_KEY, ROOT_KEY, LEGACY_MANIFEST_KEY],
      });
      checkEpoch(expectedEpoch);
      meta = nextMeta;
      catalogs = emptyCatalogs();
      loaded = Promise.resolve(metaValue());
      await cleanupLegacyKvKeys(expectedEpoch);
    });
    clearing = operation;
    operation.catch(() => { clearingFailed = true; }).finally(() => { if (clearing === operation) clearing = null; }).catch(() => {});
    return operation;
  }

  async function selectIds(query = {}) {
    const expectedEpoch = epoch;
    await initialize();
    checkEpoch(expectedEpoch);
    const wanted = prepareQuery(query);
    if (wanted.ids) {
      const rows = await getRecordsChunked(ARTICLES_COL, [...wanted.ids], expectedEpoch);
      const ids = [];
      for (const id of wanted.ids) {
        const row = rows.get(String(id));
        if (row && matchesRow(row, wanted)) ids.push(row.id);
      }
      return ids;
    }
    if (wanted.boardDay) {
      const candidates = await loadArrivalCandidates(wanted, wanted.boardDay.start, wanted.boardDay.now, expectedEpoch);
      return candidates.filter((row) => matchesRow(row, wanted)).map((row) => row.id);
    }
    const spec = buildNativeQuerySpec(wanted, "published_at", "desc", false);
    if (wanted.createdAfter !== undefined) {
      spec.sortBy = "secondary";
      spec.sortMin = new Date(Math.max(0, wanted.createdAfter - 15 * 60 * 60 * 1000)).toISOString();
      const rawIds = await queryAllIds(spec, expectedEpoch);
      const rows = await getRecordsChunked(ARTICLES_COL, rawIds, expectedEpoch);
      return rawIds.map((id) => rows.get(id)).filter((row) => row && matchesRow(row, wanted)).map((row) => row.id);
    }
    const rawIds = await queryAllIds(spec, expectedEpoch);
    return rawIds.map(Number);
  }

  async function selectMetadata(query = {}) {
    const expectedEpoch = epoch;
    await initialize();
    checkEpoch(expectedEpoch);
    const wanted = prepareQuery(query);
    let rows;
    if (wanted.ids) {
      const byId = await getRecordsChunked(ARTICLES_COL, [...wanted.ids], expectedEpoch);
      rows = [...wanted.ids].map((id) => byId.get(String(id))).filter((row) => row && matchesRow(row, wanted));
    } else if (wanted.boardDay) {
      const candidates = await loadArrivalCandidates(wanted, wanted.boardDay.start, wanted.boardDay.now, expectedEpoch);
      rows = candidates.filter((row) => matchesRow(row, wanted));
    } else {
      const ids = await selectIds(query);
      checkEpoch(expectedEpoch);
      const byId = await getRecordsChunked(ARTICLES_COL, ids, expectedEpoch);
      rows = ids.map((id) => byId.get(String(id))).filter(Boolean);
    }
    rows = await ensureArticleMetadataRows(rows, expectedEpoch);
    checkEpoch(expectedEpoch);
    if (query?.projection === "board") {
      return rows.map((row) => ({
        id: row.id,
        feedId: row.feedId,
        status: row.status,
        titleText: row.titleText || row.title,
        url: row.url,
        published_at: row.published_at,
        created_at: row.created_at,
        previewText: row.previewText,
      }));
    }
    return rows.map((row) => clone(row));
  }

  return {
    initialize,
    async meta() {
      const expectedEpoch = epoch;
      await initialize();
      checkEpoch(expectedEpoch);
      return metaValue();
    },
    async getCatalog(table) {
      if (!TABLES.includes(table)) throw invalid();
      const expectedEpoch = epoch;
      await initialize();
      checkEpoch(expectedEpoch);
      return clone([...catalogs[table].values()]);
    },
    async getCatalogItem(table, id) {
      if (!TABLES.includes(table)) throw invalid();
      const expectedEpoch = epoch;
      await initialize();
      checkEpoch(expectedEpoch);
      return clone(catalogs[table].get(Number(id)) ?? null);
    },
    updateCatalog,
    async readMetadata(id) {
      const expectedEpoch = epoch;
      await initialize();
      checkEpoch(expectedEpoch);
      const [found] = await records.get({ collection: ARTICLES_COL, ids: [String(Number(id))] });
      checkEpoch(expectedEpoch);
      if (!found?.value) return null;
      const [upgraded] = await ensureArticleMetadataRows([found.value], expectedEpoch);
      return clone(upgraded);
    },
    selectIds,
    selectMetadata,
    async counts(feedIds, view) {
      const expectedEpoch = epoch;
      await initialize();
      checkEpoch(expectedEpoch);
      return computeCounts(feedIds, view, expectedEpoch);
    },
    async readArticle(id) {
      const expectedEpoch = epoch;
      await initialize();
      checkEpoch(expectedEpoch);
      const idStr = String(Number(id));
      const [[metaRec], [bodyRec]] = await Promise.all([
        records.get({ collection: ARTICLES_COL, ids: [idStr] }),
        records.get({ collection: BODIES_COL, ids: [idStr] }),
      ]);
      checkEpoch(expectedEpoch);
      if (!metaRec?.value) return null;
      const body = bodyRec?.value;
      if (!record(body) || typeof body.content !== "string" || !Array.isArray(body.enclosures)) throw invalid();
      const [row] = await ensureArticleMetadataRows([metaRec.value], expectedEpoch);
      checkEpoch(expectedEpoch);
      return { ...clone(row), ...clone(body), feed: clone(catalogs.feeds.get(row.feedId)) };
    },
    async openQuery(query = {}) {
      const expectedEpoch = epoch;
      await initialize();
      checkEpoch(expectedEpoch);
      const field = query.field ?? "published_at";
      if (!["published_at", "created_at"].includes(field)) throw fail("文章排序字段无效。", "INVALID_REQUEST");
      const direction = query.direction ?? "desc";
      const pageSize = query.pageSize ?? 30;
      if (!Number.isSafeInteger(pageSize) || pageSize < 1) throw invalid();
      if (query.backlog === "scope" || query.backlog === "work") {
        if (!Array.isArray(query.ids) || !["all", "visible"].includes(query.catalogScope) ||
            query.filter !== (query.backlog === "scope" ? "unread" : "all")) throw invalid();
      }
      const wanted = prepareQuery(query);
      let ids;
      if (query.arrivalRange !== undefined) {
        const rows = await selectArrivalRows(wanted, field, direction, expectedEpoch);
        ids = rows.map((row) => row.id);
      } else {
        const spec = buildNativeQuerySpec(wanted, field, direction, true);
        if (wanted.createdAfter !== undefined) {
          const rawIds = await queryAllIds(spec, expectedEpoch);
          const rows = await getRecordsChunked(ARTICLES_COL, rawIds, expectedEpoch);
          ids = rawIds.filter((idStr) => {
            const row = rows.get(idStr);
            return row && Date.parse(row.created_at || "") > wanted.createdAfter;
          }).map(Number);
        } else {
          const rawIds = await queryAllIds(spec, expectedEpoch);
          ids = rawIds.map(Number);
        }
      }
      const queryId = `${epoch}.${++serial}`;
      const revision = meta.revision;
      queries.set(queryId, {
        revision,
        ids,
        pageSize,
        epoch,
        backlog: query.backlog,
        catalogScope: query.catalogScope,
      });
      return { queryId, revision, total: ids.length };
    },
    async readQueryPage(queryId, page = 1, pages = 1) {
      const query = queries.get(queryId);
      if (!query || query.epoch !== epoch) throw cancelled();
      if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(pages) || pages < 1) throw invalid();
      const offset = (page - 1) * query.pageSize;
      const ids = query.ids.slice(offset, offset + pages * query.pageSize);
      const pageInfo = { total: query.ids.length, hasMore: offset + ids.length < query.ids.length };
      if (query.backlog === "scope") return { ...pageInfo, items: ids, revision: query.revision };
      const byId = await getRecordsChunked(ARTICLES_COL, ids, query.epoch);
      checkEpoch(query.epoch);
      const rawRows = ids.map((id) => byId.get(String(id))).filter(Boolean);
      const upgradedRows = await ensureArticleMetadataRows(rawRows, query.epoch);
      checkEpoch(query.epoch);
      const upgradedById = new Map(upgradedRows.map((row) => [row.id, row]));
      const workFeeds = query.backlog === "work" &&
        (query.catalogScope === "all" ? catalogs.feeds : visibleCatalog(catalogs.feeds));
      const project = (row) => {
        if (!query.backlog) return clone(row);
        if (workFeeds) {
          if (!row || !workFeeds.has(row.feedId) || (row.status !== "unread" && row.status !== "read")) return null;
          const { id, feedId, titleText, title, bodyDigest: digestVal, previewText, status } = row;
          return { id, feedId, titleText: titleText || title, bodyDigest: digestVal, previewText, status };
        }
        if (row?.status !== "unread") return null;
        if (query.backlog === "stamps") return { id: row.id, stamp: fingerprint(row) };
        const { id, feedId, titleText, title, bodyDigest: digestVal, previewText, url, published_at, status } = row;
        return { id, feedId, titleText: titleText || title, bodyDigest: digestVal, previewText, url, published_at, status };
      };
      return {
        ...pageInfo,
        items: ids.map((id) => project(upgradedById.get(id))).filter(Boolean),
        revision: query.revision,
      };
    },
    async closeQuery(queryId) { queries.delete(queryId); },
    patchState,
    prepareSync,
    applySyncBatch,
    prepareSyncCommit,
    commitSync,
    abortSync,
    clear,
    dispose() { queries.clear(); },
  };
}
