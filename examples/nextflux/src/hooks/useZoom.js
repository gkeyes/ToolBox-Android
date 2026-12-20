import { selectSettings } from "@/lib/selectSettings.mjs";
import { useEffect } from 'react';
import { useStore } from '@nanostores/react';
import { settingsState } from '@/stores/settingsStore';

const viewSettings = selectSettings(settingsState, ["interfaceFontSize"]);

export function useZoom() {
  const { interfaceFontSize } = useStore(viewSettings);

  useEffect(() => {
    document.documentElement.style.setProperty('--interface-font-size', `${interfaceFontSize}px`);

  }, [interfaceFontSize]);
}
