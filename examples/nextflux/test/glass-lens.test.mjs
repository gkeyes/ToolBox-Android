import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = (path) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

// Every chrome surface painted with the glass filter takes the per-element
// edge lens first, with a frosted fallback when there is none.
test("glass chrome uses the edge lens with a frosted fallback", () => {
  const css = source("design/ios27.css");
  // P4: chrome glass lives in its component owners, not only the iOS layer.
  const glassCss = [
    css,
    source("design/lens-host.css"),
    source("components/ArticleView/ArticleView.css"),
    source("components/ArticleView/components/AISummary.css"),
  ].join("\n");
  const uses = glassCss.match(/backdrop-filter:[^;]*var\(--nf-glass-filter\)/g);
  assert.ok(uses.length >= 10, `only ${uses.length} glass filter uses`);
  for (const use of uses) assert.match(use, /var\(--ds-lens, blur\(12px\)\) var\(--nf-glass-filter\)/, use);
  assert.match(css, /--nf-glass-filter: blur\(2px\) saturate\(180%\) brightness\(1\.05\);/);
});

test("the app installs the lens", () => {
  assert.match(source("render.jsx"), /\ninstallLens\(\);\n/);
});

// Sheets, alerts, toasts and the link dialog are glass, not a solid ground.
// Toasts now belong to the toast component (menu glass tokens, no lens).
test("every sheet, alert and toast floats on glass", () => {
  const css = source("design/ios27.css");
  // P4: modal glass is a single ::before layer owned by sheet.css.
  const sheet = source("design/components/sheet.css");
  assert.match(sheet, /html \.nextflux-modal-surface \{\n  isolation: isolate;\n  background: transparent;/);
  assert.match(sheet, /html \.nextflux-modal-surface::before \{[\s\S]*?background: var\(--nf-menu\);[\s\S]*?backdrop-filter: blur\(16px\) saturate\(150%\);/);
  assert.doesNotMatch(css, /html \.nextflux-modal-surface \{ background: var\(--nf-sheet-bg\); \}/);
  assert.match(css, /html \.toolbox-link-dialog \{\n  background: var\(--nf-menu\);/);
  const toast = source("design/components/toast.css");
  assert.match(toast, /\.nf-title-filter-toast \{[\s\S]*?background: var\(--ds-glass-menu-bg\);/);
  assert.match(toast, /\[data-sonner-toast\]\.nextflux-toast \{[\s\S]*?background: var\(--ds-glass-menu-bg\);/);
  assert.match(source("components/ui/MobileSheet.jsx"), /"nextflux-modal-surface nextflux-mobile-sheet nextflux-floating-sheet p-0"/);
});

// P4: filled buttons are flat and press with scale only. The old grow +
// brightness + radial sheen system is retired, and the lens no longer targets
// filled buttons.
test("buttons press with scale only and stay flat", () => {
  const glass = source("design/glass-buttons.css");
  assert.doesNotMatch(glass, /--nf-press-grow|--nf-press-in|--nf-press-out/);
  assert.doesNotMatch(glass, /brightness\(1\.08\)|scale\(1\.0?45\)/);
  assert.doesNotMatch(glass, /--ds-press-scale:\s*1;/);
  const text = source("design/components/text-button.css");
  assert.match(text, /scale: var\(--ds-press-scale\);/);
  assert.match(text, /content: none;/);
  assert.match(source("design/tokens.css"), /--ds-press-scale: 0\.965;/);
  const lens = source("design/lens.js");
  assert.doesNotMatch(lens, /button--primary/);
  // Touch WebViews still receive data-nf-pressed for the pressed selectors.
  assert.match(lens, /export function installGlassPress/);
  assert.match(lens, /\["touchstart", start\]/);
  assert.match(source("render.jsx"), /\ninstallGlassPress\(\);\n/);
});
