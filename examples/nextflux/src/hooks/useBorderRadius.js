import { selectSettings } from "@/lib/selectSettings.mjs";
import { useEffect } from 'react';
import { useStore } from '@nanostores/react';
import { settingsState } from '@/stores/settingsStore';

const viewSettings = selectSettings(settingsState, ["borderRadius"]);

export function useBorderRadius() {
  const { borderRadius } = useStore(viewSettings);

  useEffect(() => {
    document.documentElement.style.setProperty('--radius', `${borderRadius}rem`);
  }, [borderRadius]);
}
