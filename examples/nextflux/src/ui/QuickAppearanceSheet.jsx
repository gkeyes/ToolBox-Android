import { useCardMode } from "./useListMotion.js";
import { useStore } from "@nanostores/react";
import { toast } from "sonner";
import { FontPicker, Sheet, SliderRow, SwitchRow, readerSidePadding } from "./shared.jsx";
import { settingsState, updateSettings, resetSettings } from "@/stores/settingsStore.js";
import { themeState, currentThemeMode, setTheme } from "@/stores/themeStore.js";
import { getFontFamilyValue } from "@/lib/fontLoader.js";

const MODE_OPTIONS = [
  { id: "light", label: "浅色" },
  { id: "dark", label: "深色" },
  { id: "system", label: "系统" },
];

const LIGHT_CHIPS = [
  { id: "light", label: "浅色" },
  { id: "stone", label: "石灰" },
  { id: "leaf", label: "叶子" },
];

const DARK_CHIPS = [
  { id: "dark", label: "深色" },
  { id: "nord-dark", label: "深蓝" },
];

export default function QuickAppearanceSheet({ open, onClose }) {
  const settings = useStore(settingsState);
  const theme = useStore(themeState);
  const effectiveMode = useStore(currentThemeMode);

  const isDark = effectiveMode === "dark";
  const themeChips = isDark ? DARK_CHIPS : LIGHT_CHIPS;
  const activeThemeId = isDark ? theme.darkTheme : theme.lightTheme;
  const isCardMode = useCardMode(settings.articleListStyle);
  const fontSize = Number(settings.fontSize) || 16;
  const lineHeight = Number(settings.lineHeight) || 1.8;
  const maxWidth = Number(settings.maxWidth) || 65;
  const titleScale = Number(settings.titleFontSize) || 1.52;

  return (
    <Sheet open={open} onClose={onClose} title="阅读外观">
      <div
        className="v2Preview"
        data-cjk-spacing={settings.cjkSpacing !== false ? "true" : "false"}
        data-paragraph-indent={settings.paragraphIndent ? "true" : undefined}
        style={{
          fontFamily: getFontFamilyValue(settings.fontFamily),
          fontSize: `${fontSize}px`,
          lineHeight,
          paddingInline: `${16 + Math.round(readerSidePadding(maxWidth) * 0.7)}px`,
          textAlign: settings.alignJustify ? "justify" : "left",
        }}
      >
        <h3 style={{ fontSize: `${(fontSize * titleScale).toFixed(1)}px` }}>
          街道还没有睡着
        </h3>
        <p>夜里的电车慢慢驶过 2 号路口，我在 NextFlux 里记下了那家「旧书店」的地址。</p>
      </div>

      <div className="v2Seg" role="radiogroup" aria-label="配色模式">
        {MODE_OPTIONS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={theme.themeMode === opt.id}
            className={theme.themeMode === opt.id ? "on" : ""}
            onClick={() => setTheme(opt.id)}
          >
            {opt.label}
          </button>
        ))}
      </div>

      <div className="v2SecLabel">{isDark ? "深色主题" : "浅色主题"}</div>
      <div className="v2Chips" role="group" aria-label={isDark ? "深色主题" : "浅色主题"}>
        {themeChips.map((chip) => {
          const active = activeThemeId === chip.id;
          return (
            <button
              key={chip.id}
              type="button"
              className={`v2Chip${active ? " on" : ""}`}
              aria-pressed={active}
              onClick={() => setTheme(isDark ? "dark" : "light", chip.id)}
            >
              {chip.label}
            </button>
          );
        })}
      </div>

      <div className="v2Group">
        <FontPicker value={settings.fontFamily || "system-ui"} />
        <SliderRow
          label="正文字号"
          valueText={`${fontSize} px`}
          min={14}
          max={26}
          step={1}
          value={fontSize}
          onChange={(v) => { void updateSettings({ fontSize: v }, { immediate: false }); }}
        />
        <SliderRow
          label="行距"
          valueText={lineHeight.toFixed(1)}
          min={1.3}
          max={2.3}
          step={0.1}
          value={lineHeight}
          onChange={(v) => { void updateSettings({ lineHeight: Number(v.toFixed(1)) }, { immediate: false }); }}
        />
        <SliderRow
          label="最大行宽"
          valueText={`${maxWidth} ch · 边距 ${readerSidePadding(maxWidth)}px`}
          min={36}
          max={84}
          step={1}
          value={maxWidth}
          onChange={(v) => { void updateSettings({ maxWidth: v }, { immediate: false }); }}
        />
        <SliderRow
          label="标题比例"
          valueText={`${titleScale.toFixed(2)}×`}
          min={1.2}
          max={2.0}
          step={0.05}
          value={titleScale}
          onChange={(v) => { void updateSettings({ titleFontSize: Number(v.toFixed(2)) }, { immediate: false }); }}
        />
      </div>

      <div className="v2Group">
        <SwitchRow
          label="两端对齐"
          checked={Boolean(settings.alignJustify)}
          onChange={(checked) => { void updateSettings({ alignJustify: checked }); }}
        />
        <SwitchRow
          label="中英文混排间距"
          checked={settings.cjkSpacing !== false}
          onChange={(checked) => { void updateSettings({ cjkSpacing: checked }); }}
        />
        <SwitchRow
          label="段首缩进"
          checked={Boolean(settings.paragraphIndent)}
          onChange={(checked) => { void updateSettings({ paragraphIndent: checked }); }}
        />
        <SwitchRow
          label="深色模式柔和图片"
          checked={Boolean(settings.dimImagesInDark)}
          onChange={(checked) => { void updateSettings({ dimImagesInDark: checked }); }}
        />
        <SwitchRow
          label="记住上次阅读位置"
          checked={settings.rememberReading !== false}
          onChange={(checked) => { void updateSettings({ rememberReading: checked }); }}
        />
        <SwitchRow
          label="列表独立卡片"
          checked={isCardMode}
          onChange={(checked) => { void updateSettings({ articleListStyle: checked ? "cards" : "lines" }); }}
        />
      </div>

      <div className="v2Group">
        <button
          type="button"
          className="v2Row"
          style={{ justifyContent: "center", color: "var(--accent)", fontWeight: 600 }}
          onClick={() => {
            resetSettings();
            toast.success("已恢复阅读默认值");
          }}
        >
          恢复阅读默认值
        </button>
      </div>
    </Sheet>
  );
}
