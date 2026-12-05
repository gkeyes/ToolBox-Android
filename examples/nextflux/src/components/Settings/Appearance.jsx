import { sidebarIconStyle as iconStyleOf } from "@/stores/settingsStore";
import {
  ItemWrapper,
  SelItem,
  SwitchItem,
  SliderItem,
} from "@/components/ui/settingItem.jsx";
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
  SquareRoundCorner,
  Shapes,
} from "lucide-react";
import Theme from "./components/Theme";
import { useSettingFields } from "./useSettingFields.jsx";

export default function Appearance() {
  const { settings, t, field } = useSettingFields();
  return (
    <>
      <Theme />
      <ItemWrapper title={t("settings.appearance.display")}>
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
