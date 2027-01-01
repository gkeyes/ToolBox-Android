import { test, expect } from "@playwright/test";
import { installNativeBoundary } from "./fixtures/startup-native.js";
import { resolveArticleListStyle } from "../../src/lib/articleListStyle.mjs";
function windowClassForWidth(width) {
  if (width >= 840) return "expanded";
  if (width >= 600) return "medium";
  return "compact";
}
import {
  PRODUCTION_URL,
  THEMES,
  VIEWPORTS,
  VISUAL_AUTH,
  VISUAL_CACHE_ROOT,
  VISUAL_NOW,
  VISUAL_SETTINGS,
  installVisualNetwork,
  seedVisualData,
} from "./fixtures/visual.js";

// Static appearance baseline for the UI audit (P0-A). Every screen is captured
// at the three window classes × both themes. The production app is booted
// through the existing native boundary and seeded with fixed local data; no
// external request, real account or background sync is involved.
//
// These PNGs are a design-review gate, not a CI gate: the runner image has no
// CJK font installed, so the same page renders different glyphs there. Run
// them explicitly with `npm run test:visual` (NEXTFLUX_VISUAL=1); the regular
// browser suite skips them.
test.use({ timezoneId: "Asia/Shanghai", locale: "zh-CN" });
test.skip(
  process.env.NEXTFLUX_VISUAL !== "1",
  "Set NEXTFLUX_VISUAL=1 (npm run test:visual) to run the visual baseline",
);

// Small tolerances only absorb browser anti-aliasing. Large thresholds would
// hide the visual regressions this baseline is meant to catch.
const SHOT = {
  animations: "disabled",
  caret: "hide",
  maxDiffPixels: 24,
  threshold: 0.2,
};

const SETTINGS_TABS = [
  { id: "general", title: "常规" },
  { id: "appearance", title: "外观" },
  { id: "readability", title: "阅读" },
  { id: "ai", title: "AI" },
  { id: "backlog", title: "实验性功能" },
  { id: "speech", title: "语音朗读" },
  { id: "shortcuts", title: "快捷键" },
  { id: "about", title: "关于" },
];

const TODAY_TITLE = "海岸线城际延时运营，周六起每晚增开两班";
const READING_TITLE = "海岸线城际本周六起加开两班夜车，末班车延至 23:30";

async function settle(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await page.waitForTimeout(120);
}

// A drawer/menu slide lasts ~290ms. A click dispatched halfway through it can
// land on the moving target's old position (or on the sheet backdrop), which
// used to dismiss the settings sheet. Wait until the box stops moving.
async function waitForStable(locator) {
  let previous = null;
  await expect.poll(async () => {
    const box = await locator.boundingBox().catch(() => null);
    const next = box ? [box.x, box.y, box.width, box.height].map((value) => Math.round(value * 10)).join(",") : null;
    const stable = next !== null && next === previous;
    previous = next;
    return stable;
  }, { timeout: 5000, intervals: [80, 120, 120, 120] }).toBe(true);
}

async function setFrame(page, viewport, theme) {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.emulateMedia({ colorScheme: theme });
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  await settle(page);
}

// Below 1024px the sidebar is a drawer that is already closed on a fresh page.
// At 1300px it is the persistent desktop sidebar and defaults to open; for the
// content screenshots it is folded away so the Today/category split layout is
// the subject. The dedicated sidebar screenshot opens it again.
async function collapseDesktopSidebar(page, viewport) {
  if (viewport.width <= 1024) return;
  const desktop = page.locator(".sidebar-desktop");
  await expect(desktop).toHaveCount(1);
  if (await desktop.getAttribute("data-state") !== "collapsed") await page.keyboard.press("Control+b");
  await expect(desktop).toHaveAttribute("data-state", "collapsed");
}

async function openDesktopSidebar(page, viewport) {
  if (viewport.width <= 1024) return;
  const desktop = page.locator(".sidebar-desktop");
  if (await desktop.getAttribute("data-state") !== "expanded") await page.keyboard.press("Control+b");
  await expect(desktop).toHaveAttribute("data-state", "expanded");
}

async function bootApp(page, { settings = {}, seed = true } = {}) {
  await page.clock.setFixedTime(new Date(VISUAL_NOW));
  await page.setViewportSize({ width: VIEWPORTS[0].width, height: VIEWPORTS[0].height });
  await page.emulateMedia({ colorScheme: "light" });
  await installNativeBoundary(page, {
    auth: VISUAL_AUTH,
    settings: { ...VISUAL_SETTINGS, ...settings },
    cacheRoot: VISUAL_CACHE_ROOT,
  });
  await page.goto(`${PRODUCTION_URL}#/`);
  await expect(page.locator(".article-list-inline-tabs .tabs__list")).toBeVisible();
  await expect.poll(() => page.evaluate(async () => !(await import("/src/stores/syncStore.js")).isSyncing.get())).toBe(true);
  if (seed) await seedVisualData(page);
  await installVisualNetwork(page);
  await settle(page);
}

async function navigate(page, hash) {
  await page.evaluate((value) => {
    if (location.hash !== value) location.hash = value;
  }, hash);
}

async function setArticleStyle(page, style) {
  await page.evaluate(async (value) => {
    const { updateSettings } = await import("/src/stores/settingsStore.js");
    await updateSettings({ articleListStyle: value });
  }, style);
  const width = await page.evaluate(() => window.innerWidth);
  const resolved = resolveArticleListStyle(style, windowClassForWidth(width));
  await expect(page.locator(".nextflux-reader-list-pane")).toHaveAttribute("data-list-style", resolved);
}

async function waitForToday(page) {
  await expect(page.locator(".article-list-inline-tabs .tabs__list")).toBeVisible();
  await expect(page.locator(".article-list-inline-tabs [data-key='unread']")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".nf-today-counts")).toContainText("11 篇未读");
  await expect(page.locator('[data-article-id="9102"]')).toBeVisible();
  await expect(page.locator('[data-article-id="9102"]')).toContainText(TODAY_TITLE);
}

async function showToday(page, style) {
  await page.evaluate(async () => {
    const { filter } = await import("/src/stores/articlesStore.js");
    filter.set("unread");
  });
  await navigate(page, "#/today");
  await waitForToday(page);
  await setArticleStyle(page, style);
}

async function showCategory(page) {
  await page.evaluate(async () => {
    const { filter } = await import("/src/stores/articlesStore.js");
    filter.set("all");
  });
  await navigate(page, "#/category/7");
  await expect(page.locator(".nextflux-reader-list-pane")).toBeVisible();
  // The top rows are one read (9101) and one unread (9102) article, so the
  // list shows two different states without depending on the virtual window.
  await expect(page.locator('[data-article-id="9101"]')).toBeVisible();
  await expect(page.locator('[data-article-id="9102"]')).toContainText(TODAY_TITLE);
  await setArticleStyle(page, "lines");
}

async function showReading(page) {
  await page.evaluate(async () => {
    const { filter } = await import("/src/stores/articlesStore.js");
    filter.set("all");
  });
  await navigate(page, "#/category/7/article/9101");
  await expect(page.locator(".article-scroll-area .article-title")).toHaveText(READING_TITLE);
  await expect(page.locator(".article-scroll-area .article-body").first()).toHaveAttribute("data-reading-complete", "true");
  // Inline image and the video poster are local data URLs. Wait until they
  // have decoded so a screenshot cannot capture the loading placeholder.
  await expect.poll(() => page.locator(".article-scroll-area img").evaluateAll(
    (images) => images.filter((image) => image.complete && image.naturalWidth > 0).length,
  )).toBeGreaterThanOrEqual(2);
  await expect(page.locator(".article-scroll-area .article-video-card")).toHaveCount(1);
  await expect(page.locator('.article-body a[href^="https://example.invalid/coast-line/2026/06/13/late-night-trains"]')).toHaveCount(1);
}

async function closeSettings(page) {
  const dialog = page.locator('[role="dialog"]:has(.nf-set-stack)');
  if (await dialog.count() === 0) return;
  await dialog.locator('button[aria-label="关闭"]:visible').first().click();
  await expect(dialog).toHaveCount(0);
}

async function openSettings(page) {
  await page.evaluate(async () => {
    (await import("/src/stores/modalStore.js")).settingsModalOpen.set(true);
  });
  const dialog = page.locator('[role="dialog"]:has(.nf-set-stack)');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".nf-set-row").first()).toBeVisible();
  await waitForStable(dialog.locator(".nf-set-row").first());
  await settle(page);
}

async function selectSettingsTab(page, tab, viewport) {
  const dialog = page.locator('[role="dialog"]:has(.nf-set-stack)');
  if (viewport.width < 768) {
    // Compact layout starts on the menu; a tab's content replaces it and the
    // back button returns to the menu.
    const back = dialog.getByRole("button", { name: "返回", exact: true });
    if (await back.isVisible()) {
      await back.click();
      await expect(dialog.locator(".t-settings-slide")).toHaveAttribute("data-active", "menu");
    }
  }
  const row = dialog.locator('[data-page-id="menu"] .nf-set-row').filter({ hasText: tab.title });
  await expect(row).toBeVisible();
  await waitForStable(row);
  await row.click();
  const content = dialog.locator(`.nf-set-stack[data-settings-page="${tab.id}"]`);
  await expect(content).toBeVisible();
  await waitForStable(content);
  await settle(page);
}

const IMAGE_LIST_SCREENSHOT = (name, viewport, theme) => `${name}-${viewport.name}-${theme}.png`;

// ---------------------------------------------------------------------------
// login
// ---------------------------------------------------------------------------
test("login", async ({ page }) => {
  await page.clock.setFixedTime(new Date(VISUAL_NOW));
  await installNativeBoundary(page, {
    settings: VISUAL_SETTINGS,
    cacheRoot: VISUAL_CACHE_ROOT,
  });
  await page.goto(`${PRODUCTION_URL}#/login`);
  await expect(page.getByRole("heading", { name: "NextFlux" })).toBeVisible();
  await expect(page.getByRole("button", { name: "登 录", exact: true })).toBeVisible();
  for (const viewport of VIEWPORTS) {
    for (const theme of THEMES) {
      await setFrame(page, viewport, theme);
      await expect(page).toHaveScreenshot(IMAGE_LIST_SCREENSHOT("login", viewport, theme), SHOT);
    }
  }
});

// ---------------------------------------------------------------------------
// Today list, both styles
// ---------------------------------------------------------------------------
for (const style of ["cards", "lines"]) {
  test(`today-${style}`, async ({ page }) => {
    await bootApp(page);
    await showToday(page, style);
    for (const viewport of VIEWPORTS) {
      for (const theme of THEMES) {
        await setFrame(page, viewport, theme);
        await collapseDesktopSidebar(page, viewport);
        // The "cards" preference only applies to the compact window class;
        // medium and expanded always render the grouped lines list.
        await expect(page.locator(".nextflux-reader-list-pane")).toHaveAttribute(
          "data-list-style",
          resolveArticleListStyle(style, windowClassForWidth(viewport.width)),
        );
        await expect(page.locator('[data-article-id="9102"]')).toBeVisible();
        await settle(page);
        await expect(page).toHaveScreenshot(IMAGE_LIST_SCREENSHOT(`today-${style}`, viewport, theme), SHOT);
      }
    }
  });
}

// ---------------------------------------------------------------------------
// Category list
// ---------------------------------------------------------------------------
test("category", async ({ page }) => {
  await bootApp(page);
  await showCategory(page);
  for (const viewport of VIEWPORTS) {
    for (const theme of THEMES) {
      await setFrame(page, viewport, theme);
      await collapseDesktopSidebar(page, viewport);
      await expect(page.locator('[data-article-id="9101"]')).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(IMAGE_LIST_SCREENSHOT("category", viewport, theme), SHOT);
    }
  }
});

// ---------------------------------------------------------------------------
// Reader: image, video card and long link. The same reader's "more" sheet is
// captured as the Sheet screen.
// ---------------------------------------------------------------------------
test("reading", async ({ page }) => {
  await bootApp(page);
  await showReading(page);
  for (const viewport of VIEWPORTS) {
    for (const theme of THEMES) {
      await setFrame(page, viewport, theme);
      await collapseDesktopSidebar(page, viewport);
      await expect(page.locator(".article-scroll-area .article-title")).toHaveText(READING_TITLE);
      await settle(page);
      await expect(page).toHaveScreenshot(IMAGE_LIST_SCREENSHOT("reading", viewport, theme), SHOT);
    }
  }
});

test("sheet", async ({ page }) => {
  test.setTimeout(120_000);
  await bootApp(page);
  await showReading(page);
  for (const viewport of VIEWPORTS) {
    for (const theme of THEMES) {
      await setFrame(page, viewport, theme);
      await collapseDesktopSidebar(page, viewport);
      const more = page.locator('.action-buttons button[aria-label="更多"]:visible');
      await expect(more).toBeVisible();
      await more.click();
      const sheet = page.locator(".nextflux-mobile-sheet .reader-more-grid");
      await expect(sheet).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(IMAGE_LIST_SCREENSHOT("sheet", viewport, theme), SHOT);
      await page.keyboard.press("Escape");
      await expect(page.locator(".nextflux-mobile-sheet")).toHaveCount(0);
    }
  }
});

// ---------------------------------------------------------------------------
// Settings: every tab, one screenshot per tab × window class × theme.
// ---------------------------------------------------------------------------
test("settings", async ({ page }) => {
  test.setTimeout(180_000);
  await bootApp(page);
  await showToday(page, "lines");
  for (const viewport of VIEWPORTS) {
    for (const theme of THEMES) {
      await setFrame(page, viewport, theme);
      await collapseDesktopSidebar(page, viewport);
      await openSettings(page);
      for (const tab of SETTINGS_TABS) {
        await selectSettingsTab(page, tab, viewport);
        await expect(page).toHaveScreenshot(IMAGE_LIST_SCREENSHOT(`settings-${tab.id}`, viewport, theme), SHOT);
      }
      await closeSettings(page);
    }
  }
});

// ---------------------------------------------------------------------------
// Sidebar
// ---------------------------------------------------------------------------
test("sidebar", async ({ page }) => {
  await bootApp(page);
  await showToday(page, "lines");
  for (const viewport of VIEWPORTS) {
    for (const theme of THEMES) {
      await setFrame(page, viewport, theme);
      if (viewport.width <= 1024) {
        const panel = page.locator(".sidebar-mobile-panel");
        if (await panel.getAttribute("data-open") !== "true") {
          await page.locator('.article-list-header > [data-sidebar="trigger"]:visible').first().click();
        }
        await expect(panel).toHaveAttribute("data-open", "true");
        await expect(page.locator('a[href="#/today"]:visible').first()).toBeVisible();
      } else {
        await openDesktopSidebar(page, viewport);
        await expect(page.locator('a[href="#/today"]:visible').first()).toBeVisible();
      }
      await settle(page);
      await expect(page).toHaveScreenshot(IMAGE_LIST_SCREENSHOT("sidebar", viewport, theme), SHOT);
    }
  }
});

// ---------------------------------------------------------------------------
// Board: generated from the seeded unread articles through deterministic
// streamed provider replies. No provider is contacted.
// ---------------------------------------------------------------------------
test("board", async ({ page }) => {
  test.setTimeout(120_000);
  await bootApp(page, { settings: { aiContextWindow: "1000000" } });
  await page.evaluate(() => {
    const network = window.ToolBox.network;
    const streams = new Map();
    let calls = 0;
    const topics = (references) => {
      const parts = [references.slice(0, 3), references.slice(3, 6), references.slice(6, 9), references.slice(9, 11)];
      return [
        {
          title: "夜班车延后，换乘仍是难题", gist: "海岸线晚间加开两班，公交末班没有同步延后",
          summary: "海岸线城际周六起在晚间增加两个班次，末班车延后到 23:30。沿线的公交末班时间保持不变，夜间换乘仍要留出余量。",
          importance: 5, importanceReason: "影响当晚返程", category: "城市", signal: "breaking",
          keyPoints: ["末班车延至 23:30", "公交末班未同步", "南站二号站台发车"],
          articles: parts[0],
        },
        {
          title: "夜间票价与新展览", gist: "周末往返票降至 48 元，美术馆新展同期开幕",
          summary: "海岸线更新周末往返票价，城南美术馆用三十张底片拼出老街的夏天。两者都从这个周末开始。",
          importance: 4, category: "生活", signal: "watch",
          keyPoints: ["往返票 48 元", "三十张底片", "周末开始"],
          articles: parts[1],
        },
        {
          title: "书店把灯留到午夜", gist: "港口书店延长营业，夜读与骑行成为周末选项",
          summary: "港口书店把营业时间延长到午夜，绕湖绿道新增三个入口，夜读栏目也从末班车开始。",
          importance: 3, category: "阅读", signal: "trend",
          keyPoints: ["营业到午夜", "绿道三个新入口", "夜读栏目"],
          articles: parts[2],
        },
        {
          title: "电子纸与纸质书", gist: "一个月电子纸之后，纸质书仍被需要",
          summary: "读者记录了一个月电子纸阅读体验，批注与随身携带的取舍仍然存在。",
          importance: 2, category: "阅读", signal: "deep",
          articles: parts[3],
        },
      ].filter((topic) => topic.articles.length > 0);
    };
    network.openStream = async (payload) => {
      const body = JSON.parse(payload.body);
      const messages = body.messages || [];
      const userText = messages[1]?.content || "";
      const references = [...userText.matchAll(/^\[(\d+)\] /gm)].map((match) => Number(match[1]));
      const reply = JSON.stringify({ topics: topics(references) });
      const streamId = `visual-board-${++calls}`;
      streams.set(streamId, `data: ${JSON.stringify({ choices: [{ delta: { content: reply }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
      return { status: 200, streamId };
    };
    network.readStream = async (streamId) => ({
      data: new TextEncoder().encode(streams.get(streamId) || ""),
      done: true,
    });
    network.cancelStream = async (streamId) => { streams.delete(streamId); };
  });
  await navigate(page, "#/board");
  await expect(page.locator(".nf-board-page h1")).toHaveText("今日看板");
  await expect(page.locator(".nf-board-summary")).toContainText("分析 11 篇", { timeout: 20_000 });
  await expect(page.locator(".nf-board-card").first()).toBeVisible();
  for (const viewport of VIEWPORTS) {
    for (const theme of THEMES) {
      await setFrame(page, viewport, theme);
      await collapseDesktopSidebar(page, viewport);
      await expect(page.locator(".nf-board-summary")).toContainText("分析 11 篇");
      await settle(page);
      await expect(page).toHaveScreenshot(IMAGE_LIST_SCREENSHOT("board", viewport, theme), SHOT);
    }
  }
});

// ---------------------------------------------------------------------------
// Long-press context menu on an article card. Playwright has no touch hold, so
// the same contextmenu handler is invoked with the right mouse button.
// ---------------------------------------------------------------------------
test("article context menu", async ({ page }) => {
  await bootApp(page);
  await showToday(page, "cards");
  for (const viewport of VIEWPORTS) {
    for (const theme of THEMES) {
      await setFrame(page, viewport, theme);
      await collapseDesktopSidebar(page, viewport);
      const card = page.locator('[data-article-id="9102"]');
      // The list can keep a small scroll offset across the preceding viewport
      // and theme switches; the lifted card copy and menu follow it, so pin
      // the list to the top before opening the menu.
      await page.evaluate(() => {
        const target = document.querySelector('[data-article-id="9102"]');
        for (let el = target?.parentElement; el; el = el.parentElement) {
          if (el.scrollHeight > el.clientHeight + 1) {
            el.scrollTop = 0;
            break;
          }
        }
      });
      await waitForStable(card);
      await card.click({ button: "right" });
      const menu = page.locator(".nextflux-context-menu");
      await expect(menu).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(IMAGE_LIST_SCREENSHOT("article-menu", viewport, theme), SHOT);
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
    }
  }
});
