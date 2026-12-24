import { createWorkerArticleCache } from "../toolbox/cache-client.js";
import { createNativeArticleCache } from "../toolbox/native-cache.js";

let cache;
let lastSyncTime = null;
let readEpoch = 0;

function getCache() {
  if (!cache) {
    const storage = globalThis.ToolBox?.storage ?? globalThis.window?.ToolBox?.storage;
    if (!storage) throw new Error("请在 ToolBox 中打开 NextFlux。");
    cache = typeof storage.records?.query === "function"
      ? createNativeArticleCache(storage)
      : createWorkerArticleCache(storage);
  }
  return cache;
}

function accountChanged() {
  const error = new Error("登录状态已改变，此次操作已停止。");
  error.code = "ACCOUNT_CHANGED";
  return error;
}

// Logout invalidates even responses already in transit from the worker.
export function invalidateArticleReads() { readEpoch += 1; }
const read = async (operation) => {
  const epoch = readEpoch;
  const result = await operation(getCache());
  if (epoch !== readEpoch) throw accountChanged();
  return result;
};

async function refreshMeta() {
  const meta = await getCache().meta();
  lastSyncTime = meta.lastSyncTime ?? null;
  return meta;
}

export async function initializeArticleCache(account, options) {
  const meta = await read((client) => client.initialize(account, options));
  lastSyncTime = meta.lastSyncTime ?? null;
  return meta;
}

export async function clearArticleCache() {
  invalidateArticleReads();
  lastSyncTime = null;
  await getCache().clear();
}

export const getLastSyncTime = () => lastSyncTime ? new Date(lastSyncTime) : null;
export const getArticleById = (id) => read((client) => client.readArticle(Number(id)));
export const getArticleMetadata = (id) => read((client) => client.readMetadata(Number(id)));
export const getCachedArticleMetadata = (criteria = {}) => read((client) => client.selectMetadata(criteria));
export const getArticleIds = (criteria = {}) => read((client) => client.selectIds(criteria));
// `view` ({ hideDuplicates, field, direction, feedIds }) counts unread the
// way the lists show it, without hidden duplicate copies.
export const getArticleCounts = (feedIds, view) => read((client) => client.counts(feedIds, view));
export const patchArticleState = (patches, view) => getCache().patchState(patches, view);

export const openArticleQuery = (options) => read((client) => client.openQuery(options));
export const readArticleQueryPage = (queryId, page = 1, pages = 1) => read((client) => client.readQueryPage(queryId, page, pages));
export const closeArticleQuery = (queryId) => getCache().closeQuery(queryId);

export const prepareArticleSync = (options) => getCache().prepareSync(options);
export const stageArticleSync = (token, articles) => getCache().applySyncBatch(token, articles);
export const prepareArticleSyncCommit = (token, catalogs) => getCache().prepareSyncCommit(token, catalogs);
export const abortArticleSync = (token) => getCache().abortSync(token);
export async function commitArticleSync(token, catalogs) {
  const result = await getCache().commitSync(token, catalogs);
  await refreshMeta();
  return result;
}

export const getFeeds = () => read((client) => client.getCatalog("feeds"));
export const getCategories = () => read((client) => client.getCatalog("categories"));
export const getFeedIcon = (id) => read((client) => client.getCatalogItem("feedIcons", Number(id)));

const upsert = (rows, values, key = "id") => {
  const byId = new Map(rows.map((row) => [row[key], row]));
  for (const value of values) byId.set(value[key], value);
  return [...byId.values()];
};

export const addFeeds = async (feeds) => getCache().updateCatalog({ feeds: upsert(await getFeeds(), feeds) });
export const deleteFeed = async (id) => getCache().updateCatalog({ feeds: (await getFeeds()).filter((feed) => feed.id !== Number(id)) });
export const deleteFeedWithArticles = (id) => getCache().updateCatalog({ removeFeedIds: [Number(id)] });
export const addCategory = async (category) => getCache().updateCatalog({ categories: upsert(await getCategories(), [category]) });
export const deleteCategory = async (id) => getCache().updateCatalog({ categories: (await getCategories()).filter((category) => category.id !== Number(id)) });
export const updateCategory = async (id, title) => getCache().updateCatalog({
  categories: (await getCategories()).map((category) => category.id === Number(id) ? { ...category, title } : category),
});
export const setFeedIcon = async (icon) => getCache().updateCatalog({
  upsertFeedIcons: [{ ...icon, updated_at: new Date().toISOString() }],
});

// Full records are accepted for import/fixture seeding. Reading and marking
// articles use metadata/patch APIs and never reconstruct the archive.
export async function addArticles(articles) {
  const token = await prepareArticleSync({ full: false, syncedAt: getLastSyncTime()?.toISOString() ?? null });
  try {
    await stageArticleSync(token, articles);
    await commitArticleSync(token, { feeds: await getFeeds(), categories: await getCategories() });
  } catch (error) {
    await abortArticleSync(token).catch(() => {});
    throw error;
  }
}

export async function* searchArticlePages(keyword, showHiddenFeeds, field, signal) {
  if (signal.aborted) return;
  const query = await openArticleQuery({
    catalogScope: showHiddenFeeds ? "all" : "visible", keyword, filter: "all", field, direction: "desc", pageSize: 40,
  });
  try {
    for (let page = 1; !signal.aborted; page++) {
      const result = await readArticleQueryPage(query.queryId, page);
      if (signal.aborted) return;
      yield result;
      if (!result.hasMore) return;
    }
  } finally { await closeArticleQuery(query.queryId); }
}
