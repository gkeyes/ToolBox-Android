import { authState } from "./authStore.js";
import { settingsState } from "./settingsStore.js";
import { runtimeForeground } from "../toolbox/foreground.js";
import { validPosition, capturePosition, targetPosition } from "../lib/readingPosition.mjs";

const key = "nextflux.reading-position.v1";
const storage = () => globalThis.window?.ToolBox?.storage;
const account = (auth) => auth?.userId ? JSON.stringify([auth.serverUrl, String(auth.userId)]) : "";
let pending = Promise.resolve();
let saveCurrent;
let generation = 0;
// Only offer a slot carried over from the last launch. Inserting a new row
// when the reader closes would move every list item under the user's finger.
let hadPrevious = false;

function write(value) {
  generation++;
  pending = pending.catch(() => {}).then(() => value ? storage()?.set(key, value) : storage()?.remove(key));
  void pending.catch(() => globalThis.dispatchEvent?.(new CustomEvent("nextflux:storage-error")));
}
export function clearReadingPosition() {
  hadPrevious = false;
  write(null);
}
export function flushReadingPosition() {
  saveCurrent?.();
  return pending;
}

authState.listen((next, prior) => {
  if (account(prior) && account(next) !== account(prior)) clearReadingPosition();
});
settingsState.listen((next, prior) => {
  if (next.rememberReading === false && prior?.rememberReading !== false) clearReadingPosition();
});

export function isCurrentPosition(saved) {
  return settingsState.get().rememberReading !== false && validPosition(saved, account(authState.get()));
}

export async function loadReadingPosition({ forRestore = false } = {}) {
  // The hadPrevious gate protects only the list resume offer (a same-session
  // slot must not insert a row under the user's finger); returning to a
  // just-read article in the reader always restores its own saved spot.
  if (!forRestore && generation && !hadPrevious) return null;
  if (!account(authState.get()) || settingsState.get().rememberReading === false) return null;
  const revision = generation;
  await pending;
  const saved = await storage()?.get(key);
  if (generation !== revision || !isCurrentPosition(saved)) return null;
  if (!forRestore) hadPrevious = true;
  return saved;
}

export function trackReadingPosition(area, root, id, saved) {
  const owner = account(authState.get());
  if (!area || !root || !owner || !storage() || settingsState.get().rememberReading === false) return;
  let timer;
  let lastScroll;
  let restoring = saved?.id === id && isCurrentPosition(saved);
  const save = () => {
    if (timer == null) return;
    clearTimeout(timer);
    timer = null;
    if (account(authState.get()) !== owner || settingsState.get().rememberReading === false) return;
    // React can detach a split pane before its layout cleanup runs. Detached
    // elements report zero dimensions, so retain the last observed range.
    const position = root.isConnected && area.clientHeight ? capturePosition(area, root) : lastScroll;
    if (position) write({ account: owner, id, ...position });
  };
  const schedule = () => {
    if (restoring || root.dataset.readingReady !== "true") return;
    clearTimeout(timer);
    const range = Math.max(0, area.scrollHeight - area.clientHeight);
    lastScroll = { top: Math.max(0, Math.min(range, area.scrollTop)), range };
    timer = setTimeout(save, 500);
  };
  // The first screen may only be a fraction of the final scroll range.
  // Never interrupt someone who starts scrolling before the worker finishes.
  const cancelRestore = () => { restoring = false; };
  const ready = () => {
    if (root.dataset.readingReady !== "true") return;
    if (restoring && root.dataset.readingComplete !== "true") return;
    observer.disconnect();
    if (restoring && isCurrentPosition(saved)) {
      area.dataset.readingRestoring = "true";
      area.scrollTo({ top: targetPosition(area, root, saved), behavior: "instant" });
      requestAnimationFrame(() => requestAnimationFrame(() => {
        delete area.dataset.readingRestoring;
      }));
    }
    restoring = false;
    schedule();
  };
  const observer = new MutationObserver(ready);
  observer.observe(root, { attributes: true, attributeFilter: ["data-reading-ready", "data-reading-complete"] });
  ready();
  area.addEventListener("scroll", schedule, { passive: true });
  const inputs = ["pointerdown", "wheel", "keydown"];
  for (const type of inputs) area.addEventListener(type, cancelRestore, { passive: true });
  saveCurrent = save;
  window.addEventListener("pagehide", save);
  const unlisten = runtimeForeground.listen(visible => { if (!visible) save(); });
  return () => {
    observer.disconnect();
    unlisten();
    window.removeEventListener("pagehide", save);
    area.removeEventListener("scroll", schedule);
    for (const type of inputs) area.removeEventListener(type, cancelRestore);
    if (saveCurrent === save) saveCurrent = null;
    save();
  };
}
