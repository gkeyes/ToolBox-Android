export const PRODUCTION_URL = "http://127.0.0.1:4176/";
export const STORED_SETTINGS = {
  lineHeight: 1.8,
  fontSize: 20,
  maxWidth: 65,
  alignJustify: false,
  fontFamily: "system-ui",
  titleFontSize: 1.6,
  titleAlignType: "left",
  articleTitleLines: 5,
  feedIconShape: "square",
  useGrayIcon: false,
  sortDirection: "desc",
  sortField: "published_at",
  showHiddenFeeds: false,
  hideDuplicateArticles: true,
  duplicateMatch: "either",
  markAsReadOnScroll: false,
  cardImageSize: "large",
  articleListStyle: "lines",
  showFavicon: true,
  titleLines: 2,
  textPreviewLines: 2,
  listFontScale: 1,
  feedFontScale: 1,
  showReadingTime: true,
  autoHideToolbar: false,
  syncInterval: "30",
  recentCacheLimit: "200",
  showLineNumbers: false,
  forceDarkCodeTheme: false,
  defaultExpandCategory: false,
  showUnreadByDefault: false,
  reduceMotion: false,
  borderRadius: 0.4,
  interfaceFontSize: "16",
  showIndicator: true,
  floatingSidebar: false,
  sidebarIconStyle: "a",
  aiBaseUrl: "https://api.openai.com/v1",
  aiModel: "startup-regression-model",
  autoBoardEnabled: true,
  speechRegion: "global",
  speechModel: "speech-2.8-turbo",
  speechVoiceId: "startup-regression-voice",
  speechPlaybackRate: 1,
  speechReadTitle: true,
  speechPrefetch: true,
  aiPrompt: "You are a helpful assistant that summarizes articles concisely. Provide a clear, structured summary in the same language as the article. Format: just plain text, no markdown.",
};
export const STORED_THEME = { themeMode: "system", lightTheme: "light", darkTheme: "dark" };
export const STORED_CATEGORY_EXPANDED = { 7: true };
export const AI_SECRET = "startup-regression-ai-secret";
export const UPDATED_AI_SECRET = "startup-regression-updated-ai-secret";
export const SPEECH_SECRET = "startup-regression-speech-secret";

export async function installNativeBoundary(page, {
  denySecure = false, failAuthRead = false, url = PRODUCTION_URL, simulateBackground = false, enableRecords = false,
  auth = null, cacheRoot = null, cacheEntries = [], settings = STORED_SETTINGS, persistStorage = false,
} = {}) {
  const allowedOrigin = new URL(url).origin;
  await page.route("**/*", async (route) => {
    if (new URL(route.request().url()).origin === allowedOrigin) {
      await route.continue();
    } else {
      await route.abort("blockedbyclient");
    }
  });
  await page.addInitScript(({ denySecure, failAuthRead, storedSettings, storedTheme, storedCategoryExpanded, aiSecret, speechSecret, auth, cacheRoot, cacheEntries, persistStorage, simulateBackground, enableRecords }) => {
    const preferences = {
      settings: JSON.stringify(storedSettings),
      theme: JSON.stringify(storedTheme),
      categoryExpanded: JSON.stringify(storedCategoryExpanded),
      language: "zh-CN",
    };
    const plain = new Map([...cacheEntries, ["nextflux.preferences.v1", preferences]]);
    if (cacheRoot) plain.set("nextflux.cache.v3.root", cacheRoot);
    // Optional native persistence across a reload in the same test. Ordinary
    // startup cases still begin with exactly the supplied storage snapshot.
    const durableKey = "nextflux-test-native-storage";
    if (persistStorage && sessionStorage.getItem(durableKey)) {
      plain.clear();
      for (const [key, value] of JSON.parse(sessionStorage.getItem(durableKey))) plain.set(key, value);
    }
    const persist = () => { if (persistStorage) sessionStorage.setItem(durableKey, JSON.stringify([...plain])); };
    const secure = new Map([
      ["nextflux.ai-key.v1", aiSecret],
      ["nextflux.speech-key.v1", speechSecret],
      ["nextflux.auth", auth],
    ]);
    const secureDurableKey = "nextflux-test-native-secure-storage";
    if (persistStorage && sessionStorage.getItem(secureDurableKey)) {
      secure.clear();
      for (const [key, value] of JSON.parse(sessionStorage.getItem(secureDurableKey))) secure.set(key, value);
    }
    const persistSecure = () => { if (persistStorage) sessionStorage.setItem(secureDurableKey, JSON.stringify([...secure])); };
    const reads = [];
    const writes = [];
    const network = [];
    let flushHandler;
    const delayed = (value) => new Promise((resolve) => setTimeout(() => resolve(value), 20));
    const copy = (value) => value === undefined ? undefined : structuredClone(value);
    const recordWrite = (operation, key, value) => {
      const prior = plain.get(key);
      const changedPreferenceKeys = key === "nextflux.preferences.v1"
        ? Object.keys({ ...prior, ...value }).filter((name) => prior?.[name] !== value?.[name])
        : [];
      const priorSettings = typeof prior?.settings === "string" ? JSON.parse(prior.settings) : {};
      const nextSettings = typeof value?.settings === "string" ? JSON.parse(value.settings) : {};
      const changedSettingsFields = changedPreferenceKeys.includes("settings")
        ? Object.keys({ ...priorSettings, ...nextSettings }).filter((name) =>
          JSON.stringify(priorSettings[name]) !== JSON.stringify(nextSettings[name]))
        : [];
      const encoded = JSON.stringify(value);
      writes.push({
        operation, key, changedPreferenceKeys, changedSettingsFields,
        plainSecretLeak: encoded?.includes(aiSecret) || encoded?.includes(speechSecret) || false,
      });
    };
    window.__startupNative = {
      reads,
      writes,
      network,
      flush: () => flushHandler?.(),
      persistedPreferences: () => plain.get("nextflux.preferences.v1"),
      cacheEntries: () => [...plain].filter(([key]) => key.startsWith("nextflux.cache.")),
    };
    window.ToolBox = {
      ready: async () => {},
      runtime: {
        onStateChanged(callback) {
          let revision = 1;
          window.__startupNative.setRuntime = (foreground, closing = false, extra = {}) =>
            callback({ generation: 1, revision: ++revision, foreground, closing, ...extra });
          callback({ generation: 1, revision: 1, foreground: true, closing: false });
          return () => {};
        },
        registerFlushHandler(callback) {
          flushHandler = callback;
          return () => { flushHandler = undefined; };
        },
      },
      storage: {
        async get(key) {
          reads.push(`storage.get:${key}`);
          return delayed(copy(plain.get(key) ?? null));
        },
        async getMany(keys) {
          reads.push(`storage.getMany:${keys.join(",")}`);
          return delayed(keys.map((key) => copy(plain.get(key) ?? null)));
        },
        async set(key, value) {
          recordWrite("storage.set", key, value);
          plain.set(key, copy(value));
          persist();
        },
        async remove(key) {
          recordWrite("storage.remove", key);
          plain.delete(key);
          persist();
        },
        async apply(change = {}) {
          const updates = change.set || [];
          const removals = change.remove || [];
          const changedKeys = [...updates.map((item) => item.key), ...removals];
          if (new Set(changedKeys).size !== changedKeys.length) {
            throw Object.assign(new Error("Duplicate storage mutation key"), { code: "INVALID_REQUEST" });
          }
          const next = new Map(plain);
          for (const { key, value } of updates) next.set(key, copy(value));
          for (const key of removals) next.delete(key);
          for (const { key, value } of updates) recordWrite("storage.apply.set", key, value);
          for (const key of removals) recordWrite("storage.apply.remove", key);
          plain.clear();
          for (const [key, value] of next) plain.set(key, value);
          persist();
        },
        async keys() {
          reads.push("storage.keys");
          return [...plain.keys()];
        },
        secure: {
          async get(key) {
            reads.push(`secure.get:${key}`);
            await delayed(null);
            if (denySecure) {
              throw Object.assign(new Error("NATIVE_INTERNAL_DETAILS"), { code: "PERMISSION_DENIED" });
            }
            if (failAuthRead && key === "nextflux.auth") {
              throw Object.assign(new Error("NATIVE_INTERNAL_DETAILS"), { code: "INTERNAL_ERROR" });
            }
            return copy(secure.get(key) ?? null);
          },
          async set(key, value) {
            writes.push({ operation: "secure.set", key });
            secure.set(key, value);
            persistSecure();
          },
          async remove(key) {
            writes.push({ operation: "secure.remove", key });
            secure.delete(key);
            persistSecure();
          },
        },
      },
      network: {
        async request(payload) {
          network.push(payload.url);
          throw Object.assign(new Error("Synthetic native network failure"), { code: "NETWORK_UNAVAILABLE" });
        },
      },
    };
    if (enableRecords) {
      const recordsDurableKey = "nextflux-test-native-records";
      const cols = new Map();
      const colMap = (name) => {
        if (!cols.has(name)) cols.set(name, new Map());
        return cols.get(name);
      };
      if (persistStorage && sessionStorage.getItem(recordsDurableKey)) {
        for (const [colName, entries] of JSON.parse(sessionStorage.getItem(recordsDurableKey))) {
          cols.set(colName, new Map(entries));
        }
      }
      const persistRecords = () => {
        if (persistStorage) {
          sessionStorage.setItem(recordsDurableKey, JSON.stringify([...cols.entries()].map(([k, m]) => [k, [...m.entries()]])));
        }
      };
      const compareRows = (a, b, sortBy, descending) => {
        const field = sortBy === "secondary" ? "sortSecondary" : "sortPrimary";
        const left = a[field] ?? "";
        const right = b[field] ?? "";
        let cmp = left < right ? -1 : left > right ? 1 : 0;
        if (cmp === 0) {
          const numA = Number.parseInt(a.id, 10);
          const numB = Number.parseInt(b.id, 10);
          cmp = (Number.isFinite(numA) ? numA : 0) - (Number.isFinite(numB) ? numB : 0);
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
          if ((k1 && seen1.has(k1)) || (k2 && seen2.has(k2))) hidden.add(row.id);
          else {
            if (k1) seen1.add(k1);
            if (k2) seen2.add(k2);
          }
        }
        return hidden;
      };
      const toWire = (row) => ({
        id: row.id, groupKey: row.groupKey, tag1: row.tag1, tag2: row.tag2,
        sortPrimary: row.sortPrimary, sortSecondary: row.sortSecondary,
        value: copy(row.value), updatedAt: row.updatedAt,
      });
      window.__startupNative.recordsSnapshot = () =>
        Object.fromEntries([...cols.entries()].map(([k, m]) => [k, m.size]));
      window.ToolBox.storage.records = {
        async get({ collection, ids }) {
          reads.push(`records.get:${collection}:${ids.length}`);
          const map = colMap(collection);
          return ids.map((id) => map.get(String(id))).filter(Boolean).map(toWire);
        },
        async put({ collection, items }) {
          writes.push({ operation: "records.put", key: `${collection}:${items.length}` });
          const map = colMap(collection);
          const now = Date.now();
          for (const item of items) {
            map.set(String(item.id), {
              id: String(item.id), groupKey: item.groupKey ?? "",
              tag1: item.tag1 ?? "", tag2: item.tag2 ?? "",
              sortPrimary: item.sortPrimary ?? "", sortSecondary: item.sortSecondary ?? "",
              searchText: item.searchText ?? "", dedupeKey1: item.dedupeKey1 ?? "",
              dedupeKey2: item.dedupeKey2 ?? "", value: copy(item.value), updatedAt: now,
            });
          }
          persistRecords();
        },
        async patch({ collection, patches }) {
          writes.push({ operation: "records.patch", key: `${collection}:${patches.length}` });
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
              ...(patch.value !== undefined ? { value: copy(patch.value) } : {}),
              updatedAt: now,
            };
            map.set(next.id, next);
            updated.push(toWire(next));
          }
          persistRecords();
          return updated;
        },
        async delete({ collection, ids, groupKeys, tag1, tag2, all }) {
          writes.push({ operation: "records.delete", key: collection });
          const map = colMap(collection);
          let deleted = 0;
          if (all) { deleted = map.size; map.clear(); persistRecords(); return { deleted }; }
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
          persistRecords();
          return { deleted };
        },
        async query(req) {
          reads.push(`records.query:${req.collection}`);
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
          reads.push(`records.counts:${req.collection}`);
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
          writes.push({ operation: "records.clear", key: collection ?? "*" });
          if (collection) cols.delete(collection);
          else cols.clear();
          persistRecords();
        },
      };
    }
    if (simulateBackground) {
      const events = window.__startupNative.events = [];
      let session;
      window.ToolBox.background = {
        onTimer() {}, onRestore() {}, listSessions: async () => session ? [session] : [],
        start: async flags => { events.push(["start", flags]); return session = { ...flags, sessionId: "mock" }; },
        updateActivity: async value => { events.push(["status", value]); },
        status: async () => session,
        stop: async () => { events.push(["stop"]); session = null; },
      };
      window.ToolBox.notifications = { post: async (...args) => { events.push(["notice", ...args]); } };
    }
  }, {
    denySecure, failAuthRead, storedSettings: settings, simulateBackground, enableRecords,
    storedTheme: STORED_THEME, storedCategoryExpanded: STORED_CATEGORY_EXPANDED,
    aiSecret: AI_SECRET, speechSecret: SPEECH_SECRET, auth, cacheRoot, cacheEntries, persistStorage,
  });
}
