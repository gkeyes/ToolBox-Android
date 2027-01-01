export function lightHaptic() {
  try {
    const host = typeof window !== "undefined" ? window.ToolBox : null;
    if (typeof host?.haptics?.impact === "function") {
      host.haptics.impact("light");
      return true;
    }
    if (typeof host?.haptic?.impact === "function") {
      host.haptic.impact("light");
      return true;
    }
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      return navigator.vibrate(8);
    }
  } catch {
    // Haptics are optional; never let an unsupported host break an action.
  }
  return false;
}
