import { persistentAtom } from "@nanostores/persistent";
import { atom, computed } from "nanostores";
import { deferPreferenceWrites, flushPreferences, persistAiProfiles, TODAY_MERGE_CHARS } from "../toolbox/preferences.js";
import { batteryPerformanceTier, hostPerformanceMode, hostPerformanceTier } from "../toolbox/foreground.js";
import { DEFAULT_RECENT_CACHE_LIMIT, normalizeRecentCacheLimit } from "../toolbox/recent-cache.mjs";
import { normalizeAiApiProtocol } from "../toolbox/ai-protocol.mjs";
import { normalizeAiLimits, normalizeAiReasoningEffort } from "../toolbox/ai-context.mjs";
import { projectAiProfiles, profilesFromSettings } from "../toolbox/ai-profiles.mjs";
import { DEFAULT_SUMMARY_PROMPT } from "../toolbox/summary-prompt.mjs";
import {
  GESTURE_DEFAULTS,
  normalizeGestureAdaptive,
  normalizeGestureEdgeZone,
  normalizeGestureSensitivity,
} from "../toolbox/gesture-tuning.mjs";
import { normalizeGestureStats } from "../toolbox/gesture-adaptive.mjs";

export const SIDEBAR_WIDTH_MIN = 12;
export const SIDEBAR_WIDTH_MAX = 24;
export const RESOLVED_PERFORMANCE_TIERS = ["full", "frosted", "light", "extreme"];
export const PERFORMANCE_TIERS = ["follow", ...RESOLVED_PERFORMANCE_TIERS];

export function normalizePerformanceTier(value, legacyPerformanceMode = false) {
  if (PERFORMANCE_TIERS.includes(value)) return value;
  return legacyPerformanceMode === true ? "light" : "follow";
}

const defaultValue = {
  lineHeight: 1.8,
  fontSize: 16,
  maxWidth: 65, // 单位为ch
  alignJustify: false,
  cjkSpacing: true, // 中英文与数字混排微距（text-autospace + text-spacing-trim）
  paragraphIndent: false, // 可选段首缩进 2em（仅作用于普通叙述段）
  dimImagesInDark: false, // 深色模式轻度柔和正文图片亮度与饱和度
  rememberReading: true,
  fontFamily: "system-ui",
  titleFontSize: 1.6, // 标题相对于正文大小的倍数
  titleAlignType: "left",
  articleTitleLines: 5, // 正文已含完整标题时，页首标题最多显示的行数（1–5）
  feedIconShape: "square", // circle, square
  useGrayIcon: false,
  sortDirection: "desc", // asc, desc
  sortField: "published_at", // published_at, created_at
  showHiddenFeeds: false,
  feedAutoFullText: {}, // per-feed 进入自动全文开关: { [feedId]: true }
  gestureSensitivity: GESTURE_DEFAULTS.gestureSensitivity,
  gestureEdgeZone: GESTURE_DEFAULTS.gestureEdgeZone,
  gestureAdaptive: GESTURE_DEFAULTS.gestureAdaptive,
  gestureStats: {}, // 本地学习样本: { [surface]: [{ ratio, velocity }] }
  hideDuplicateArticles: true, // 标题完全相同或原文链接相同的文章只显示第一条
  duplicateMatch: "either", // 查重方式：either 标题或链接任一相同，title 只看标题，url 只看原文链接
  markAsReadOnScroll: false,
  cardImageSize: "large", // none, small, large
  articleListStyle: "auto", // auto (compact: cards; medium/expanded: lines), lines (style 1: hairlines + day headers), cards (style 2: paper cards; compact only)
  showFavicon: true,
  titleLines: 2,
  textPreviewLines: 2,
  summaryFontSize: 15,
  listWidthScale: 1,
  listFontScale: 1, // 文章列表字号倍数（0.85–1.3）
  feedFontScale: 1, // 订阅源列表（侧边栏）字号倍数（0.5–1.5）
  showReadingTime: true,
  autoHideToolbar: false,
  syncInterval: "15", // 添加同步间隔设置，默认15分钟
  recentCacheLimit: String(DEFAULT_RECENT_CACHE_LIMIT),
  showLineNumbers: false,
  forceDarkCodeTheme: false,
  defaultExpandCategory: false, // 默认展开分类
  showUnreadByDefault: false,
  reduceMotion: false,
  performanceMode: false,
  performanceTier: "follow", // follow, full, frosted, light, extreme
  borderRadius: 0.4, // 0-0.5rem
  interfaceFontSize: "16",
  showIndicator: true,
  floatingSidebar: false,
  sidebarWidth: 16, // rem, pinned feeds only
  sidebarIconStyle: "a", // classic, a (日出), b (晨报), c (液态玻璃)
  aiProfileRecord: null,
  aiProfileUnavailable: false,
  aiApiKey: "",
  aiBaseUrl: "https://api.openai.com/v1",
  aiModel: "gpt-4o-mini",
  aiApiProtocol: "chat-completions",
  aiReasoningEffort: "auto",
  ...normalizeAiLimits(),
  autoBoardEnabled: true,
  aiBackground: false,
  aiCompletionAlerts: false,
  autoTodayMerge: false,
  speechApiKey: "",
  speechRegion: "global",
  speechModel: "speech-2.8-turbo",
  speechVoiceId: "presenter_male",
  speechPlaybackRate: 1,
  speechReadTitle: true,
  speechPrefetch: true,
  aiPrompt: DEFAULT_SUMMARY_PROMPT,
};

// Settings › Appearance › Sidebar icons: classic, or one of the three sets from
// the round-1 draft (A 日出, B 晨报, C 液态玻璃). Unknown values read as A.
export const SIDEBAR_ICON_STYLES = ["classic", "a", "b", "c"];
export function sidebarIconStyle(value) {
  return SIDEBAR_ICON_STYLES.includes(value) ? value : "a";
}

export function sidebarWidthRem(value) {
  if (!Number.isFinite(value)) return defaultValue.sidebarWidth;
  return Math.min(SIDEBAR_WIDTH_MAX, Math.max(SIDEBAR_WIDTH_MIN, value));
}

// Only explicit `true` entries survive; anything else (damaged storage, a
// feed the user switched off, foreign shapes) reads as off.
export function normalizeFeedAutoFullText(value) {
  const map = {};
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [key, enabled] of Object.entries(value)) {
      if (key && enabled === true) map[key] = true;
    }
  }
  return map;
}

export function feedAutoFullTextEnabled(settings, feedId) {
  if (feedId == null) return false;
  return normalizeFeedAutoFullText(settings?.feedAutoFullText)[String(feedId)] === true;
}

// A damaged stored value must not stop the app from starting: fall back to the
// defaults for anything that is not a plain JSON object.
export function decodeSettings(str) {
  let storedValue;
  try { storedValue = JSON.parse(str); } catch { return { ...defaultValue }; }
  if (!storedValue || typeof storedValue !== "object" || Array.isArray(storedValue)) return { ...defaultValue };
  const { autoTodayMergeChars, ...values } = storedValue;
  return {
    ...defaultValue, ...values,
    sidebarWidth: sidebarWidthRem(storedValue.sidebarWidth),
    listWidthScale: Number.isFinite(storedValue.listWidthScale) && storedValue.listWidthScale >= 0.8 && storedValue.listWidthScale <= 1.4
      ? storedValue.listWidthScale : defaultValue.listWidthScale,
    summaryFontSize: Number.isInteger(storedValue.summaryFontSize) && storedValue.summaryFontSize >= 12 && storedValue.summaryFontSize <= 24
      ? storedValue.summaryFontSize : defaultValue.summaryFontSize,
    recentCacheLimit: String(normalizeRecentCacheLimit(storedValue.recentCacheLimit)),
    aiApiProtocol: normalizeAiApiProtocol(storedValue.aiApiProtocol),
    aiReasoningEffort: normalizeAiReasoningEffort(storedValue.aiReasoningEffort),
    ...normalizeAiLimits(storedValue),
    rememberReading: storedValue.rememberReading !== false,
    cjkSpacing: storedValue.cjkSpacing !== false,
    paragraphIndent: storedValue.paragraphIndent === true,
    dimImagesInDark: storedValue.dimImagesInDark === true,
    performanceTier: normalizePerformanceTier(storedValue.performanceTier, storedValue.performanceMode === true),
    performanceMode: (() => {
      const tier = normalizePerformanceTier(storedValue.performanceTier, storedValue.performanceMode === true);
      return tier === "light" || tier === "extreme";
    })(),
    autoBoardEnabled: storedValue.autoBoardEnabled !== false,
    aiBackground: storedValue.aiBackground === true,
    aiCompletionAlerts: storedValue.aiCompletionAlerts === true,
    autoTodayMerge: storedValue.autoTodayMerge === true && autoTodayMergeChars === TODAY_MERGE_CHARS,
    feedAutoFullText: normalizeFeedAutoFullText(storedValue.feedAutoFullText),
    gestureSensitivity: normalizeGestureSensitivity(storedValue.gestureSensitivity),
    gestureEdgeZone: normalizeGestureEdgeZone(storedValue.gestureEdgeZone),
    gestureAdaptive: normalizeGestureAdaptive(storedValue.gestureAdaptive),
    gestureStats: normalizeGestureStats(storedValue.gestureStats),
  };
}

export const settingsState = persistentAtom("settings", defaultValue, {
  encode: (value) => {
    const filteredValue = Object.keys(value).reduce((acc, key) => {
      if (key in defaultValue) {
        // Missing means auto. Keep upgraded preferences byte-compatible and
        // avoid a native write just from mounting the new default field.
        if ((key === "listWidthScale" || key === "sidebarWidth") && value[key] === defaultValue[key]) return acc;
        if (key === "summaryFontSize" && value[key] === defaultValue.summaryFontSize) return acc;
        if (key === "rememberReading" && value[key] === true) return acc;
        if (key === "cjkSpacing" && value[key] === true) return acc;
        if (key === "paragraphIndent" && value[key] !== true) return acc;
        if (key === "dimImagesInDark" && value[key] !== true) return acc;
        if (key === "performanceTier" && value[key] === "follow") return acc;
        if (key === "performanceMode") {
          const lowPower = value.performanceTier === "light" || value.performanceTier === "extreme"
            || (value.performanceTier === "follow" && value.performanceMode === true);
          if (!lowPower) return acc;
          acc[key] = true;
          return acc;
        }
        if ((key === "aiBackground" || key === "aiCompletionAlerts") && value[key] !== true) return acc;
        if (key === "feedAutoFullText" && !Object.keys(normalizeFeedAutoFullText(value[key])).length) return acc;
        if (key === "gestureSensitivity" && value[key] === GESTURE_DEFAULTS.gestureSensitivity) return acc;
        if (key === "gestureEdgeZone" && value[key] === GESTURE_DEFAULTS.gestureEdgeZone) return acc;
        if (key === "gestureAdaptive" && value[key] !== false) return acc;
        if (key === "gestureStats") {
          const stats = normalizeGestureStats(value[key]);
          if (!Object.values(stats).some((list) => list.length)) return acc;
          acc[key] = stats;
          return acc;
        }
        if (key === "autoTodayMerge") {
          if (value[key] !== true) return acc;
          acc.autoTodayMergeChars = TODAY_MERGE_CHARS;
        }
        if ((key === "aiContextWindow" || key === "aiOutputLimit") && value[key] === "auto") return acc;
        if ((key === "aiModelContext" || key === "aiModelOutput") && value[key] == null) return acc;
        if (key === "aiApiProtocol" && value[key] === "chat-completions") return acc;
        if (key === "aiReasoningEffort" && value[key] === "auto") return acc;
        if ((key === "aiProfileRecord" || key === "aiProfileUnavailable") && !value[key]) return acc;
        acc[key] = value[key];
      }
      return acc;
    }, {});
    return JSON.stringify(filteredValue);
  },
  decode: decodeSettings,
});

// immediate: false batches the write with other deferred changes for a short
// pause (rapid slider commits); otherwise the returned promise is the write.
export const updateSettings = (settingsChanges, { immediate = true } = {}) => {
  const apply = () => settingsState.set({ ...settingsState.get(), ...settingsChanges });
  if (!immediate) {
    deferPreferenceWrites(apply);
    return Promise.resolve();
  }
  apply();
  return flushPreferences();
};

export const updateGestureStats = (stats) =>
  updateSettings({ gestureStats: normalizeGestureStats(stats) }, { immediate: false });

// A global lock spans settings-page remounts, and a compare-before-write
// rejects drafts constructed against a superseded profile collection.
export const aiProfilesSaving = atom(false);
export async function commitAiProfiles(record, expectedRecord) {
  if (aiProfilesSaving.get()) throw Object.assign(new Error("正在保存另一组 AI 配置，请稍后重试。"), { code: "AI_PROFILE_BUSY" });
  if (settingsState.get().aiProfileUnavailable) throw Object.assign(new Error("AI 配置记录无法读取。"), { code: "AI_PROFILE_UNREADABLE" });
  if (JSON.stringify(profilesFromSettings(settingsState.get())) !== JSON.stringify(expectedRecord)) {
    throw Object.assign(new Error("AI 配置已发生变化，请重新编辑。"), { code: "AI_PROFILE_CHANGED" });
  }
  aiProfilesSaving.set(true);
  try {
    // Only publish the selected model after the encrypted write succeeds.
    const saved = await persistAiProfiles(record);
    settingsState.set({ ...settingsState.get(), ...projectAiProfiles(saved) });
    // The encrypted record is authoritative; ordinary projection and legacy
    // key cleanup use the existing preference writer.
    await flushPreferences().catch(() => {});
    return saved;
  } finally {
    aiProfilesSaving.set(false);
  }
}

export const resetSettings = () => {
  // 定义阅读相关的设置项
  const readingSettings = [
    "lineHeight",
    "fontSize",
    "maxWidth",
    "alignJustify",
    "cjkSpacing",
    "paragraphIndent",
    "dimImagesInDark",
    "fontFamily",
    "titleFontSize",
    "titleAlignType",
    "articleTitleLines",
    "autoHideToolbar",
    "showLineNumbers",
    "forceDarkCodeTheme",
  ];
  const currentSettings = settingsState.get();
  const newSettings = { ...currentSettings };

  // 只重置阅读相关的设置
  readingSettings.forEach((key) => {
    newSettings[key] = defaultValue[key];
  });

  settingsState.set(newSettings);
};

// Effective performance tier: local explicit choice overrides host; "follow" tracks ToolBox host.
export const effectivePerformanceTier = computed(
  [settingsState, hostPerformanceTier, hostPerformanceMode, batteryPerformanceTier],
  (settings, hostTier, hostMode, batteryTier) => {
    const localTier = settings.performanceTier;
    if (localTier && localTier !== "follow" && RESOLVED_PERFORMANCE_TIERS.includes(localTier)) {
      return localTier;
    }
    if (settings.performanceMode === true) return "light";
    const host = RESOLVED_PERFORMANCE_TIERS.includes(hostTier) && hostTier !== "full"
      ? hostTier
      : (hostMode ? "light" : "full");
    const rank = { full: 0, frosted: 1, light: 2, extreme: 3 };
    return (rank[batteryTier] ?? 0) > (rank[host] ?? 0) ? batteryTier : host;
  },
);

// Effective low-power performance mode: active in "light" and "extreme" tiers.
export const effectivePerformanceMode = computed(
  effectivePerformanceTier,
  (tier) => tier === "light" || tier === "extreme",
);
