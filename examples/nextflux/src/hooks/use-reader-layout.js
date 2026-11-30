import { useSyncExternalStore } from "react";
import { READER_TWO_PANE_QUERY } from "@/reading/readerLayout.mjs";

let query;
const getQuery = () => query ??= window.matchMedia(READER_TWO_PANE_QUERY);
const isSinglePane = () => !getQuery().matches;
const subscribe = (onChange) => {
  const media = getQuery();
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
};

// Resizes within one layout do not re-render the reader or its virtual list.
// Dialog sizing and the optional source sidebar retain their own breakpoints.
export function useIsSinglePane() {
  return useSyncExternalStore(subscribe, isSinglePane);
}
