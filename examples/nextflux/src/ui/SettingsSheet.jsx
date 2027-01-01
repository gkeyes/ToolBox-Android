import { useCardMode } from "./useListMotion.js";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStore } from "@nanostores/react";
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Headphones,
  Info,
  Paintbrush,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import {
  aiProfilesSaving,
  commitAiProfiles,
  resetSettings,
  settingsState,
  updateGestureStats,
  updateSettings,
} from "@/stores/settingsStore.js";
import { GESTURE_DEFAULTS } from "@/toolbox/gesture-tuning.mjs";
import { clearGestureStats } from "@/toolbox/gesture-adaptive.mjs";
import { setTheme, themeState } from "@/stores/themeStore.js";
import { resetCategoryExpandState } from "@/stores/feedsStore.js";
import { getFontFamilyValue } from "@/lib/fontLoader.js";
import {
  editProfileField,
  newAiProfile,
  profilesFromSettings,
  removeProfile,
  saveProfile,
  validateProfileLimits,
} from "@/toolbox/ai-profiles.mjs";
import {
  AI_CONTEXT_OPTIONS,
  AI_REASONING_EFFORT_OPTIONS,
  resolveAiContextWindow,
  resolveAiOutputLimit,
} from "@/toolbox/ai-context.mjs";
import { AI_API_PROTOCOL_OPTIONS } from "@/toolbox/ai-protocol.mjs";
import { testAiConnection } from "@/api/openai.js";
import minifluxAPI from "@/api/miniflux.js";
import { listAiModels } from "@/toolbox/ai-network.js";
import {
  backgroundSyncHealth,
  continuousSync,
  startContinuousSync,
  stopContinuousSync,
} from "@/toolbox/background.js";
import { isSyncing, lastSync } from "@/stores/syncStore.js";
import { SERVER_URL } from "@/toolbox/server.mjs";
import { FontPicker, OptionPicker, Sheet, SliderRow, SwitchRow, readerSidePadding } from "./shared.jsx";

const TABS = [
  { id: "appearance", title: "外观", icon: Paintbrush },
  { id: "reading", title: "阅读", icon: BookOpen },
  { id: "ai", title: "AI 配置", icon: Sparkles },
  { id: "speech", title: "语音朗读", icon: Headphones },
  { id: "sync", title: "同步与通知", icon: RefreshCw },
  { id: "about", title: "关于", icon: Info },
];

const LIGHT_THEMES = [
  { id: "light", label: "浅色" },
  { id: "stone", label: "石灰" },
  { id: "leaf", label: "叶子" },
];

const DARK_THEMES = [
  { id: "dark", label: "深色" },
  { id: "nord-dark", label: "深蓝" },
];

const PERF_TIERS = [
  { id: "follow", label: "跟随", name: "跟随 ToolBox", desc: "跟随宿主性能状态自动切换" },
  { id: "full", label: "液态", name: "液态玻璃", desc: "完整折射透镜与实时玻璃" },
  { id: "frosted", label: "均衡", name: "经典毛玻璃", desc: "保留柔光玻璃，关闭折射透镜" },
  { id: "light", label: "省电", name: "流畅省电", desc: "关闭实时模糊，省电优先" },
  { id: "extreme", label: "极省", name: "极致省内存", desc: "最简材质，最低内存占用" },
];

const SYNC_INTERVALS = [
  { value: "0", label: "手动", ariaLabel: "手动" },
  { value: "5", label: "5分", ariaLabel: "5 分钟" },
  { value: "15", label: "15分", ariaLabel: "15 分钟" },
  { value: "30", label: "30分", ariaLabel: "30 分钟" },
  { value: "60", label: "1时", ariaLabel: "1 小时" },
];

const SPEECH_VOICES = [
  { id: "presenter_male", label: "沉稳男声" },
  { id: "female-yujie", label: "舒缓女声" },
  { id: "female-shaonv", label: "清亮女声" },
  { id: "male-qn-qingse", label: "青涩男声" },
];

function AppearanceSection({ settings, theme }) {
  const isCardMode = useCardMode(settings.articleListStyle);

  return (
    <>
      <div className="v2SecLabel">配色</div>
      <div className="v2Seg" role="radiogroup" aria-label="外观模式">
        {[
          { id: "light", label: "浅色" },
          { id: "dark", label: "深色" },
          { id: "system", label: "跟随系统" },
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            className={theme.themeMode === item.id ? "on" : ""}
            onClick={() => setTheme(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="v2SecLabel">浅色主题</div>
      <div className="v2Chips">
        {LIGHT_THEMES.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`v2Chip${theme.lightTheme === item.id ? " on" : ""}`}
            onClick={() => setTheme("light", item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="v2SecLabel">深色主题</div>
      <div className="v2Chips">
        {DARK_THEMES.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`v2Chip${theme.darkTheme === item.id ? " on" : ""}`}
            onClick={() => setTheme("dark", item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="v2SecLabel">文章列表</div>
      <div className="v2Group">
        <SwitchRow
          label="独立卡片样式"
          checked={isCardMode}
          onChange={(checked) => updateSettings({ articleListStyle: checked ? "cards" : "lines" })}
        />
        <SwitchRow
          label="显示来源图标"
          checked={settings.showFavicon !== false}
          onChange={(checked) => updateSettings({ showFavicon: checked })}
        />
        <SwitchRow
          label="默认展开全部分组"
          checked={Boolean(settings.defaultExpandCategory)}
          onChange={(checked) => {
            updateSettings({ defaultExpandCategory: checked });
            resetCategoryExpandState();
          }}
        />
      </div>

      <div className="v2SecLabel">图片预览</div>
      <div className="v2Seg">
        {[
          { id: "small", label: "小图" },
          { id: "large", label: "大图" },
          { id: "none", label: "隐藏" },
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            className={(settings.cardImageSize || "large") === item.id ? "on" : ""}
            onClick={() => updateSettings({ cardImageSize: item.id })}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="v2SecLabel">材质与性能档位</div>
      <div className="v2Seg perfTierSeg" role="radiogroup" aria-label="材质与性能档位">
        {PERF_TIERS.map((tier) => {
          const active = (settings.performanceTier || "follow") === tier.id;
          return (
            <button
              key={tier.id}
              type="button"
              role="radio"
              aria-checked={active}
              aria-label={tier.name}
              title={tier.name}
              className={active ? "on" : ""}
              onClick={() =>
                updateSettings({
                  performanceTier: tier.id,
                  performanceMode: tier.id === "light" || tier.id === "extreme",
                })
              }
            >
              {tier.label}
            </button>
          );
        })}
      </div>
      <p className="perfTierHint">
        当前：{PERF_TIERS.find((tier) => tier.id === (settings.performanceTier || "follow"))?.name}
        {" · "}
        {PERF_TIERS.find((tier) => tier.id === (settings.performanceTier || "follow"))?.desc}
      </p>

      <div className="v2Group">
        <SwitchRow
          label="减弱动效"
          checked={Boolean(settings.reduceMotion)}
          onChange={(checked) => updateSettings({ reduceMotion: checked })}
        />
      </div>
    </>
  );
}

function gestureSensitivityLabel(value) {
  const v = Number(value);
  if (!Number.isFinite(v)) return "标准";
  if (v < 0.95) return "灵敏";
  if (v > 1.05) return "沉稳";
  return "标准";
}

function ReadingSection({ settings }) {
  return (
    <>
      <div
        className="v2Preview"
        data-cjk-spacing={settings.cjkSpacing !== false ? "true" : "false"}
        data-paragraph-indent={settings.paragraphIndent ? "true" : undefined}
        style={{
          fontFamily: getFontFamilyValue(settings.fontFamily || "system-ui"),
          fontSize: `${settings.fontSize || 16}px`,
          lineHeight: settings.lineHeight || 1.8,
          textAlign: settings.alignJustify ? "justify" : "left",
        }}
      >
        <h3 style={{ fontSize: `${(settings.fontSize || 16) * (settings.titleFontSize || 1.6)}px` }}>
          街道还没有睡着
        </h3>
        <p>夜里的电车慢慢驶过 2 号路口，我在 NextFlux 里记下了那家「旧书店」的地址。</p>
      </div>

      <div className="v2Group">
        <FontPicker value={settings.fontFamily || "system-ui"} />
        <SliderRow
          label="正文字号"
          valueText={`${settings.fontSize || 16} px`}
          min={14}
          max={26}
          step={1}
          value={settings.fontSize || 16}
          onChange={(v) => updateSettings({ fontSize: v }, { immediate: false })}
        />
        <SliderRow
          label="行距"
          valueText={Number(settings.lineHeight || 1.8).toFixed(1)}
          min={1.3}
          max={2.3}
          step={0.1}
          value={settings.lineHeight || 1.8}
          onChange={(v) => updateSettings({ lineHeight: v }, { immediate: false })}
        />
        <SliderRow
          label="最大行宽"
          valueText={`${settings.maxWidth || 65} ch · 页边 ${readerSidePadding(settings.maxWidth || 65)}px`}
          min={36}
          max={84}
          step={1}
          value={settings.maxWidth || 65}
          onChange={(v) => updateSettings({ maxWidth: v }, { immediate: false })}
        />
        <SliderRow
          label="标题比例"
          valueText={`${Number(settings.titleFontSize || 1.6).toFixed(2)}×`}
          min={1.2}
          max={2.0}
          step={0.05}
          value={settings.titleFontSize || 1.6}
          onChange={(v) => updateSettings({ titleFontSize: v }, { immediate: false })}
        />
      </div>

      <div className="v2Group">
        <SwitchRow
          label="正文两端对齐"
          checked={Boolean(settings.alignJustify)}
          onChange={(checked) => updateSettings({ alignJustify: checked })}
        />
        <SwitchRow
          label="中英文混排间距"
          checked={settings.cjkSpacing !== false}
          onChange={(checked) => updateSettings({ cjkSpacing: checked })}
        />
        <SwitchRow
          label="段首缩进"
          checked={Boolean(settings.paragraphIndent)}
          onChange={(checked) => updateSettings({ paragraphIndent: checked })}
        />
        <SwitchRow
          label="深色模式柔和图片"
          checked={Boolean(settings.dimImagesInDark)}
          onChange={(checked) => updateSettings({ dimImagesInDark: checked })}
        />
        <SwitchRow
          label="记住上次阅读位置"
          checked={settings.rememberReading !== false}
          onChange={(checked) => updateSettings({ rememberReading: checked })}
        />
        <SwitchRow
          label="滚动时标记为已读"
          checked={Boolean(settings.markAsReadOnScroll)}
          onChange={(checked) => updateSettings({ markAsReadOnScroll: checked })}
        />
        <button
          type="button"
          className="v2Row"
          onClick={() => {
            resetSettings();
            toast.success("已恢复阅读默认值");
          }}
        >
          <RotateCcw size={17} style={{ color: "var(--accent)" }} />
          <span style={{ color: "var(--accent)" }}>恢复阅读默认值</span>
        </button>
      </div>

      <div className="v2SecLabel">手势</div>
      <p className="perfTierHint">数值越小，手势越容易触发；自适应学习只保存在本机。</p>
      <div className="v2Group">
        <SliderRow
          label="手势灵敏度"
          valueText={`${Number(settings.gestureSensitivity ?? GESTURE_DEFAULTS.gestureSensitivity).toFixed(2)}× · ${gestureSensitivityLabel(settings.gestureSensitivity ?? GESTURE_DEFAULTS.gestureSensitivity)}`}
          min={0.6}
          max={1.6}
          step={0.05}
          value={Number(settings.gestureSensitivity ?? GESTURE_DEFAULTS.gestureSensitivity)}
          onChange={(v) => updateSettings({ gestureSensitivity: v }, { immediate: false })}
        />
        <SliderRow
          label="边缘热区"
          valueText={`${Number(settings.gestureEdgeZone ?? GESTURE_DEFAULTS.gestureEdgeZone)} px`}
          min={20}
          max={72}
          step={1}
          value={Number(settings.gestureEdgeZone ?? GESTURE_DEFAULTS.gestureEdgeZone)}
          onChange={(v) => updateSettings({ gestureEdgeZone: v }, { immediate: false })}
        />
        <SwitchRow
          label="自适应学习"
          checked={settings.gestureAdaptive !== false}
          onChange={(checked) => updateSettings({ gestureAdaptive: checked })}
        />
        <button
          type="button"
          className="v2Row"
          onClick={() => {
            updateGestureStats(clearGestureStats());
            toast.success("已清除手势学习数据");
          }}
        >
          <Trash2 size={17} style={{ color: "var(--accent)", flex: "none" }} />
          <span style={{ color: "var(--accent)" }}>清除学习数据</span>
        </button>
        <button
          type="button"
          className="v2Row"
          onClick={() => {
            updateSettings({
              gestureSensitivity: GESTURE_DEFAULTS.gestureSensitivity,
              gestureEdgeZone: GESTURE_DEFAULTS.gestureEdgeZone,
              gestureAdaptive: GESTURE_DEFAULTS.gestureAdaptive,
              gestureStats: clearGestureStats(),
            });
            toast.success("已恢复手势默认值");
          }}
        >
          <RotateCcw size={17} style={{ color: "var(--accent)", flex: "none" }} />
          <span style={{ color: "var(--accent)" }}>恢复手势默认值</span>
        </button>
      </div>
    </>
  );
}

function formatTokenCount(n) {
  if (!Number.isSafeInteger(n) || n <= 0) return "";
  if (n >= 1000000) return `${(n / 1000000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}K`;
  return String(n);
}

const PROTOCOL_BADGE_LABELS = {
  "chat-completions": "Chat",
  responses: "Responses",
  messages: "Messages",
};

const PROTOCOL_FULL_LABELS = {
  "chat-completions": "Chat Completions",
  responses: "Responses",
  messages: "Anthropic Messages",
};

function ModelPrivacyBadges({ model }) {
  return (
    <>
      {model?.trainingData && <span className="modelBadge warn">使用数据训练</span>}
      {model?.regionRestricted && <span className="modelBadge warn">地区限制</span>}
    </>
  );
}

function ModelPickerSheet({ open, models, selectedId, onClose, onSelect }) {
  const [query, setQuery] = useState("");
  const [protoFilter, setProtoFilter] = useState("all");

  useLayoutEffect(() => {
    if (open) {
      setQuery("");
      setProtoFilter("all");
    }
  }, [open]);

  const counts = useMemo(() => {
    const out = { all: models.length, "chat-completions": 0, responses: 0, messages: 0, unsupported: 0 };
    for (const item of models) {
      if (item.protocol && Object.hasOwn(out, item.protocol)) out[item.protocol] += 1;
      else if (item.unsupportedProtocol) out.unsupported += 1;
    }
    return out;
  }, [models]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return models.filter((item) => {
      if (protoFilter === "unsupported") {
        if (!item.unsupportedProtocol) return false;
      } else if (protoFilter !== "all") {
        if (item.protocol !== protoFilter) return false;
      }
      if (!q) return true;
      return `${item.id} ${item.name || ""}`.toLowerCase().includes(q);
    });
  }, [models, query, protoFilter]);

  const filterChips = [
    { id: "all", label: `全部 (${counts.all})` },
    ...(counts["chat-completions"] ? [{ id: "chat-completions", label: `Chat (${counts["chat-completions"]})` }] : []),
    ...(counts.responses ? [{ id: "responses", label: `Responses (${counts.responses})` }] : []),
    ...(counts.messages ? [{ id: "messages", label: `Messages (${counts.messages})` }] : []),
    ...(counts.unsupported ? [{ id: "unsupported", label: `暂不支持 (${counts.unsupported})` }] : []),
  ];

  return (
    <Sheet open={open} title={`选择模型（${models.length}）`} onClose={onClose} glass>
      <div className="modelPickerToolbar">
        <div className="searchInputWrap modelPickerSearch">
          <Search size={16} style={{ color: "var(--muted)", flex: "none" }} />
          <input
            type="search"
            value={query}
            placeholder="搜索模型名称或 ID"
            aria-label="搜索模型"
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              type="button"
              className="sheetClose"
              aria-label="清空搜索"
              onClick={() => setQuery("")}
            >
              <X size={14} />
            </button>
          )}
        </div>
        {filterChips.length > 2 && (
          <div className="v2Chips modelPickerChips" role="tablist" aria-label="协议筛选">
            {filterChips.map((chip) => (
              <button
                key={chip.id}
                type="button"
                role="tab"
                aria-selected={protoFilter === chip.id}
                className={`v2Chip${protoFilter === chip.id ? " on" : ""}`}
                onClick={() => setProtoFilter(chip.id)}
              >
                {chip.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {filtered.length === 0 ? (
        <div className="v2Empty" style={{ padding: "28px 16px" }}>
          <h3 style={{ fontSize: 15 }}>没有匹配的模型</h3>
          <p style={{ fontSize: 13 }}>清空搜索词或切换筛选标签查看全部模型。</p>
        </div>
      ) : (
        <div className="v2Group">
          {filtered.map((item) => {
            const active = item.id === selectedId;
            const unsupported = Boolean(item.unsupportedProtocol);
            const badgeText = item.protocol
              ? PROTOCOL_BADGE_LABELS[item.protocol]
              : unsupported
                ? "Gemini · 暂不支持"
                : "";
            const ctxText = formatTokenCount(item.aiModelContext);
            const outText = formatTokenCount(item.aiModelOutput);
            return (
              <button
                key={item.id}
                type="button"
                className={`v2Row modelPickerOption${active ? " on" : ""}${unsupported ? " isUnsupported" : ""}`}
                onClick={() => onSelect(item)}
              >
                <span className="modelPickerMeta">
                  <span className="modelPickerName">{item.name || item.id}</span>
                  {item.name && item.name !== item.id && (
                    <small className="modelPickerId">{item.id}</small>
                  )}
                  <span className="modelPickerBadges">
                    {badgeText && (
                      <span className={`modelBadge${unsupported ? " warn" : item.protocol === "chat-completions" ? "" : " accent"}`}>
                        {badgeText}
                      </span>
                    )}
                    {ctxText && <span className="modelBadge muted">上下文 {ctxText}</span>}
                    {outText && <span className="modelBadge muted">输出 {outText}</span>}
                    <ModelPrivacyBadges model={item} />
                  </span>
                </span>
                {active && <Check size={17} className="rowCheck" style={{ flex: "none" }} />}
              </button>
            );
          })}
        </div>
      )}
    </Sheet>
  );
}

function AiSection({ settings }) {
  const saving = useStore(aiProfilesSaving);
  const record = useMemo(() => profilesFromSettings(settings), [settings]);
  const [selectedId, setSelectedId] = useState(record.activeId);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState(
    () => record.profiles.find((p) => p.id === record.activeId) || record.profiles[0],
  );
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [models, setModels] = useState([]);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [modelListBusy, setModelListBusy] = useState(false);
  const [modelListError, setModelListError] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const modelRequestRef = useRef(0);
  const latestDraftRef = useRef(draft);
  latestDraftRef.current = draft;

  // A model catalog belongs to one profile + endpoint. Switching either clears
  // suggestions and invalidates any in-flight request so a late response cannot
  // backfill another configuration's capabilities.
  useEffect(() => {
    modelRequestRef.current += 1;
    setModels([]);
    setModelPickerOpen(false);
    setModelListError("");
    setModelListBusy(false);
  }, [draft.id, draft.aiBaseUrl, draft.aiApiKey]);

  useEffect(() => {
    if (creating) return;
    const found = record.profiles.find((p) => p.id === selectedId);
    if (found) {
      setDraft(found);
    } else {
      const active = record.profiles.find((p) => p.id === record.activeId) || record.profiles[0];
      setSelectedId(active.id);
      setDraft(active);
    }
  }, [record, selectedId, creating]);

  const handleSelectProfile = async (profile) => {
    setCreating(false);
    setSelectedId(profile.id);
    setDraft(profile);
    if (profile.id === record.activeId || settings.aiProfileUnavailable) return;
    try {
      await commitAiProfiles({ ...record, activeId: profile.id }, record);
      toast.success(`已切换至「${profile.name || profile.aiModel}」`);
    } catch (err) {
      toast.error(err?.message || "切换配置失败");
    }
  };

  const handleAddProfile = () => {
    const created = { ...newAiProfile(), name: `配置 ${record.profiles.length + 1}` };
    setCreating(true);
    setSelectedId(created.id);
    setDraft(created);
  };

  const handleSaveDraft = async () => {
    if (settings.aiProfileUnavailable) {
      toast.error("AI 配置记录无法读取，为保护已有数据未覆盖");
      return;
    }
    try {
      const next = saveProfile(record, draft);
      await commitAiProfiles(next, record);
      setCreating(false);
      setSelectedId(next.activeId);
      toast.success("AI 配置已保存");
    } catch (err) {
      toast.error(err?.message || "保存 AI 配置失败");
    }
  };

  const handleDeleteProfile = async () => {
    if (record.profiles.length <= 1) {
      toast.info("至少保留一个 AI 配置");
      return;
    }
    try {
      const next = removeProfile(record, draft.id);
      await commitAiProfiles(next, record);
      setSelectedId(next.activeId);
      toast.success("已删除配置");
    } catch (err) {
      toast.error(err?.message || "删除配置失败");
    }
  };

  const handleFetchModels = async () => {
    if (modelListBusy) return;
    if (!draft.aiApiKey?.trim()) {
      toast.error("请先填写 API Key");
      return;
    }
    const requestToken = ++modelRequestRef.current;
    const captured = {
      id: draft.id,
      baseUrl: (draft.aiBaseUrl || "").trim(),
      model: (draft.aiModel || "").trim(),
      apiKey: (draft.aiApiKey || "").trim(),
    };
    const sameContext = (value) => value
      && value.id === captured.id
      && (value.aiBaseUrl || "").trim() === captured.baseUrl
      && (value.aiModel || "").trim() === captured.model
      && (value.aiApiKey || "").trim() === captured.apiKey;
    setModelListBusy(true);
    setModelListError("");
    try {
      const list = await listAiModels(draft);
      if (requestToken !== modelRequestRef.current || !sameContext(latestDraftRef.current)) return;
      setModels(list);
      const match = list.find((item) => item.id === captured.model);
      if (match) {
        setDraft((prev) => (sameContext(prev) ? editProfileField(prev, "aiModel", prev.aiModel, match) : prev));
      }
      if (list.length) {
        setModelPickerOpen(true);
      } else {
        toast.info("模型列表为空");
      }
    } catch (err) {
      if (requestToken !== modelRequestRef.current || !sameContext(latestDraftRef.current)) return;
      setModelListError(err?.message || "刷新模型列表失败");
      toast.error(err?.message || "刷新模型列表失败");
    } finally {
      if (requestToken === modelRequestRef.current) setModelListBusy(false);
    }
  };

  const handleTest = async () => {
    if (!draft.aiApiKey?.trim()) {
      toast.error("请先填写 API Key");
      return;
    }
    try {
      validateProfileLimits(draft);
    } catch (err) {
      toast.error(err?.message || "请检查模型上下文和输出上限");
      return;
    }
    setTesting(true);
    try {
      const res = await testAiConnection(draft);
      toast.success(`连接成功 (${(res.elapsedMs / 1000).toFixed(1)}s)`);
    } catch (err) {
      const message = err?.message || "连接测试失败";
      const details = [
        selectedModel?.trainingData && "该模型使用请求数据训练，请核对 OpenCode 工作区隐私设置。",
        selectedModel?.regionRestricted && "该模型有地区限制。",
      ].filter(Boolean).join("");
      const useCatalogHint = (err?.status === 400 || err?.status === 403)
        && (err.code === "HTTP_ERROR" || err.code === "API_ACCESS_DENIED");
      toast.error(message, useCatalogHint && details ? { description: details } : undefined);
    } finally {
      setTesting(false);
    }
  };

  const isExisting = record.profiles.some((p) => p.id === draft.id);
  const contextValue = String(draft.aiContextWindow ?? "auto");
  const autoContext = resolveAiContextWindow({ ...draft, aiContextWindow: "auto" });
  const maxOutput = resolveAiOutputLimit({ ...draft, aiOutputLimit: "max" });
  const outputValue = String(draft.aiOutputLimit ?? "auto");
  const outputChoice = outputValue === "auto" || outputValue === "max" ? outputValue : "custom";
  const selectedModel = models.find((item) => item.id === draft.aiModel.trim());

  return (
    <>
      {settings.aiProfileUnavailable && (
        <div className="mergeStrip error" style={{ margin: 0 }}>
          <span>安全存储中的 AI 配置暂时不可读，已保护原数据不被覆盖。</span>
        </div>
      )}

      <div className="v2SecLabel">模型配置（多配置切换）</div>
      <div className="v2Chips">
        {record.profiles.map((p) => (
          <button
            key={p.id}
            type="button"
            className={`v2Chip${draft.id === p.id ? " on" : ""}`}
            onClick={() => handleSelectProfile(p)}
          >
            {p.name || p.aiModel || "默认配置"}
            {record.activeId === p.id ? " ✓" : ""}
          </button>
        ))}
        <button
          type="button"
          className="v2Chip"
          style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
          onClick={handleAddProfile}
        >
          <Plus size={14} />
          新建
        </button>
      </div>

      <div className="v2Group">
        <div className="v2Field">
          <label>配置名称</label>
          <input
            type="text"
            value={draft.name || ""}
            placeholder="例如：OpenAI / DeepSeek"
            onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
          />
        </div>
        <div className="v2Field">
          <label>Base URL</label>
          <input
            type="url"
            inputMode="url"
            autoCapitalize="none"
            value={draft.aiBaseUrl || ""}
            placeholder="https://api.openai.com/v1"
            onChange={(e) => setDraft((prev) => editProfileField(prev, "aiBaseUrl", e.target.value))}
          />
        </div>
        <div className="v2Field">
          <label>API Key</label>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <input
              type={showKey ? "text" : "password"}
              autoComplete="off"
              value={draft.aiApiKey || ""}
              placeholder="sk-..."
              onChange={(e) => setDraft((prev) => editProfileField(prev, "aiApiKey", e.target.value))}
            />
            <button
              type="button"
              className="sheetClose"
              aria-label={showKey ? "隐藏密钥" : "显示密钥"}
              onClick={() => setShowKey((v) => !v)}
            >
              {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
        </div>
        <div className="v2Field">
          <label>模型名称</label>
          <input
            type="text"
            autoCapitalize="none"
            value={draft.aiModel || ""}
            placeholder="例如：deepseek-v4.1-flash / gpt-4o-mini"
            onChange={(e) => {
              const value = e.target.value;
              const match = models.find((item) => item.id === value);
              setDraft((prev) => editProfileField(prev, "aiModel", value, match));
            }}
          />
          <div className="modelActionRow">
            <button
              type="button"
              className="v2Chip modelActionBtn"
              disabled={modelListBusy}
              onClick={() => { void handleFetchModels(); }}
            >
              <RefreshCw size={14} className={modelListBusy ? "spin" : undefined} />
              {modelListBusy ? "刷新中…" : "刷新模型列表"}
            </button>
            {models.length > 0 && (
              <button
                type="button"
                className="v2Chip on modelActionBtn"
                onClick={() => setModelPickerOpen(true)}
              >
                选择模型 ({models.length})
              </button>
            )}
          </div>
          {modelListError && (
            <div style={{ fontSize: 12, color: "var(--danger)", paddingInline: 2 }}>{modelListError}</div>
          )}
          {(selectedModel?.trainingData || selectedModel?.regionRestricted) && (
            <div className="modelPickerBadges">
              <ModelPrivacyBadges model={selectedModel} />
            </div>
          )}
        </div>
        <OptionPicker
          label="接口协议"
          ariaLabel="接口协议"
          value={draft.aiApiProtocol || "chat-completions"}
          options={AI_API_PROTOCOL_OPTIONS.map((opt) => ({ value: opt.value, label: opt.label }))}
          onSelect={(val) => setDraft((prev) => ({ ...prev, aiApiProtocol: val }))}
          triggerClassName="aiProtocolPickerRow"
        />
      </div>
      <ModelPickerSheet
        open={modelPickerOpen}
        models={models}
        selectedId={draft.aiModel || ""}
        onClose={() => setModelPickerOpen(false)}
        onSelect={(item) => {
          if (item.unsupportedProtocol) {
            toast.error("该模型仅支持 Gemini 协议，当前版本暂不支持");
            return;
          }
          const prevProto = draft.aiApiProtocol || "chat-completions";
          setDraft((prev) => editProfileField(prev, "aiModel", item.id, item));
          setModelPickerOpen(false);
          if (item.protocol && item.protocol !== prevProto) {
            toast.info(`已自动切换协议为 ${PROTOCOL_FULL_LABELS[item.protocol] || item.protocol}`);
          }
        }}
      />

      <div className="v2Group aiAdvanced">
        <button
          type="button"
          className="v2Row aiAdvancedToggle"
          aria-expanded={advancedOpen}
          aria-controls="nf-ai-advanced"
          onClick={() => setAdvancedOpen((open) => !open)}
        >
          <ChevronDown
            size={18}
            style={{ transform: advancedOpen ? "rotate(0deg)" : "rotate(-90deg)", transition: "transform 160ms ease", flex: "none" }}
          />
          <span style={{ whiteSpace: "nowrap", flex: "none" }}>高级参数</span>
          <span className="rowVal" style={{ textAlign: "right" }}>上下文 · 输出 · 思考</span>
        </button>
        {advancedOpen && (
        <div id="nf-ai-advanced">
        <div className="v2Field">
          <label>模型上下文（tokens，留空/自动按模型能力）</label>
          <input
            type="text"
            inputMode="numeric"
            autoComplete="off"
            value={contextValue === "auto" ? "" : contextValue}
            placeholder={autoContext ? `自动（${autoContext.toLocaleString()} tokens）` : "未识别模型：自动约 25.6 万字符/批，可点 1M 或自定义"}
            onChange={(e) => setDraft((prev) => ({ ...prev, aiContextWindow: e.target.value.trim() || "auto" }))}
          />
        </div>
        <OptionPicker
          label="上下文预设"
          ariaLabel="模型上下文预设"
          value={contextValue}
          options={AI_CONTEXT_OPTIONS.map((opt) => ({ value: opt.value, label: opt.label }))}
          fallbackLabel={/^\d+$/.test(contextValue) ? `${contextValue}（自定义）` : "自动"}
          onSelect={(val) => setDraft((prev) => ({ ...prev, aiContextWindow: val }))}
          triggerClassName="aiContextPickerRow"
        />
        <OptionPicker
          label="输出上限"
          ariaLabel="输出上限（tokens）"
          value={outputChoice}
          options={[
            { value: "auto", label: "服务端默认" },
            { value: "max", label: maxOutput == null ? "最大值（由服务端决定）" : `最大值（${maxOutput.toLocaleString()}）` },
            { value: "custom", label: "自定义" },
          ]}
          onSelect={(value) => setDraft((prev) => ({ ...prev, aiOutputLimit: value === "custom" ? "" : value }))}
          triggerClassName="aiOutputPickerRow"
        />
        {outputChoice === "custom" && (
          <div className="v2Field">
            <label>自定义输出上限（tokens）</label>
            <input
              type="text"
              inputMode="numeric"
              autoComplete="off"
              value={/^\d+$/.test(outputValue) ? outputValue : ""}
              placeholder="例如 128000"
              onChange={(e) => setDraft((prev) => ({ ...prev, aiOutputLimit: e.target.value.trim() }))}
            />
          </div>
        )}
        <OptionPicker
          label="思考强度"
          ariaLabel="思考强度"
          value={draft.aiReasoningEffort || "auto"}
          options={AI_REASONING_EFFORT_OPTIONS.map((opt) => ({ value: opt.value, label: opt.label }))}
          onSelect={(value) => setDraft((prev) => ({ ...prev, aiReasoningEffort: value }))}
          triggerClassName="aiReasoningPickerRow"
        />
        <div className="v2Field">
          <label>摘要提示词 (Prompt)</label>
          <textarea
            rows={3}
            value={draft.aiPrompt || ""}
            onChange={(e) => setDraft((prev) => ({ ...prev, aiPrompt: e.target.value }))}
          />
        </div>
        </div>
        )}
      </div>

      <div style={{ display: "flex", gap: 8 }}>
        <button
          type="button"
          className="v2PrimaryBtn"
          disabled={saving || settings.aiProfileUnavailable}
          onClick={handleSaveDraft}
        >
          {saving ? "保存中…" : "保存并启用此配置"}
        </button>
      </div>

      <div style={{ display: "flex", gap: 8 }}>
        <button
          type="button"
          className="v2Chip"
          style={{ flex: 1 }}
          disabled={testing}
          onClick={handleTest}
        >
          {testing ? "测试中…" : "测试连接"}
        </button>
        {isExisting && record.profiles.length > 1 && (
          <button
            type="button"
            className="v2Chip"
            style={{ color: "var(--danger)", display: "inline-flex", alignItems: "center", gap: 4 }}
            disabled={saving}
            onClick={handleDeleteProfile}
          >
            <Trash2 size={14} />
            删除
          </button>
        )}
      </div>

      <div className="v2SecLabel">自动化与看板</div>
      <div className="v2Group">
        <SwitchRow
          label="自动生成时段看板报告"
          checked={settings.autoBoardEnabled !== false}
          onChange={(checked) => updateSettings({ autoBoardEnabled: checked })}
        />
        <SwitchRow
          label="同步后自动合并今日文章"
          checked={Boolean(settings.autoTodayMerge)}
          onChange={(checked) => updateSettings({ autoTodayMerge: checked })}
        />
      </div>
    </>
  );
}

function SpeechSection({ settings }) {
  const [apiKeyDraft, setApiKeyDraft] = useState(settings.speechApiKey || "");
  const [voiceDraft, setVoiceDraft] = useState(settings.speechVoiceId || "presenter_male");
  const [showKey, setShowKey] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setApiKeyDraft(settings.speechApiKey || "");
  }, [settings.speechApiKey]);

  useEffect(() => {
    setVoiceDraft(settings.speechVoiceId || "presenter_male");
  }, [settings.speechVoiceId]);

  const handleSaveSpeech = async () => {
    setSaving(true);
    try {
      await updateSettings({
        speechApiKey: apiKeyDraft.trim(),
        speechVoiceId: voiceDraft.trim() || "presenter_male",
      });
      toast.success("语音朗读配置已保存");
    } catch (err) {
      toast.error(err?.message || "保存语音配置失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="v2SecLabel">MiniMax 服务区域</div>
      <div className="v2Seg">
        {[
          { id: "global", label: "国际版 (minimax.io)" },
          { id: "cn", label: "中国大陆 (minimaxi.com)" },
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            className={(settings.speechRegion || "global") === item.id ? "on" : ""}
            onClick={() => updateSettings({ speechRegion: item.id })}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="v2SecLabel">语音模型</div>
      <div className="v2Seg">
        {[
          { id: "speech-2.8-turbo", label: "Speech 2.8 Turbo" },
          { id: "speech-2.8-hd", label: "Speech 2.8 HD" },
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            className={(settings.speechModel || "speech-2.8-turbo") === item.id ? "on" : ""}
            onClick={() => updateSettings({ speechModel: item.id })}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="v2SecLabel">常用音色</div>
      <div className="v2Group">
        <OptionPicker
          label="常用音色"
          ariaLabel="常用音色"
          value={voiceDraft}
          options={SPEECH_VOICES.map((v) => ({ value: v.id, label: v.label }))}
          fallbackLabel={voiceDraft ? `${voiceDraft}（自定义）` : "自定义"}
          onSelect={(id) => {
            setVoiceDraft(id);
            void updateSettings({ speechVoiceId: id });
          }}
          triggerClassName="speechVoicePickerRow"
        />
      </div>

      <div className="v2Group">
        <div className="v2Field">
          <label>MiniMax API Key</label>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <input
              type={showKey ? "text" : "password"}
              autoComplete="off"
              value={apiKeyDraft}
              placeholder="留空则尝试复用官方 MiniMax AI Key"
              onChange={(e) => setApiKeyDraft(e.target.value)}
            />
            <button
              type="button"
              className="sheetClose"
              aria-label={showKey ? "隐藏密钥" : "显示密钥"}
              onClick={() => setShowKey((v) => !v)}
            >
              {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
        </div>
        <div className="v2Field">
          <label>音色 ID (Voice ID)</label>
          <input
            type="text"
            autoCapitalize="none"
            value={voiceDraft}
            placeholder="presenter_male"
            onChange={(e) => setVoiceDraft(e.target.value)}
          />
        </div>
      </div>

      <button type="button" className="v2PrimaryBtn" disabled={saving} onClick={handleSaveSpeech}>
        {saving ? "保存中…" : "保存语音配置"}
      </button>

      <div className="v2Group">
        <SwitchRow
          label="朗读文章标题"
          checked={settings.speechReadTitle !== false}
          onChange={(checked) => updateSettings({ speechReadTitle: checked })}
        />
        <SwitchRow
          label="预加载下一段音频"
          checked={settings.speechPrefetch !== false}
          onChange={(checked) => updateSettings({ speechPrefetch: checked })}
        />
      </div>
    </>
  );
}

function SyncSection({ settings, onOpenModal, onClose }) {
  const isContinuous = useStore(continuousSync);
  const health = useStore(backgroundSyncHealth);
  const syncedAt = useStore(lastSync);
  const syncing = useStore(isSyncing);
  const [toggling, setToggling] = useState(false);

  const handleToggleContinuous = async (next) => {
    if (toggling) return;
    setToggling(true);
    try {
      if (next) {
        await startContinuousSync();
        toast.success("已开启后台持续同步");
      } else {
        await stopContinuousSync();
        toast.success("已关闭后台持续同步");
      }
    } catch (err) {
      toast.error(err?.message || "切换后台同步失败");
    } finally {
      setToggling(false);
    }
  };

  const formatTime = (value) => {
    if (!value) return "尚未同步";
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(date.getTime())) return "尚未同步";
    return date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  };
  const stateLabels = {
    running: "运行中",
    syncing: "同步中",
    stopped: "已停止",
    interrupted: "已中断",
    deferred: "已让位",
    error: "上次失败",
  };
  const warning = Boolean(health.lastError) || health.state === "error";
  const syncStatus = health.lastError
    ? health.lastError
    : `${syncing ? "同步中" : stateLabels[health.state] || health.state || "已停止"} · 上次 ${formatTime(health.lastSuccessAt || syncedAt)}${health.nextRunAt ? ` · 下次 ${formatTime(health.nextRunAt)}` : ""}`;

  return (
    <>
      <div className="v2SecLabel">自动同步间隔</div>
      <div className="v2Seg syncIntervalSeg" role="group" aria-label="自动同步间隔">
        {SYNC_INTERVALS.map((item) => {
          const selected = String(settings.syncInterval ?? "15") === item.value;
          return (
            <button
              key={item.value}
              type="button"
              className={selected ? "on" : undefined}
              aria-pressed={selected}
              aria-label={item.ariaLabel}
              onClick={() => updateSettings({ syncInterval: item.value })}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      <div className="v2Group">
        <button
          type="button"
          role="switch"
          aria-checked={isContinuous}
          className="v2Row syncSwitchRow"
          onClick={() => { void handleToggleContinuous(!isContinuous); }}
        >
          <span className="syncSwitchText">
            <span>{toggling ? "后台持续同步（切换中…）" : "后台持续同步"}</span>
            <small className={warning ? "error" : undefined}>{syncStatus}</small>
          </span>
          <span className={`v2Switch${isContinuous ? " on" : ""}`} aria-hidden="true" />
        </button>
        <SwitchRow
          label="显示隐藏订阅"
          checked={Boolean(settings.showHiddenFeeds)}
          onChange={(checked) => updateSettings({ showHiddenFeeds: checked })}
        />
        {onOpenModal && (
          <button
            type="button"
            className="v2Row"
            onClick={() => {
              onClose?.();
              onOpenModal("notifications");
            }}
          >
            <span>订阅更新通知</span>
            <ChevronRight size={17} style={{ marginLeft: "auto", color: "var(--muted)" }} />
          </button>
        )}
      </div>
    </>
  );
}

function AboutSection() {
  const [serverVersion, setServerVersion] = useState("");
  useEffect(() => {
    let alive = true;
    minifluxAPI.getServerVersion()
      .then((data) => {
        if (!alive) return;
        setServerVersion(typeof data === "string" ? data : data?.version || "");
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  return (
    <>
      <div className="v2Preview" style={{ display: "flex", alignItems: "center", gap: 14 }}>
        <span className="sbLogo" style={{ width: 44, height: 44, borderRadius: 13, fontSize: 20 }}>
          N
        </span>
        <div>
          <h3 style={{ margin: 0, fontSize: 18 }}>NextFlux</h3>
          <p style={{ margin: "2px 0 0", fontSize: 13 }}>Pure Liquid Glass · v2.4.21</p>
        </div>
      </div>

      <div className="v2Group">
        <div className="v2Row">
          <span>版本</span>
          <span className="rowVal">2.4.21</span>
        </div>
        <div className="v2Row">
          <span>Miniflux 服务器</span>
          <span className="rowVal" style={{ overflow: "hidden", textOverflow: "ellipsis", maxWidth: "60%" }}>
            {SERVER_URL}
          </span>
        </div>
        <div className="v2Row">
          <span>服务器版本</span>
          <span className="rowVal">{serverVersion || "—"}</span>
        </div>
        <div className="v2Row">
          <span>界面规范</span>
          <span className="rowVal">Pure Liquid Glass</span>
        </div>
      </div>
    </>
  );
}

export default function SettingsSheet({ open, initialTab = null, onClose, onOpenModal }) {
  const settings = useStore(settingsState);
  const theme = useStore(themeState);
  const isContinuous = useStore(continuousSync);

  const [tab, setTab] = useState(initialTab || null);

  useLayoutEffect(() => {
    if (open) {
      setTab(initialTab || null);
    }
  }, [open, initialTab]);

  if (!open) return null;

  const activeMeta = TABS.find((t) => t.id === tab) || null;
  const overviewValues = {
    appearance:
      theme.themeMode === "dark" ? "深色" : theme.themeMode === "light" ? "浅色" : "跟随系统",
    reading: `${settings.fontSize || 16} px`,
    ai: settings.aiApiKey ? settings.aiModel || "已配置" : "未配置",
    speech: settings.speechApiKey ? settings.speechModel || "已配置" : "默认",
    sync: isContinuous ? "后台运行中" : settings.syncInterval === "0" ? "手动" : `每 ${settings.syncInterval || 15} 分钟`,
    about: "v2.4.21",
  };

  return (
    <Sheet
      open={open}
      title={activeMeta?.title || "设置"}
      page={tab || "index"}
      onBack={activeMeta ? () => setTab(null) : undefined}
      onClose={onClose}
    >
      {!activeMeta ? (
        <div className="v2Group">
          {TABS.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                className="v2Row"
                onClick={() => setTab(item.id)}
              >
                <Icon size={18} style={{ color: "var(--accent)", flex: "none" }} />
                <span>{item.title}</span>
                <span className="rowVal">{overviewValues[item.id]}</span>
                <ChevronRight size={17} style={{ color: "var(--muted)", flex: "none" }} />
              </button>
            );
          })}
        </div>
      ) : activeMeta.id === "appearance" ? (
        <AppearanceSection settings={settings} theme={theme} />
      ) : activeMeta.id === "reading" ? (
        <ReadingSection settings={settings} />
      ) : activeMeta.id === "ai" ? (
        <AiSection settings={settings} />
      ) : activeMeta.id === "speech" ? (
        <SpeechSection settings={settings} />
      ) : activeMeta.id === "sync" ? (
        <SyncSection settings={settings} onOpenModal={onOpenModal} onClose={onClose} />
      ) : (
        <AboutSection />
      )}
    </Sheet>
  );
}
