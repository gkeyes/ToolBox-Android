import { expect } from "@playwright/test";

// Check the painted control as well as its hit box. A transparent button with
// just a text color must not pass, nor should a clipped or animated label.
export async function expectAction(button) {
  await expect(button).toBeVisible();
  const metrics = await button.evaluate(el => {
    const face = getComputedStyle(el, "::before");
    const rect = el.getBoundingClientRect();
    return {
      painted: face.content !== "none" && face.backgroundColor !== "rgba(0, 0, 0, 0)" &&
        parseFloat(face.height) >= 28 && parseFloat(face.borderTopLeftRadius) > 0,
      target: Math.min(el.offsetWidth, el.offsetHeight) >= 44,
      fits: el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1 && rect.width > 0,
      still: [face, getComputedStyle(el)].every(style => style.animationName === "none"),
    };
  });
  expect(metrics).toEqual({ painted: true, target: true, fits: true, still: true });
}
