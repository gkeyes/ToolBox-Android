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
  denySecure = false, failAuthRead = false, url = PRODUCTION_URL, simulateBackground = false,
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
  await page.addInitScript(({ denySecure, failAuthRead, storedSettings, storedTheme, storedCategoryExpanded, aiSecret, speechSecret, auth, cacheRoot, cacheEntries, persistStorage, simulateBackground }) => {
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
          window.__startupNative.setRuntime = (foreground, closing = false) => callback({ generation: 1, revision: ++revision, foreground, closing });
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
    denySecure, failAuthRead, storedSettings: settings, simulateBackground,
    storedTheme: STORED_THEME, storedCategoryExpanded: STORED_CATEGORY_EXPANDED,
    aiSecret: AI_SECRET, speechSecret: SPEECH_SECRET, auth, cacheRoot, cacheEntries, persistStorage,
  });
}
