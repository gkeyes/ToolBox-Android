import { useStore } from "@nanostores/react";
import {
  sidebarIconStyle as iconStyleOf,
  SIDEBAR_WIDTH_MIN,
  SIDEBAR_WIDTH_MAX,
  effectivePerformanceTier,
  updateSettings,
} from "@/stores/settingsStore";
import { hostPerformanceTier } from "@/toolbox/foreground.js";
import {
  ItemWrapper,
  MenuRow,
  SelItem,
  SwitchItem,
  SliderItem,
} from "@/components/ui/settingItem.jsx";
import { Dropdown, Label } from "@heroui/react";
import {
  CandyOff,
  Circle,
  CircleDashed,
  Clock,
  LayoutList,
  Rss,
  Square,
  MonitorCog,
  WrapText,
  LetterText,
  ALargeSmall,
  SquareArrowUp,
  PanelLeft,
  MoveHorizontal,
  SquareRoundCorner,
  Shapes,
  Zap,
} from "lucide-react";
import Theme from "./components/Theme";
import { useSettingFields } from "./useSettingFields.jsx";

export default function Appearance() {
  const { settings, t, field } = useSettingFields();
  const hostTier = useStore(hostPerformanceTier);
  const activeTier = useStore(effectivePerformanceTier);
  const perfField = field("performanceTier", "settings.appearance.performanceTier", Zap, "amber");
  const tierLabels = {
    follow: t("settings.appearance.performanceTierFollow"),
    full: t("settings.appearance.performanceTierFull"),
    frosted: t("settings.appearance.performanceTierFrosted"),
    light: t("settings.appearance.performanceTierLight"),
    extreme: t("settings.appearance.performanceTierExtreme"),
  };
  const tierDescriptions = {
    full: t("settings.appearance.performanceTierFullDesc"),
    frosted: t("settings.appearance.performanceTierFrostedDesc"),
    light: t("settings.appearance.performanceTierLightDesc"),
    extreme: t("settings.appearance.performanceTierExtremeDesc"),
  };
  const selectedTier = settings.performanceTier || "follow";
  const perfDescription = selectedTier === "follow"
    ? t("settings.appearance.performanceTierFollowing", { tier: tierLabels[hostTier] || tierLabels.full })
    : tierDescriptions[activeTier] || tierDescriptions.full;
  return (
    <>
      <Theme />
      <ItemWrapper title={t("settings.appearance.display")}>
        <MenuRow
          label={perfField.label}
          icon={perfField.icon}
          description={perfDescription}
          value={tierLabels[selectedTier] || tierLabels.follow}
          selectedKeys={new Set([selectedTier])}
          disallowEmptySelection
          onSelectionChange={(values) => {
            const next = values.currentKey;
            if (!next) return;
            void updateSettings({
              performanceTier: next,
              performanceMode: next === "light" || next === "extreme",
            });
          }}
        >
          {["follow", "full", "frosted", "light", "extreme"].map((value) => (
            <Dropdown.Item id={value} key={value} textValue={tierLabels[value]}>
              <Dropdown.ItemIndicator />
              <Label>{tierLabels[value]}</Label>
            </Dropdown.Item>
          ))}
        </MenuRow>
        <SelItem
          {...field("interfaceFontSize", "settings.appearance.interfaceDisplay", MonitorCog, "green")}
          options={[
            { value: "14", label: t("settings.appearance.moreSpace") },
            { value: "16", label: t("settings.appearance.normal") },
            { value: "18", label: t("settings.appearance.LargerText") },
          ]}
        />
        <SliderItem
          {...field("borderRadius", "settings.appearance.borderRadius", SquareRoundCorner, "purple")}
          max={0.5}
          min={0}
          step={0.1}
        />
      </ItemWrapper>
      <ItemWrapper title={t("settings.appearance.favicons")}>
        <SelItem
          {...field("feedIconShape", "settings.appearance.shape", settings.feedIconShape === "circle" ? Circle : Square, "blue")}
          options={[
            { value: "circle", label: t("settings.appearance.circle") },
            { value: "square", label: t("settings.appearance.square") },
          ]}
        />
        <SwitchItem
          {...field("useGrayIcon", "settings.appearance.grayscale", CircleDashed)}
        />
      </ItemWrapper>
      <ItemWrapper title={t("settings.appearance.sidebar")}>
        <SliderItem
          {...field("listWidthScale", "settings.appearance.listWidth", PanelLeft, "blue")}
          description={t("settings.appearance.listWidthDescription")}
          min={0.8}
          max={1.4}
          step={0.05}
          formatOptions={{ style: "percent" }}
        />
        <SliderItem
          {...field("sidebarWidth", "settings.appearance.sidebarWidth", MoveHorizontal, "blue")}
          description={t("settings.appearance.sidebarWidthHint")}
          min={SIDEBAR_WIDTH_MIN}
          max={SIDEBAR_WIDTH_MAX}
          step={0.5}
        />
        <SwitchItem
          {...field("floatingSidebar", "settings.appearance.floatingSidebar", PanelLeft)}
        />
        <SelItem
          {...field("sidebarIconStyle", "settings.appearance.sidebarIcons", Shapes, "default", iconStyleOf(settings.sidebarIconStyle))}
          options={[
            { value: "a", label: t("settings.appearance.sidebarIconsA") },
            { value: "b", label: t("settings.appearance.sidebarIconsB") },
            { value: "c", label: t("settings.appearance.sidebarIconsC") },
            { value: "classic", label: t("settings.appearance.sidebarIconsClassic") },
          ]}
        />
        <SliderItem
          {...field("feedFontScale", "settings.appearance.feedFontSize", ALargeSmall, "blue")}
          max={1.5}
          min={0.5}
          step={0.05}
          formatOptions={{ style: "percent" }}
        />
      </ItemWrapper>
      <ItemWrapper title={t("settings.appearance.articleList")}>
        <SwitchItem
          {...field("showIndicator", "settings.appearance.showIndicator", SquareArrowUp, "amber")}
        />
        <SliderItem
          {...field("listFontScale", "settings.appearance.listFontSize", ALargeSmall, "blue")}
          max={1.3}
          min={0.85}
          step={0.05}
          formatOptions={{ style: "percent" }}
        />
        <SliderItem
          {...field("titleLines", "settings.appearance.titleLines", LetterText, "green")}
          max={5}
          min={0}
          step={1}
        />
        <SliderItem
          {...field("textPreviewLines", "settings.appearance.textPreviewLines", WrapText, "green")}
          max={5}
          min={0}
          step={1}
        />
        <SelItem
          {...field("articleListStyle", "settings.appearance.listStyle", LayoutList, "green")}
          options={[
            { value: "auto", label: t("settings.appearance.listStyleAuto") },
            { value: "lines", label: t("settings.appearance.listStyleLines") },
            { value: "cards", label: t("settings.appearance.listStyleCards") },
          ]}
        />
        <SelItem
          {...field("cardImageSize", "settings.appearance.imagePreviews", LayoutList, "green")}
          options={[
            { value: "none", label: t("settings.appearance.none") },
            { value: "small", label: t("settings.appearance.small") },
            { value: "large", label: t("settings.appearance.large") },
          ]}
        />
        <SwitchItem
          {...field("showFavicon", "settings.appearance.showFavicon", Rss, "green")}
        />
        <SwitchItem
          {...field("showReadingTime", "settings.appearance.showReadingTime", Clock, "green")}
        />
      </ItemWrapper>

      <ItemWrapper title={t("settings.appearance.motion")}>
        <SwitchItem
          {...field("reduceMotion", "settings.appearance.reduceMotion", CandyOff, "cyan")}
        />
      </ItemWrapper>
    </>
  );
}
