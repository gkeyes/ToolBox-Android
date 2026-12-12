// NextFlux declares ui.allowFullscreen. Hosts that shipped the embedded browser
// already had the custom-view handler, but did not expose the explicit flag yet.
export function supportsVideoFullscreen(host = globalThis.window?.ToolBox) {
  const flag = host?.runtime?.supportsFullscreen;
  return flag === true || (flag === undefined && typeof host?.browser?.openEmbedded === "function");
}

export function leaveVideoStage(stage, { restoreFocus = true } = {}) {
  if (!stage) return;
  const doc = stage.ownerDocument;
  const full = doc.fullscreenElement || doc.webkitFullscreenElement;
  if (full && stage.contains(full)) {
    const exit = doc.exitFullscreen || doc.webkitExitFullscreen;
    try { Promise.resolve(exit?.call(doc)).catch(() => {}); } catch { /* already exiting */ }
  }
  if (stage.hasAttribute("popover")) {
    if (stage.isConnected) stage.hidePopover?.();
    stage.removeAttribute("popover");
    if (restoreFocus && stage.isConnected) {
      stage.closest(".article-video-card")?.querySelector(".article-video-expand")?.focus({ preventScroll: true });
    }
  }
}

export async function expandVideoStage(stage) {
  const doc = stage.ownerDocument;
  const video = stage.querySelector("video");
  if (!video) return false;
  if (supportsVideoFullscreen() && doc.fullscreenEnabled !== false && stage.requestFullscreen) {
    try {
      await stage.requestFullscreen();
      return true;
    } catch { /* Some embedded WebViews reject even a user-initiated request. */ }
  }
  // A manual popover escapes reader transforms and clipping without moving or
  // remounting the player. The frame keeps its dimensions in the scroll flow.
  if (!stage.showPopover || !stage.isConnected || !stage.contains(video)) return false;
  stage.setAttribute("popover", "manual");
  try {
    stage.showPopover();
    video.focus({ preventScroll: true });
    return true;
  } catch {
    stage.removeAttribute("popover");
    return false;
  }
}
