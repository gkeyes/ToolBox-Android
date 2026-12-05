import { useStore } from "@nanostores/react";
import { useTranslation } from "react-i18next";
import { settingsState } from "@/stores/settingsStore";
import SettingIcon from "@/components/ui/SettingIcon";

// Bind the displayed control to the same preference key it writes.
export function useSettingFields() {
  const settings = useStore(settingsState);
  const { t } = useTranslation();
  function field(name, label, Icon, variant = "default", value = settings[name]) {
    return {
      settingName: name,
      settingValue: value,
      label: t(label),
      icon: <SettingIcon variant={variant}><Icon /></SettingIcon>,
    };
  }
  return { settings, t, field };
}
