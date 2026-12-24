import { atom } from "nanostores";

export const runtimeForeground = atom(false);
export const runtimeClosing = atom(false);
export const hostPerformanceMode = atom(false);
export const hostPerformanceTier = atom("full");
