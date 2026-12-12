import { useEffect, Fragment } from "react";
import {
  BookOpen,
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignStartVertical,
  CaseSensitive,
  ListOrdered,
  Rows3,
  SquareCode,
  Type,
  UnfoldHorizontal,
  UnfoldVertical,
} from "lucide-react";
import {
  GroupItem,
  ItemWrapper,
  MenuRow,
  SliderItem,
  SwitchItem,
} from "@/components/ui/settingItem.jsx";
import { Button, Separator, Dropdown, Header, Label } from "@heroui/react";
import { resetSettings } from "@/stores/settingsStore.js";
import { useSettingFields } from "./useSettingFields.jsx";
import { getFontConfig, loadFont, getFontStatus, subscribeFontStatus, FONT_CATEGORIES, SYSTEM_FONTS } from "@/lib/fontLoader";
import { updateSettings } from "@/stores/settingsStore.js";
import { useState } from "react";

// 字体选择器组件
function FontSelector({ label, icon, settingName, settingValue }) {
  const [selected, setSelected] = useState(new Set([settingValue]));

  const [fontStatus, setFontStatus] = useState(() => getFontStatus(settingValue));
  useEffect(() => {
    setFontStatus(getFontStatus(settingValue));
    const unsubscribe = subscribeFontStatus((family, status) => {
      if (family === settingValue) setFontStatus(status);
    });
    loadFont(settingValue).catch(() => {});
    return unsubscribe;
  }, [settingValue]);

  // 同步选中状态
  useEffect(() => {
    setSelected(new Set([settingValue]));
  }, [settingValue]);

  const selectedFont = SYSTEM_FONTS.find((font) => font.value === settingValue) || getFontConfig(settingValue);

  const handleSelectionChange = (keys) => {
    const value = keys.currentKey;
    if (value) {
      setSelected(new Set([value]));
      updateSettings({ [settingName]: value });
    }
  };

  return (
    <>
      <MenuRow
        label={label}
        icon={icon}
        ariaLabel="Font selection"
        value={<>
          {selectedFont?.name ?? settingValue}
          <span className="ml-1.5 opacity-60" style={{ fontFamily: `${settingValue}, system-ui, sans-serif` }}>
            {selectedFont?.preview ?? "Aa"}
          </span>
        </>}
        selectedKeys={selected}
        onSelectionChange={handleSelectionChange}
        popoverClassName="max-h-[300px] overflow-y-auto"
      >
        <Dropdown.Section>
          <Header>System</Header>
          {SYSTEM_FONTS.map((font) => (
            <Dropdown.Item key={font.value} id={font.value} textValue={font.name}>
              <Dropdown.ItemIndicator />
              <Label>{font.name}</Label>
            </Dropdown.Item>
          ))}
        </Dropdown.Section>
        <Separator />
        {Object.entries(FONT_CATEGORIES).map(([categoryKey, category], index) => (
          <Fragment key={categoryKey}>
            <Dropdown.Section>
              <Header>{category.label}</Header>
              {category.fonts.map((font) => (
                <Dropdown.Item key={font.value} id={font.value} textValue={font.name}>
                  <Dropdown.ItemIndicator />
                  <Label style={{ fontFamily: `${font.value}, system-ui, sans-serif` }}>
                    {font.name}
                  </Label>
                </Dropdown.Item>
              ))}
            </Dropdown.Section>
            {index < Object.keys(FONT_CATEGORIES).length - 1 && <Separator />}
          </Fragment>
        ))}
      </MenuRow>
      <div aria-live="polite" className="nf-set-row-foot">
        {fontStatus.loading && "正在按阅读内容加载字体，暂用系统字体…"}
        {!fontStatus.loading && fontStatus.error && <>
          <span>{fontStatus.error}</span>
          <Button size="sm" variant="secondary" className="ml-2" onPress={() => { loadFont(settingValue).catch(() => {}); window.dispatchEvent(new Event("nextflux:retry-font")); }}>重试字体</Button>
        </>}
      </div>
    </>
  );
}

export default function Readability() {
  const { t, field } = useSettingFields();

  return (
    <>
      <ItemWrapper title={t("settings.readability.articleTitle")}>
        <GroupItem
          {...field("titleAlignType", "settings.readability.titleAlign", AlignStartVertical, "green")}
          options={[
            { value: "left", icon: <AlignLeft className="size-4" /> },
            { value: "center", icon: <AlignCenter className="size-4" /> },
          ]}
        />
        <SliderItem
          {...field("titleFontSize", "settings.readability.titleFontSize", CaseSensitive, "purple")}
          max={3.0}
          min={1.0}
          step={0.2}
        />
        <SliderItem
          {...field("articleTitleLines", "settings.readability.articleTitleLines", Rows3, "purple")}
          max={5}
          min={1}
          step={1}
        />
      </ItemWrapper>
      <ItemWrapper title={t("settings.readability.text")}>
        <SwitchItem
          {...field("rememberReading", "settings.readability.rememberReading", BookOpen, "green")}
        />
        <FontSelector
          {...field("fontFamily", "settings.readability.font", Type, "blue")}
        />
        <SwitchItem
          {...field("alignJustify", "settings.readability.textAlignJustify", AlignJustify, "green")}
        />
        <SliderItem
          {...field("lineHeight", "settings.readability.lineHeight", UnfoldVertical, "purple")}
          max={2.5}
          min={1.2}
          step={0.1}
        />
        <SliderItem
          {...field("fontSize", "settings.readability.fontSize", CaseSensitive, "purple")}
          max={24}
          min={14}
          step={2}
        />
        <SliderItem
          {...field("maxWidth", "settings.readability.maxWidth", UnfoldHorizontal, "purple")}
          max={80}
          min={50}
          step={5}
        />
      </ItemWrapper>
      <ItemWrapper title={t("settings.appearance.codeBlock")}>
        <SwitchItem
          {...field("showLineNumbers", "settings.appearance.showLineNumbers", ListOrdered)}
        />
        <SwitchItem
          {...field("forceDarkCodeTheme", "settings.appearance.forceDarkCodeTheme", SquareCode)}
        />
      </ItemWrapper>
      <Button
        fullWidth
        size="lg"
        variant="danger"
        onPress={resetSettings}
        className="shrink-0"
      >
        {t("settings.readability.reset")}
      </Button>
    </>
  );
}
