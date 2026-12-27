import { expect } from "@playwright/test";

// P2 inline actions are flat text with a 48px hit target (§3.2). "painted"
// now means visible ink (text or icon) rather than a filled pill.
export async function expectAction(button) {
  await expect(button).toBeVisible();
  const metrics = await button.evaluate(el => {
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return {
      painted: style.color !== "rgba(0, 0, 0, 0)" && style.visibility !== "hidden" &&
        style.opacity !== "0" && Boolean(el.textContent.trim() || el.querySelector("svg, img")),
      target: Math.min(el.offsetWidth, el.offsetHeight) >= 48,
      fits: el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1 && rect.width > 0,
      still: style.animationName === "none",
    };
  });
  expect(metrics).toEqual({ painted: true, target: true, fits: true, still: true });
}
