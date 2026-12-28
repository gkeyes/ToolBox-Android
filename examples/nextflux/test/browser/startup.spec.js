import { test, expect } from "@playwright/test";
import { expectAction } from "./inline-action.js";
import {
  AI_SECRET, PRODUCTION_URL, SPEECH_SECRET, STORED_CATEGORY_EXPANDED, STORED_SETTINGS,
  STORED_THEME, UPDATED_AI_SECRET, installNativeBoundary,
} from "./fixtures/startup-native.js";

test("production startup restores persisted settings and secure keys without writing", async ({ page }) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await installNativeBoundary(page);
  await page.goto(PRODUCTION_URL);
  await expect(page).toHaveURL(/#\/login$/);
  await expect(page.getByRole("heading", { name: "NextFlux" })).toBeVisible();
  await expect(page.getByRole("button", { name: "登 录" })).toBeVisible();
  await expect(page.locator(".toolbox-start-error")).toHaveCount(0);

  const restored = await page.evaluate(async () => {
    const [{ settingsState }, { getPreference }] = await Promise.all([
      import("/src/stores/settingsStore.js"),
      import("/src/toolbox/preferences.js"),
    ]);
    await window.__startupNative.flush();
    return {
      settings: settingsState.get(),
      preference: JSON.parse(getPreference("settings")),
      theme: JSON.parse(getPreference("theme")),
      categoryExpanded: JSON.parse(getPreference("categoryExpanded")),
      persistedPreferences: window.__startupNative.persistedPreferences(),
      reads: window.__startupNative.reads,
      writes: window.__startupNative.writes,
      network: window.__startupNative.network,
    };
  });
  expect(restored.preference).toMatchObject({
    ...STORED_SETTINGS,
    aiApiKey: AI_SECRET,
    speechApiKey: SPEECH_SECRET,
  });
  expect(restored.settings).toMatchObject({
    ...STORED_SETTINGS,
    aiApiKey: AI_SECRET,
    speechApiKey: SPEECH_SECRET,
  });
  expect(restored.theme).toEqual(STORED_THEME);
  expect(restored.categoryExpanded).toEqual(STORED_CATEGORY_EXPANDED);
  expect(JSON.parse(restored.persistedPreferences.settings)).toEqual(STORED_SETTINGS);
  expect(restored.persistedPreferences.settings).not.toContain(AI_SECRET);
  expect(restored.persistedPreferences.settings).not.toContain(SPEECH_SECRET);
  expect(restored.reads).toEqual(expect.arrayContaining([
    "storage.get:nextflux.preferences.v1",
    "secure.get:nextflux.ai-key.v1",
    "secure.get:nextflux.speech-key.v1",
    "secure.get:nextflux.auth",
  ]));
  expect(restored.writes).toEqual([]);
  expect(restored.network).toEqual([]);
  expect(pageErrors).toEqual([]);

  const updated = await page.evaluate(async ({ fontSize, aiApiKey }) => {
    const { settingsState, updateSettings } = await import("/src/stores/settingsStore.js");
    await updateSettings({ fontSize, aiApiKey });
    await window.__startupNative.flush();
    return {
      settings: settingsState.get(),
      persistedPreferences: window.__startupNative.persistedPreferences(),
      aiSecret: await window.ToolBox.storage.secure.get("nextflux.ai-key.v1"),
      speechSecret: await window.ToolBox.storage.secure.get("nextflux.speech-key.v1"),
      writes: window.__startupNative.writes,
      network: window.__startupNative.network,
    };
  }, { fontSize: 22, aiApiKey: UPDATED_AI_SECRET });
  expect(updated.settings).toMatchObject({
    ...STORED_SETTINGS,
    fontSize: 22,
    aiApiKey: UPDATED_AI_SECRET,
    speechApiKey: SPEECH_SECRET,
  });
  expect(updated.aiSecret).toBe(UPDATED_AI_SECRET);
  expect(updated.speechSecret).toBe(SPEECH_SECRET);
  expect(JSON.parse(updated.persistedPreferences.settings)).toEqual({ ...STORED_SETTINGS, fontSize: 22 });
  const ordinaryStorage = JSON.stringify(updated.persistedPreferences);
  expect(ordinaryStorage).not.toContain(AI_SECRET);
  expect(ordinaryStorage).not.toContain(UPDATED_AI_SECRET);
  expect(ordinaryStorage).not.toContain(SPEECH_SECRET);
  expect(updated.writes).toEqual([
    { operation: "secure.set", key: "nextflux.ai-key.v1" },
    {
      operation: "storage.set", key: "nextflux.preferences.v1",
      changedPreferenceKeys: ["settings"], changedSettingsFields: ["fontSize"], plainSecretLeak: false,
    },
  ]);
  expect(updated.network).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("returning to login and direct Today links start on unread", async ({ page }) => {
  const auth = { serverUrl: "https://miniflux.xiaochen.win", userId: 7, token: "test", authType: "token" };
  await installNativeBoundary(page, { auth, settings: { ...STORED_SETTINGS, syncInterval: "0" } });
  await page.goto(`${PRODUCTION_URL}#/`);
  await expect(page.locator(".article-list-inline-tabs")).toBeVisible();
  await page.evaluate(async () => (await import("/src/stores/articlesStore.js")).filter.set("all"));
  await page.evaluate(() => { location.hash = "#/login"; });
  await expect(page).toHaveURL(/#\/today$/);
  await expect(page.locator('.article-list-inline-tabs [data-key="unread"]')).toHaveAttribute("aria-selected", "true");

  await page.goto(`${PRODUCTION_URL}#/today`);
  await expect(page).toHaveURL(/#\/today$/);
  await expect(page.locator('.article-list-inline-tabs [data-key="unread"]')).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".article-list-scoped-tabs")).toHaveCount(0);
});

for (const contextWindow of ["auto", "1000000"]) {
  test(`context preference ${contextWindow} restores without writes and a deliberate change survives reload`, async ({ page }) => {
    await installNativeBoundary(page, { persistStorage: true, settings: { ...STORED_SETTINGS, aiContextWindow: contextWindow } });
    await page.goto(PRODUCTION_URL);
    await expect(page.getByRole("heading", { name: "NextFlux" })).toBeVisible();
    const restored = await page.evaluate(async () => {
      await window.__startupNative.flush();
      return { context: (await import("/src/stores/settingsStore.js")).settingsState.get().aiContextWindow, writes: window.__startupNative.writes };
    });
    expect(restored).toEqual({ context: contextWindow, writes: [] });
    const next = contextWindow === "auto" ? "1000000" : "auto";
    const updated = await page.evaluate(async (value) => {
      await (await import("/src/stores/settingsStore.js")).updateSettings({ aiContextWindow: value });
      await window.__startupNative.flush();
      return { stored: JSON.parse(window.__startupNative.persistedPreferences().settings), writes: window.__startupNative.writes };
    }, next);
    expect(updated.writes).toHaveLength(1);
    expect(updated.writes[0]).toMatchObject({ operation: "storage.set", changedSettingsFields: ["aiContextWindow"], plainSecretLeak: false });
    if (next === "auto") expect(updated.stored).not.toHaveProperty("aiContextWindow");
    else expect(updated.stored.aiContextWindow).toBe(next);
    await page.reload();
    await expect(page.getByRole("heading", { name: "NextFlux" })).toBeVisible();
    const reloaded = await page.evaluate(async () => {
      await window.__startupNative.flush();
      return { context: (await import("/src/stores/settingsStore.js")).settingsState.get().aiContextWindow, writes: window.__startupNative.writes };
    });
    expect(reloaded).toEqual({ context: next, writes: [] });
  });
}

test("secure-storage permission denial reports the denied permission, not device space", async ({ page }) => {
  await installNativeBoundary(page, { denySecure: true });
  await page.goto(PRODUCTION_URL);
  const startupError = page.locator(".toolbox-start-error");
  await expect(startupError).toBeVisible();
  const message = await startupError.locator("p").innerText();
  expect(message).toContain("安全存储");
  expect(message).not.toContain("设备剩余空间");
  expect(message).not.toContain("NATIVE_INTERNAL_DETAILS");
  const writes = await page.evaluate(() => window.__startupNative.writes);
  expect(writes).toEqual([]);
});

test("an internal error restoring authentication is identified without blaming permissions or space", async ({ page }) => {
  await installNativeBoundary(page, { failAuthRead: true });
  await page.goto(PRODUCTION_URL);
  const startupError = page.locator(".toolbox-start-error");
  await expect(startupError).toBeVisible();
  const message = await startupError.locator("p").innerText();
  expect(message).toContain("登录信息");
  expect(message).toContain("INTERNAL_ERROR");
  expect(message).not.toContain("权限");
  expect(message).not.toContain("设备剩余空间");
  expect(message).not.toContain("NATIVE_INTERNAL_DETAILS");
  const native = await page.evaluate(() => ({
    reads: window.__startupNative.reads,
    writes: window.__startupNative.writes,
  }));
  expect(native.reads).toContain("secure.get:nextflux.auth");
  expect(native.writes).toEqual([]);
});

// The list header floats three pieces (sidebar button, filter capsule, actions)
// over the list. On narrow screens, large display sizes or large text with a
// long unread count, the capsule must step down (or scroll) instead of
// running under them.
for (const [width, scale] of [[300, 1], [320, 1.3], [320, 2], [320, 3], [360, 1], [393, 1.5], [430, 1]]) {
  test(`list header pieces stay apart at ${width}px, text x${scale}`, async ({ page }) => {
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.setViewportSize({ width, height: 800 });
    await installNativeBoundary(page, {
      auth: {
        serverUrl: "https://miniflux.xiaochen.win", username: "layout-test-user", password: "", userId: 7,
        token: "fixed-synthetic-test-token", authType: "token",
      },
      settings: { ...STORED_SETTINGS, syncInterval: "0" },
      cacheRoot: {
        version: 3, revision: 1, account: { serverUrl: "https://miniflux.xiaochen.win", userId: "7" },
        transaction: null, lastSyncTime: null,
        tables: { articles: null, feeds: null, categories: null, feedIcons: null },
      },
    });
    await page.goto(`${PRODUCTION_URL}#/`);
    await expect(page.locator(".article-list-inline-tabs .tabs__list")).toBeVisible();
    await page.evaluate((scale) => {
      document.documentElement.style.fontSize = `${16 * scale}px`;
      for (const count of document.querySelectorAll(".article-tab-count")) count.textContent = "4262";
    }, scale);
    await expect(page.locator(".article-list-inline-tabs")).toHaveAttribute("data-fit", /^(full|compact|tight|small|minimal|bare)$/);
    await page.waitForTimeout(100);
    const layout = await page.evaluate(() => {
      const box = (selector) => {
        const rect = document.querySelector(selector).getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
      };
      const list = document.querySelector(".article-list-inline-tabs .tabs__list");
      return {
        trigger: box('.article-list-header > [data-sidebar="trigger"]'),
        list: box(".article-list-inline-tabs .tabs__list"),
        actions: box(".article-list-header .article-list-actions"),
        clipped: list.scrollWidth > list.clientWidth + 1,
        scrollable: getComputedStyle(list).overflowX === "auto",
        overflow: document.documentElement.scrollWidth > innerWidth + 1,
      };
    });
    const apart = (a, b) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
    expect(apart(layout.list, layout.trigger)).toBe(true);
    expect(apart(layout.list, layout.actions)).toBe(true);
    expect(layout.list.left).toBeGreaterThanOrEqual(0);
    expect(layout.list.right).toBeLessThanOrEqual(width);
    expect(layout.actions.right).toBeLessThanOrEqual(width);
    // Past the smallest density the capsule scrolls instead of hiding a tab.
    if (layout.clipped) expect(layout.scrollable).toBe(true);
    expect(layout.overflow).toBe(false);
    expect(pageErrors).toEqual([]);
  });
}

// The smart-view top bar is one row whichever tab is selected and however
// large the counts: sidebar, filter capsule, actions (NextFlux 1.15.2).
for (const [width, scale, count] of [[400, 1, "5,203"], [320, 1, "5,203"], [320, 1, "12,345"], [390, 1, "5,203"], [390, 1, "12,345"], [320, 1.3, "12,345"], [390, 1.5, "12,345"], [320, 2, "12,345"]]) {
  for (const tab of ["收藏", "未读"]) test(`top bar stays one row at ${width}px, text x${scale}, ${count}, ${tab} selected`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await installNativeBoundary(page, {
      auth: {
        serverUrl: "https://miniflux.xiaochen.win", username: "layout-test-user", password: "", userId: 7,
        token: "fixed-synthetic-test-token", authType: "token",
      },
      settings: { ...STORED_SETTINGS, syncInterval: "0" },
      cacheRoot: {
        version: 3, revision: 1, account: { serverUrl: "https://miniflux.xiaochen.win", userId: "7" },
        transaction: null, lastSyncTime: null,
        tables: { articles: null, feeds: null, categories: null, feedIcons: null },
      },
    });
    await page.goto(`${PRODUCTION_URL}#/`);
    await expect(page.locator(".article-list-inline-tabs .tabs__list")).toBeVisible();
    await page.locator(".article-list-inline-tabs .tabs__tab", { hasText: tab }).evaluate((el) => el.click());
    await page.evaluate(({ scale, count }) => {
      // Measured mid-press: a pressed tab and pill grow, which must not count
      // as the capsule being too wide (N5b).
      document.head.appendChild(Object.assign(document.createElement("style"), {
        textContent: ".article-list-inline-tabs .tabs__tab { transform: scale(1.04); } .article-list-inline-tabs .tabs__indicator { scale: 1.1; }",
      }));
      document.documentElement.style.fontSize = `${16 * scale}px`;
      for (const label of document.querySelectorAll(".article-list-inline-tabs .article-tab-label")) {
        const old = label.querySelector(".article-tab-count");
        const span = old || label.appendChild(Object.assign(document.createElement("span"), { className: "article-tab-count ds-tnum" }));
        span.textContent = count;
      }
    }, { scale, count });
    await page.waitForTimeout(150);
    const layout = await page.evaluate(() => {
      const box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
      const q = (selector) => box(document.querySelector(selector));
      const list = document.querySelector(".article-list-inline-tabs .tabs__list");
      return {
        trigger: q('.article-list-header > [data-sidebar="trigger"]'),
        list: q(".article-list-inline-tabs .tabs__list"),
        actions: q(".article-list-header .article-list-actions"),
        clipped: list.scrollWidth > list.clientWidth + 1,
        scrollable: getComputedStyle(list).overflowX === "auto",
        overflow: document.documentElement.scrollWidth > innerWidth + 1,
      };
    });
    if (scale === 1 && width >= 390) expect(await page.locator(".article-list-inline-tabs").getAttribute("data-fit")).not.toMatch(/minimal|bare/);
    await page.screenshot({ path: `test-results/topbar-${width}-${scale}-${count}-${tab}.png`, clip: { x: 0, y: 0, width, height: 120 } });
    const pieces = [layout.trigger, layout.list, layout.actions];
    // One row: every piece shares the trigger's band and they run left to right.
    const middle = (r) => (r.top + r.bottom) / 2;
    for (const piece of pieces) expect(Math.abs(middle(piece) - middle(layout.trigger))).toBeLessThan(2);
    for (let i = 1; i < pieces.length; i += 1) expect(pieces[i].left).toBeGreaterThanOrEqual(pieces[i - 1].right - 0.5);
    expect(layout.actions.right).toBeLessThanOrEqual(width);
    if (layout.clipped) expect(layout.scrollable).toBe(true);
    expect(layout.overflow).toBe(false);
  });
}

// 今日看板 is a page of its own, opened from the sidebar; the list's top bar
// has no board button and Back from the board returns to the list.
test("the board opens as its own page from the sidebar and Back returns to the list", async ({ page }) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.setViewportSize({ width: 390, height: 800 });
  await installNativeBoundary(page, {
    auth: {
      serverUrl: "https://miniflux.xiaochen.win", username: "layout-test-user", password: "", userId: 7,
      token: "fixed-synthetic-test-token", authType: "token",
    },
    settings: { ...STORED_SETTINGS, syncInterval: "0", aiApiKey: undefined },
    cacheRoot: {
      version: 3, revision: 1, account: { serverUrl: "https://miniflux.xiaochen.win", userId: "7" },
      transaction: null, lastSyncTime: null,
      tables: { articles: null, feeds: null, categories: null, feedIcons: null },
    },
  });
  await page.goto(`${PRODUCTION_URL}#/`);
  await expect(page.locator(".article-list-inline-tabs .tabs__list")).toBeVisible();
  await expect(page.locator(".article-list-header [aria-label='今日看板']")).toHaveCount(0);
  await page.locator('.article-list-header > [data-sidebar="trigger"]').evaluate((el) => el.click());
  const entry = page.locator('a[href="#/board"]');
  await expect(entry).toBeVisible();
  await entry.evaluate((el) => el.click());
  await expect.poll(() => page.evaluate(() => location.hash)).toBe("#/board");
  await expect(page.locator(".nf-board-page h1")).toHaveText("今日看板");
  // Content starts under the floating header, not behind it.
  const gap = await page.evaluate(() => {
    const head = document.querySelector(".nf-board-page .article-list-header-wrap").getBoundingClientRect();
    const first = document.querySelector(".nf-board-scroll > *").getBoundingClientRect();
    return first.top - head.bottom;
  });
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThan(40);
  const handled = await page.evaluate(() => {
    const event = new Event("toolboxback", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(handled).toBe(true);
  await expect.poll(() => page.evaluate(() => location.hash)).toBe("#/");
  expect(pageErrors).toEqual([]);
});

// Switching tabs reuses the mounted list instead of rebuilding it, an empty
// list draws no footer, and the glass keeps a live backdrop throughout scrolling.
test("tab switches keep the list mounted and scrolling keeps the glass refraction continuous", async ({ page }) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.setViewportSize({ width: 400, height: 870 });
  await installNativeBoundary(page, {
    auth: {
      serverUrl: "https://miniflux.xiaochen.win", username: "layout-test-user", password: "", userId: 7,
      token: "fixed-synthetic-test-token", authType: "token",
    },
    settings: { ...STORED_SETTINGS, syncInterval: "0" },
    cacheRoot: {
      version: 3, revision: 1, account: { serverUrl: "https://miniflux.xiaochen.win", userId: "7" },
      transaction: null, lastSyncTime: null,
      tables: { articles: null, feeds: null, categories: null, feedIcons: null },
    },
  });
  await page.goto(`${PRODUCTION_URL}#/`);
  await expect(page.locator(".article-list-content [data-virtuoso-scroller]")).toBeVisible();
  await page.evaluate(() => { window.__scroller = document.querySelector(".article-list-content [data-virtuoso-scroller]"); });
  const tabs = page.locator(".article-list-inline-tabs .tabs__tab");
  for (const index of [1, 0, 2]) {
    await tabs.nth(index).evaluate((el) => el.click());
    await expect(tabs.nth(index)).toHaveAttribute("aria-selected", "true");
    await expect(page.locator(".article-list-empty")).toBeVisible();
    expect(await page.evaluate(() => document.querySelector(".article-list-content [data-virtuoso-scroller]") === window.__scroller)).toBe(true);
    await expect(page.locator(".vlist-footer")).toHaveCount(0);
  }
  const glass = page.locator('.article-list-header > [data-sidebar="trigger"]');
  await expect.poll(() => glass.evaluate(el => el.style.getPropertyValue("--ds-lens"))).toMatch(/url/);
  // Put a striped, genuinely scrollable backdrop behind the production glass.
  // A frozen backdrop fails the first pixel comparison. A material swap at
  // touch release fails the second, even when the scroll offset stays fixed.
  await glass.evaluate(el => {
    const backdrop = document.createElement("div");
    backdrop.id = "lens-scroll-sample";
    backdrop.style.cssText = "position:absolute;inset:0;overflow:auto;scrollbar-width:none;pointer-events:none";
    const stripes = document.createElement("div");
    stripes.style.cssText = "height:600px;background:repeating-linear-gradient(30deg,#204c91 0 12px,#ffbc53 12px 24px)";
    backdrop.append(stripes);
    el.before(backdrop);
    el.style.zIndex = "1";
  });
  const first = await glass.screenshot();
  const backdrop = page.locator("#lens-scroll-sample");
  await backdrop.evaluate(async el => {
    const finger = new Touch({ identifier: 1, target: el });
    el.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [finger] }));
    el.scrollTop = 19;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  expect(await backdrop.evaluate(el => el.scrollTop)).toBe(19);
  const dragging = await glass.screenshot();
  expect(dragging.equals(first)).toBe(false);
  const hasLens = () => glass.evaluate(el => {
    const id = el.style.getPropertyValue("--ds-lens").match(/#([^ )]+)/)?.[1];
    return Boolean(id && document.getElementById(id)?.querySelector("feDisplacementMap"));
  });
  expect(await hasLens()).toBe(true);
  await backdrop.evaluate(el => el.dispatchEvent(new TouchEvent("touchend", { bubbles: true, touches: [] })));
  // Simulate the remaining scroll distance after the finger lifts.
  await backdrop.evaluate(async el => {
    el.scrollTop = 33;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  expect(await backdrop.evaluate(el => el.scrollTop)).toBe(33);
  const coasting = await glass.screenshot();
  expect(coasting.equals(dragging)).toBe(false);
  expect(await hasLens()).toBe(true);
  // Cover the former 180 ms idle switch without changing the background.
  await page.waitForTimeout(300);
  expect(await hasLens()).toBe(true);
  expect((await glass.screenshot()).equals(coasting)).toBe(true);
  expect(pageErrors).toEqual([]);
});

// The filter capsule is a plain tablist (1.19.1): arrow keys move the
// selection and focus, and the pill follows to the newly selected tab.
test("arrow keys move the filter tab and its pill", async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 870 });
  await installNativeBoundary(page, {
    auth: {
      serverUrl: "https://miniflux.xiaochen.win", username: "layout-test-user", password: "", userId: 7,
      token: "fixed-synthetic-test-token", authType: "token",
    },
    settings: { ...STORED_SETTINGS, syncInterval: "0" },
    cacheRoot: {
      version: 3, revision: 1, account: { serverUrl: "https://miniflux.xiaochen.win", userId: "7" },
      transaction: null, lastSyncTime: null,
      tables: { articles: null, feeds: null, categories: null, feedIcons: null },
    },
  });
  await page.goto(`${PRODUCTION_URL}#/`);
  const tabs = page.locator(".article-list-inline-tabs .tabs__tab");
  await expect(tabs).toHaveCount(3);
  await tabs.nth(1).evaluate((el) => el.click());
  await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
  await tabs.nth(1).focus();
  await page.keyboard.press("ArrowRight");
  await expect(tabs.nth(2)).toHaveAttribute("aria-selected", "true");
  await expect(tabs.nth(2)).toBeFocused();
  await expect(tabs.nth(2).locator(".tabs__indicator")).toHaveCount(1);
  await page.keyboard.press("ArrowRight");
  await expect(tabs.nth(0)).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".article-list-inline-tabs .tabs__indicator")).toHaveCount(1);
});

// A tap leaves no focus ring behind; a key press brings rings back.
test("a tapped control shows no focus ring until a key is pressed", async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 870 });
  await installNativeBoundary(page, {
    auth: {
      serverUrl: "https://miniflux.xiaochen.win", username: "layout-test-user", password: "", userId: 7,
      token: "fixed-synthetic-test-token", authType: "token",
    },
    settings: { ...STORED_SETTINGS, syncInterval: "0" },
    cacheRoot: {
      version: 3, revision: 1, account: { serverUrl: "https://miniflux.xiaochen.win", userId: "7" },
      transaction: null, lastSyncTime: null,
      tables: { articles: null, feeds: null, categories: null, feedIcons: null },
    },
  });
  await page.goto(`${PRODUCTION_URL}#/`);
  const trigger = page.locator('.article-list-header > [data-sidebar="trigger"]');
  await expect(trigger).toBeVisible();
  await page.keyboard.press("Shift");
  await trigger.focus();
  await page.evaluate(() => document.activeElement.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [] })));
  expect(await page.evaluate(() => document.documentElement.dataset.nfInput)).toBe("touch");
  await expect.poll(() => trigger.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe("solid");
  // HeroUI draws its ring as a box-shadow on tabs: none after a touch either.
  const tab = page.locator('.article-list-inline-tabs [role="tab"][aria-selected="true"]');
  await page.keyboard.press("Shift");
  await tab.focus();
  // Strongest colour in the element's box-shadow (0 when nothing shows).
  const ringAlpha = () => tab.evaluate((el) => Math.max(0, ...[...getComputedStyle(el).boxShadow.matchAll(/rgba?\(([^)]*)\)/g)]
    .map((match) => { const parts = match[1].split(",").map(Number); return parts.length > 3 ? parts[3] : 1; })));
  await expect.poll(ringAlpha).toBeGreaterThan(0.9);
  await page.evaluate(() => document.activeElement.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [] })));
  await expect.poll(ringAlpha).toBe(0);
  await page.keyboard.press("Shift");
  expect(await page.evaluate(() => document.documentElement.dataset.nfInput)).toBe("keyboard");
});

// On a narrow screen, all labels fit at 200%. Beyond that the selected
// tab must stay visible even when horizontal scrolling becomes necessary.
test("the selected tab stays in view and the capsule keeps its place across tabs", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await installNativeBoundary(page, {
    auth: {
      serverUrl: "https://miniflux.xiaochen.win", username: "layout-test-user", password: "", userId: 7,
      token: "fixed-synthetic-test-token", authType: "token",
    },
    settings: { ...STORED_SETTINGS, syncInterval: "0" },
    cacheRoot: {
      version: 3, revision: 1, account: { serverUrl: "https://miniflux.xiaochen.win", userId: "7" },
      transaction: null, lastSyncTime: null,
      tables: { articles: null, feeds: null, categories: null, feedIcons: null },
    },
  });
  await page.goto(`${PRODUCTION_URL}#/`);
  const list = page.locator(".article-list-inline-tabs .tabs__list");
  await expect(list).toBeVisible();
  await page.evaluate(() => { document.documentElement.style.fontSize = "32px"; });
  const tabs = page.locator(".article-list-inline-tabs .tabs__tab");
  // Verify the actual text, not only the hit boxes or overflow policy.
  const labelsFit = () => list.evaluate((root) => {
    const outer = root.getBoundingClientRect();
    // P3: a capsule too narrow for all three labels scrolls horizontally;
    // what must stay visible is the selected tab's label (the footer scrolls it in).
    const label = root.querySelector('.tabs__tab[data-selected="true"] .article-tab-label > span:first-child');
    if (!label) return false;
    const range = document.createRange();
    range.selectNodeContents(label);
    const text = range.getBoundingClientRect();
    return text.width > 0 && text.left >= outer.left + 2 && text.right <= outer.right - 2 &&
      text.top >= outer.top && text.bottom <= outer.bottom;
  });
  for (const index of [0, 1, 2]) {
    await tabs.nth(index).evaluate((el) => el.click());
    await expect(tabs.nth(index)).toHaveAttribute("aria-selected", "true");
    await expect.poll(labelsFit).toBe(true);
  }
  await page.evaluate(() => { document.documentElement.style.fontSize = "40px"; });
  for (const index of [2, 0, 2]) {
    await tabs.nth(index).evaluate((el) => el.click());
    await expect(tabs.nth(index)).toHaveAttribute("aria-selected", "true");
    await expect.poll(() => page.evaluate((index) => {
      const list = document.querySelector(".article-list-inline-tabs .tabs__list");
      const tab = list.querySelectorAll(".tabs__tab")[index];
      const a = list.getBoundingClientRect();
      const b = tab.getBoundingClientRect();
      return b.left >= a.left - 1 && b.right <= a.right + 1;
    }, index)).toBe(true);
  }

  await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
  await page.setViewportSize({ width: 400, height: 870 });
  const place = () => list.evaluate((el) => { const rect = el.getBoundingClientRect(); return [Math.round(rect.left * 10) / 10, Math.round(rect.width * 10) / 10]; });
  await tabs.nth(1).evaluate((el) => el.click());
  await page.waitForTimeout(300);
  const before = await place();
  for (const index of [2, 0, 1]) {
    await tabs.nth(index).evaluate((el) => el.click());
    await page.waitForTimeout(300);
    expect(await place()).toEqual(before);
  }
});

// Settings › Appearance › Sidebar icons switches the 未读 and 今日看板 tiles
// between A (default), B, C and the classic grey tile; the board tile shows
// a dot when a board is new and moves while one is written (NextFlux 1.18.0).
test("sidebar icon style switches the tiles and the board shows new and writing", async ({ page }) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.setViewportSize({ width: 390, height: 800 });
  await installNativeBoundary(page, {
    auth: {
      serverUrl: "https://miniflux.xiaochen.win", username: "layout-test-user", password: "", userId: 7,
      token: "fixed-synthetic-test-token", authType: "token",
    },
    settings: { ...STORED_SETTINGS, syncInterval: "0", aiApiKey: undefined, showUnreadByDefault: true },
    cacheRoot: {
      version: 3, revision: 1, account: { serverUrl: "https://miniflux.xiaochen.win", userId: "7" },
      transaction: null, lastSyncTime: null,
      tables: { articles: null, feeds: null, categories: null, feedIcons: null },
    },
  });
  await page.goto(`${PRODUCTION_URL}#/`);
  await expect(page.locator(".article-list-inline-tabs .tabs__list")).toBeVisible();
  await page.locator('.article-list-header > [data-sidebar="trigger"]').evaluate((el) => el.click());
  const boardTile = page.locator('a[href="#/board"] .sidebar-row-icon');
  await expect(boardTile).toBeVisible();
  const tiles = () => page.evaluate(() => [...document.querySelectorAll('[data-sidebar="menu-button"] .sidebar-row-icon')]
    .slice(0, 3).map((el) => {
      const style = getComputedStyle(el);
      const box = el.getBoundingClientRect();
      const svg = el.querySelector(":scope > svg");
      return { cls: el.className, kind: el.dataset.k || null, image: style.backgroundImage, color: style.color, glyph: svg ? getComputedStyle(svg).color : null, radius: style.borderRadius, w: box.width, h: box.height };
    }));
  const setStyle = (value) => page.evaluate(async (v) => {
    const { updateSettings } = await import("/src/stores/settingsStore.js");
    await updateSettings({ sidebarIconStyle: v });
  }, value);

  const sizes = {};
  const rows = {};
  for (const style of ["a", "b", "c", "classic"]) {
    if (style !== "a") await setStyle(style);
    await expect.poll(async () => (await tiles())[1].cls).toContain(style === "classic" ? "ds-icon-badge" : `nf-sb-${style}`);
    const [first, today, second] = await tiles();
    sizes[style] = [first.w, first.h, today.w, today.h, second.w, second.h];
    rows[style] = await page.evaluate(() => [...document.querySelectorAll('[data-sidebar="menu-button"]')].slice(0, 3).map((el) => el.getBoundingClientRect().height));
    if (style === "classic") {
      expect(second.cls).not.toContain("nf-sb");
      await expect(boardTile.locator(".nf-board-side-icon")).toHaveCount(1);
    } else {
      expect(first.kind).not.toBeNull();
      expect(today.kind).toBe("today");
      expect(today.image).toContain("gradient");
      expect(second.kind).toBe("board");
      // A and B are solid gradient tiles with white glyphs; C is tinted glass.
      expect(first.image).toContain("gradient");
      expect(second.image).toContain("gradient");
      if (style !== "c") expect(second.color).toBe("rgb(255, 255, 255)");
      else expect(second.color).not.toBe("rgb(255, 255, 255)");
      // The symbol takes the tile's colour (set C used to draw them white).
      expect(first.glyph).toBe(first.color);
      expect(second.glyph).toBe(second.color);
      if (style === "b") expect(second.radius).toBe("50%");
    }
  }
  // The three sets use the draft's 36px tile; 经典 keeps its 30px one. The
  // rows stay the same height either way.
  // Sizes come back fractional (29.999998 under load), so compare to 0.01px.
  for (const style of ["a", "b", "c"]) for (const size of sizes[style]) expect(size).toBeCloseTo(36, 2);
  for (const size of sizes.classic) expect(size).toBeCloseTo(30, 2);
  expect(new Set(Object.values(rows).map(String)).size).toBe(1);

  await setStyle("c");
  await page.evaluate(async () => {
    const { board } = await import("/src/toolbox/board/boardStore.js");
    board.set({ ...board.get(), unseen: true, updating: false });
  });
  await expect(boardTile).toHaveAttribute("data-state", "new");
  expect(await boardTile.evaluate((el) => getComputedStyle(el, "::after").content)).not.toBe("none");
  await page.evaluate(async () => {
    const { board } = await import("/src/toolbox/board/boardStore.js");
    board.set({ ...board.get(), updating: true });
  });
  await expect(boardTile).toHaveAttribute("data-state", "working");
  expect(await boardTile.evaluate((el) => getComputedStyle(el.querySelector(".nf-sb-wave")).animationName)).toContain("nf-sb-c-fill");
  // The moving parts animate whole elements, so no set lays the page out on
  // every frame (Chrome does for animated shapes inside an <svg>).
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const layouts = async () => (await cdp.send("Performance.getMetrics")).metrics.find((m) => m.name === "LayoutCount").value;
  for (const style of ["a", "b", "c"]) {
    await setStyle(style);
    await expect(boardTile).toHaveAttribute("data-state", "working");
    await page.waitForTimeout(300);
    const before = await layouts();
    // Headless Chrome draws no frames while the test only waits, so an
    // animation inside the <svg> would lay nothing out; drive a second of frames.
    await page.evaluate(() => new Promise((done) => {
      const end = performance.now() + 1000;
      const frame = () => (performance.now() < end ? requestAnimationFrame(frame) : done());
      requestAnimationFrame(frame);
    }));
    expect(await layouts() - before, `set ${style}`).toBeLessThan(6);
  }
  // Holds still while the phone sidebar is closed, and moves again once it opens.
  const wave = () => boardTile.evaluate((el) => getComputedStyle(el.querySelector(".nf-sb-wave"), "::before").animationPlayState);
  expect(await wave()).toBe("running");
  const panel = page.locator(".sidebar-mobile-panel");
  await panel.evaluate((el) => el.setAttribute("data-open", "false"));
  expect(await wave()).toBe("paused");
  await panel.evaluate((el) => el.setAttribute("data-open", "true"));
  expect(await wave()).toBe("running");
  // Another element marked collapsed (an accordion, a menu) leaves the tiles moving.
  await boardTile.evaluate((el) => {
    const host = document.createElement("div");
    host.setAttribute("data-state", "collapsed");
    host.className = "nf-test-collapsed";
    host.append(el.cloneNode(true));
    document.body.append(host);
  });
  expect(await page.locator(".nf-test-collapsed .nf-sb-wave").evaluate((el) => getComputedStyle(el, "::before").animationPlayState)).toBe("running");
  await page.evaluate(() => document.querySelector(".nf-test-collapsed").remove());
  // The real sidebar on a wider screen: folding it with Ctrl+B stops the tiles.
  await page.setViewportSize({ width: 1100, height: 800 });
  const desktop = page.locator(".sidebar-desktop");
  const desktopWave = () => desktop.locator('a[href="#/board"] .nf-sb-wave').evaluate((el) => getComputedStyle(el, "::before").animationPlayState);
  await expect(desktop).toHaveAttribute("data-state", "expanded");
  expect(await desktopWave()).toBe("running");
  await page.keyboard.press("Control+b");
  await expect(desktop).toHaveAttribute("data-state", "collapsed");
  expect(await desktopWave()).toBe("paused");
  await page.keyboard.press("Control+b");
  await expect(desktop).toHaveAttribute("data-state", "expanded");
  expect(await desktopWave()).toBe("running");
  expect(pageErrors).toEqual([]);
});

// A four- or five-digit unread count sits at the row's end; the row's label
// stops before it, even at 320px with text twice as large.
for (const [width, scale] of [[320, 2], [320, 1], [390, 1.3]]) test(`sidebar unread count stays clear of its label at ${width}px, text x${scale}`, async ({ page }) => {
  await page.setViewportSize({ width, height: 800 });
  await installNativeBoundary(page, {
    auth: {
      serverUrl: "https://miniflux.xiaochen.win", username: "layout-test-user", password: "", userId: 7,
      token: "fixed-synthetic-test-token", authType: "token",
    },
    settings: { ...STORED_SETTINGS, syncInterval: "0" },
    cacheRoot: {
      version: 3, revision: 1, account: { serverUrl: "https://miniflux.xiaochen.win", userId: "7" },
      transaction: null, lastSyncTime: null,
      tables: { articles: null, feeds: null, categories: null, feedIcons: null },
    },
  });
  await page.goto(`${PRODUCTION_URL}#/`);
  await expect(page.locator(".article-list-inline-tabs .tabs__list")).toBeVisible();
  await page.locator('.article-list-header > [data-sidebar="trigger"]').evaluate((el) => el.click());
  for (const count of [1234, 12345]) {
    await page.evaluate(async ([scale, count]) => {
      document.documentElement.style.fontSize = `${16 * scale}px`;
      const { unreadCounts } = await import("/src/stores/feedsStore.js");
      unreadCounts.set({ 1: count });
    }, [scale, count]);
    const item = page.locator('.sidebar-mobile-panel .nf-count-item:has(a[href="#/"])');
    await expect(item.locator('[data-sidebar="menu-badge"]')).toHaveText(String(count));
    const gap = await item.evaluate((el) => {
      const label = el.querySelector(".sidebar-row > span:last-child");
      const range = document.createRange();
      range.selectNodeContents(label);
      const text = range.getBoundingClientRect();
      const box = label.getBoundingClientRect();
      const badge = el.querySelector('[data-sidebar="menu-badge"]');
      const digits = document.createRange();
      digits.selectNodeContents(badge);
      return { label: Math.min(text.right, box.right), badge: digits.getBoundingClientRect().left };
    });
    expect(gap.label, `${count}`).toBeLessThanOrEqual(gap.badge - 4);
  }
});

// Settings › General: 查重方式 sits under 隐藏重复条目 and is offered only
// while that is on (NextFlux 1.19.0).
test("查重方式 picks title, URL or both, and hides with 隐藏重复条目 off", async ({ page }) => {
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.setViewportSize({ width: 393, height: 850 });
  await installNativeBoundary(page, {
    auth: {
      serverUrl: "https://miniflux.xiaochen.win", username: "layout-test-user", password: "", userId: 7,
      token: "fixed-synthetic-test-token", authType: "token",
    },
    settings: { ...STORED_SETTINGS, syncInterval: "0" },
    cacheRoot: {
      version: 3, revision: 1, account: { serverUrl: "https://miniflux.xiaochen.win", userId: "7" },
      transaction: null, lastSyncTime: null,
      tables: { articles: null, feeds: null, categories: null, feedIcons: null },
    },
  });
  await page.goto(`${PRODUCTION_URL}#/`);
  await expect(page.locator(".article-list-inline-tabs .tabs__list")).toBeVisible();
  await page.evaluate(async () => (await import("/src/stores/modalStore.js")).settingsModalOpen.set(true));
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /常规|General/ }).first().click();
  const row = dialog.getByRole("button", { name: /查重方式/ });
  await expect(row).toBeVisible();
  await expect(row).toContainText("同时");
  await row.click();
  await page.getByRole("menuitemradio", { name: "标题" }).or(page.getByRole("menuitem", { name: "标题" })).or(page.getByRole("option", { name: "标题" })).first().click();
  await expect(row).toContainText("标题");
  expect(await page.evaluate(async () => (await import("/src/stores/settingsStore.js")).settingsState.get().duplicateMatch)).toBe("title");
  await expect(dialog.getByText("标题完全相同的文章只显示第一条")).toBeVisible();
  await page.evaluate(async () => (await import("/src/stores/settingsStore.js")).updateSettings({ hideDuplicateArticles: false }));
  await expect(row).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

test("touch settings draft and search composition survive portrait and landscape rotation", async ({ page }) => {
  const portrait = { width: 390, height: 844 };
  const landscape = { width: 920, height: 420 };
  await page.setViewportSize(portrait);
  await installNativeBoundary(page, {
    auth: { serverUrl: "https://miniflux.xiaochen.win", username: "rotation", userId: 7, token: "fixture", authType: "token" },
    settings: { ...STORED_SETTINGS, syncInterval: "0" },
  });
  await page.goto(`${PRODUCTION_URL}#/`);
  await page.locator('[data-sidebar="trigger"]').first().tap();
  await page.locator(".sidebar-profile").tap();
  await page.getByRole("menuitem").filter({ hasText: "设置" }).tap();
  const dialog = page.locator(".nextflux-modal-surface[role=dialog]");
  // Keep the moving settings sheet on one frost layer without an SVG map.
  await expect(dialog.locator("nav.ds-stagger")).toHaveCount(0);
  await expect(dialog).toBeVisible();
  const checkGlass = () => dialog.evaluate(async el => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return {
      filter: getComputedStyle(el, "::before").backdropFilter,
      core: getComputedStyle(el, "::after").content,
      lens: el.style.getPropertyValue("--ds-lens"),
    };
  });
  const glass = await checkGlass();
  expect(glass.filter).toContain("blur(");
  expect(glass.filter).not.toContain("url(");
  expect(glass.core).toBe("none");
  expect(glass.lens).toBe("");
  await dialog.getByRole("button", { name: "AI", exact: true }).tap();
  const model = dialog.getByPlaceholder("gpt-4o-mini");
  await model.fill("draft-for-rotation");
  await page.setViewportSize(landscape);
  await expect(dialog.locator(".nf-set-rail")).toBeVisible();
  await expect(dialog.locator(".nf-set-pane .nf-set-large-title")).toHaveText("AI");
  await expect(model).toHaveValue("draft-for-rotation");
  await expect(model).toBeFocused();
  await page.setViewportSize(portrait);
  await expect(dialog.locator('[data-page-id="content"]')).not.toHaveAttribute("inert", "");
  await expect(model).toHaveValue("draft-for-rotation");
  await dialog.getByRole("button", { name: /返回|Back/ }).tap();
  await dialog.getByRole("button", { name: "AI", exact: true }).tap();
  await page.setViewportSize(landscape);
  await expect(dialog.locator(".nf-set-rail")).toBeVisible();
  await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);


  await page.locator(".article-list-header").getByRole("button", { name: "搜索", exact: true }).tap();
  const input = dialog.getByRole("textbox", { name: "搜索" });
  await dialog.getByRole("tab", { name: "订阅" }).tap();
  await expect.poll(checkGlass).toEqual(glass);
  await input.fill("旋转");
  await input.dispatchEvent("compositionstart");
  const originalInput = await input.elementHandle();
  // Some Android keyboards reduce only the visual viewport, leaving layout
  // coordinates and the landscape width unchanged.
  await page.evaluate(() => {
    Object.defineProperty(visualViewport, "height", { configurable: true, value: 220 });
    visualViewport.dispatchEvent(new Event("resize"));
  });
  await expect.poll(() => dialog.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(220);
  await expect(input).toBeInViewport();
  await page.evaluate(() => {
    delete visualViewport.height;
    visualViewport.dispatchEvent(new Event("resize"));
  });
  await page.setViewportSize(portrait);
  await expect(input).toHaveValue("旋转");
  expect(await input.evaluate((el, before) => el === before, originalInput)).toBe(true);
  await input.dispatchEvent("compositionend");
  await expect(dialog.getByRole("tab", { name: "订阅" })).toHaveAttribute("aria-selected", "true");
  await dialog.getByRole("button", { name: "关闭", exact: true }).tap();
  await expect(dialog).toHaveCount(0);
});

test("search recovers from query and pagination errors and returns to the selected article", async ({ page }) => {
  await installNativeBoundary(page, {
    auth: { serverUrl: "https://miniflux.xiaochen.win", username: "search-test", userId: 7, token: "test", authType: "token" },
    settings: { ...STORED_SETTINGS, syncInterval: "0" },
  });
  await page.route("**/src/db/storage.js*", async route => {
    const response = await route.fetch();
    const body = (await response.text()).replace("const result = await readArticleQueryPage(query.queryId, page);", `
      if (window.failSearchPage === page) {
        window.failSearchPage = null;
        throw new Error("synthetic search failure");
      }
      const result = await readArticleQueryPage(query.queryId, page);
    `);
    await route.fulfill({ response, body });
  });
  await page.goto(`${PRODUCTION_URL}#/`);
  await expect(page.locator(".nextflux-article-list-page")).toBeVisible();
  await page.evaluate(async () => {
    const db = await import("/src/db/storage.js");
    const syncedAt = "2026-01-01T00:00:00Z";
    const token = await db.prepareArticleSync({ syncedAt });
    const articles = Array.from({ length: 85 }, (_, index) => ({
      id: index + 1, feedId: 1, title: "测试文章 " + (index + 1), status: "unread", starred: 0,
      url: "https://example.test/" + index, content: "<p>正文</p>", enclosures: [{ url: "https://example.test/video.m3u8" }], published_at: syncedAt, changed_at: syncedAt,
    }));
    await db.stageArticleSync(token, articles);
    await db.commitArticleSync(token, { feeds: [{ id: 1, title: "测试订阅" }], categories: [] });
    (await import("/src/stores/modalStore.js")).searchDialogOpen.set(true);
  });
  const input = page.getByRole("textbox");
  await page.evaluate(() => { window.failSearchPage = 1; });
  await input.fill("测试文章");
  const retry = page.getByRole("button", { name: "重试", exact: true });
  await expectAction(retry);
  await expect(page.getByText("无相关结果")).toHaveCount(0);
  await retry.click();
  const rows = page.locator(".search-result-row");
  await expect(rows.first()).toBeVisible();
  await page.evaluate(() => { window.failSearchPage = 2; });
  const list = page.locator('[data-virtuoso-scroller="true"]').filter({ has: rows });
  await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect(retry).toBeVisible();
  await expect(rows.first()).toBeAttached();
  await retry.click();
  const count = () => page.evaluate(async () => (await import("/src/stores/searchStore.js")).searchResults.get().length);
  await expect.poll(count).toBe(80);
  // Wait for the retry anchor, then select the first article from page two.
  // A recycled last DOM row can change between reading its title and clicking.
  const [anchor, target] = await page.evaluate(async () =>
    (await import("/src/stores/searchStore.js")).searchResults.get().slice(39, 41));
  const selected = page.locator(".search-result-row.is-selected .ds-body");
  await expect(selected).toHaveText(anchor.title);
  await input.press("ArrowDown");
  await expect(selected).toHaveText(target.title);
  await selected.click();
  await expect(page).toHaveURL(new RegExp("/article/" + target.id + "$"));
  await expect(input).toBeHidden();
  await expect(page.getByRole("button", { name: "播放视频", exact: true })).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("toolboxback", { cancelable: true })));
  await expect(input).toHaveValue("测试文章");
  await expect(selected).toHaveText(target.title);
  await expect(page.locator(".search-result-row.is-selected")).toBeInViewport();
});

test("Chinese article search waits for composition, pages results, and replaces a previous query", async ({ page }) => {
  await installNativeBoundary(page, {
    auth: { serverUrl: "https://miniflux.xiaochen.win", username: "search-test", userId: 7, token: "test", authType: "token" },
    settings: { ...STORED_SETTINGS, syncInterval: "0" },
  });
  await page.goto(`${PRODUCTION_URL}#/`);
  await expect(page.locator(".nextflux-article-list-page")).toBeVisible();
  await page.evaluate(async () => {
    const db = await import("/src/db/storage.js");
    const syncedAt = "2026-01-01T00:00:00Z";
    const token = await db.prepareArticleSync({ syncedAt });
    const articles = Array.from({ length: 85 }, (_, index) => ({
      id: index + 1, feedId: 1, title: "测试文章 " + (index + 1), status: "unread", starred: 0,
      url: "https://example.test/" + index, content: "<p>正文</p>", published_at: syncedAt, changed_at: syncedAt,
    }));
    await db.stageArticleSync(token, articles);
    await db.commitArticleSync(token, { feeds: [{ id: 1, title: "测试订阅" }], categories: [] });
    (await import("/src/stores/modalStore.js")).searchDialogOpen.set(true);
  });
  const input = page.getByRole("textbox");
  await input.dispatchEvent("compositionstart");
  await input.fill("测试文章");
  await expect(page.locator(".search-result-row")).toHaveCount(0);
  await input.dispatchEvent("compositionend");
  await expect(page.locator(".search-result-row").first()).toBeVisible();
  const count = () => page.evaluate(async () => (await import("/src/stores/searchStore.js")).searchResults.get().length);
  await expect.poll(count).toBe(40);
  const list = page.locator('[data-virtuoso-scroller="true"]').filter({ has: page.locator(".search-result-row") });
  for (const size of [80, 85]) {
    await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await expect.poll(count).toBe(size);
  }
  await input.fill("测试文章 85");
  await expect.poll(count).toBe(1);
  await expect(page.locator(".search-result-row")).toContainText("测试文章 85");
  await input.dispatchEvent("compositionstart");
  const openSearch = value => page.evaluate(async open => {
    (await import("/src/stores/modalStore.js")).searchDialogOpen.set(open);
  }, value);
  await openSearch(false);
  await expect(input).toBeHidden();
  await openSearch(true);
  await input.fill("测试文章 84");
  await expect(page.locator(".search-result-row")).toHaveText(/测试文章 84/);
  await page.setViewportSize({ width: 320, height: 844 });
  await page.evaluate(async () => {
    document.documentElement.style.fontSize = "24px";
    (await import("/src/stores/feedsStore.js")).feeds.set([{ id: 1, title: "测试文章订阅" }]);
  });
  await input.fill("测试文章");
  await expect.poll(count).toBe(40);
  await expect(page.locator(".search-result-row").first()).toContainText("测试文章订阅");
  expect((await page.locator(".search-result-row .ds-body").first().boundingBox()).width).toBeGreaterThan(150);
  const tabs = page.locator(".search-scope [role=tab]");
  await expect(tabs).toHaveCount(2);
  expect(await tabs.evaluateAll(nodes => nodes.every(node => node.offsetHeight >= 44))).toBe(true);
  await input.press("ArrowDown");
  await expect(page.locator(".search-result-row").nth(1)).toHaveClass(/is-selected/);
  await tabs.filter({ hasText: "订阅" }).click();
  await expect(page.locator(".search-result-row.is-selected")).toHaveText("测试文章订阅");
  await input.press("Enter");
  await expect(page).toHaveURL(/#\/feed\/1$/);
});

test("full text starts after an article switch and stopped requests cannot replace a newer result", async ({ page }) => {
  await installNativeBoundary(page, {
    auth: { userId: 7, serverUrl: "https://miniflux.xiaochen.win", token: "fixed-synthetic-test-token", authType: "token" },
    settings: { ...STORED_SETTINGS, syncInterval: "0" },
    cacheRoot: { version: 3, revision: 1, account: { serverUrl: "https://miniflux.xiaochen.win", userId: "7" },
      transaction: null, lastSyncTime: null, tables: { articles: null, feeds: null, categories: null, feedIcons: null } },
  });
  await page.goto(`${PRODUCTION_URL}#/`);
  await expect(page.locator(".article-list-header")).toBeVisible();

  const result = await page.evaluate(async () => {
    const [{ activeArticle, fullTextLoadingId }, { handleToggleContent }] = await Promise.all([
      import("/src/stores/articlesStore.js"),
      import("/src/handlers/articleHandlers.js"),
    ]);
    const requests = [];
    window.ToolBox.network.request = ({ url }) => new Promise((resolve, reject) => requests.push({ url, resolve, reject }));
    const open = (id) => activeArticle.set({
      id, url: `https://source.example.invalid/article/${id}`,
      originalContent: `<p>RSS ${id}</p>`, content: `<p>RSS ${id}</p>`,
    });
    const toggle = () => handleToggleContent(activeArticle.get());
    const complete = (pair, text) => {
      for (const request of pair) {
        if (text && request.url.endsWith("/fetch-content")) {
          request.resolve({ status: 200, body: JSON.stringify({ content: `<p>${text}</p>` }), headers: {} });
        } else {
          request.reject(Object.assign(new Error("Fixture request failed"), { code: "NETWORK_TIMEOUT" }));
        }
      }
    };

    open(1);
    const fetchA = toggle();
    const first = requests.splice(0);
    open(2);
    const fetchB = toggle();
    const second = requests.splice(0);
    complete(first, null);
    await fetchA;
    const afterFirstFailure = { id: fullTextLoadingId.get(), content: activeArticle.get().content };

    await toggle(); // Stop waiting for B and keep its RSS.
    const afterStop = { id: fullTextLoadingId.get(), content: activeArticle.get().content };
    const retryB = toggle();
    const retry = requests.splice(0);
    complete(second, "Stale full text");
    await fetchB;
    const afterOldSuccess = { id: fullTextLoadingId.get(), content: activeArticle.get().content };

    complete(retry, "Latest full text");
    await retryB;
    const finished = { id: fullTextLoadingId.get(), content: activeArticle.get().content };
    await toggle(); // The same control returns to RSS after a success.
    return {
      calls: [first.length, second.length, retry.length],
      afterFirstFailure, afterStop, afterOldSuccess, finished,
      rssRestored: activeArticle.get().content,
    };
  });
  expect(result).toEqual({
    calls: [2, 2, 2],
    afterFirstFailure: { id: 2, content: "<p>RSS 2</p>" },
    afterStop: { id: null, content: "<p>RSS 2</p>" },
    afterOldSuccess: { id: 2, content: "<p>RSS 2</p>" },
    finished: { id: null, content: "<p>Latest full text</p>" },
    rssRestored: "<p>RSS 2</p>",
  });
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
});

for (const mode of ["token", "basic"]) {
  test(`landscape login submit is reachable by touch with ${mode} authentication`, async ({ page }) => {
    await page.setViewportSize({ width: 920, height: 420 });
    await installNativeBoundary(page);
    await page.goto(PRODUCTION_URL);
    const form = page.locator(".nf-auth");
    const submit = form.locator("button[type=submit]");
    await expect(submit).toBeAttached();
    if (mode === "basic") {
      await page.getByRole("tab", { name: "用户名和密码" }).tap();
      // Android WebView may resize just the visual viewport when its IME opens.
      await page.evaluate(() => {
        Object.defineProperty(visualViewport, "height", { configurable: true, value: 270 });
        visualViewport.dispatchEvent(new Event("resize"));
      });
      await expect(form).toHaveCSS("height", "270px");
    }

    const cdp = await page.context().newCDPSession(page);
    const height = (await form.boundingBox()).height;
    const x = 470;
    const inReach = () => submit.evaluate((button) => {
      const rect = button.getBoundingClientRect();
      return rect.bottom <= visualViewport.height && rect.top >= 0
        && button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    });
    for (let drag = 0; drag < 5 && !await inReach(); drag++) {
      const y = height - 20;
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      for (let step = 1; step <= 8; step++) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y - (height - 60) * step / 8 }] });
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    }
    await expect.poll(inReach).toBe(true);
    // Let the touch-scroll gesture settle before tapping the submit button.
    await page.waitForTimeout(150);
    const box = await submit.boundingBox();
    await submit.evaluate((button) => button.addEventListener("click", () => { window.__loginSubmitTapped = true; }, { once: true }));
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await expect.poll(() => page.evaluate(() => window.__loginSubmitTapped)).toBe(true);
  });
}

for (const [layout, width, height] of [["outer portrait", 393, 852], ["inner portrait", 696, 900], ["landscape", 740, 360]]) {
  test(`a closed source drawer leaves focus on visible controls in touch ${layout}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await installNativeBoundary(page, {
      auth: { userId: 7, serverUrl: "https://miniflux.xiaochen.win", token: "fixture-token", authType: "token" },
      settings: { ...STORED_SETTINGS, syncInterval: "0" },
    });
    await page.goto(`${PRODUCTION_URL}#/`);
    const toggle = page.locator('[data-sidebar="trigger"]');
    const drawer = page.locator(".sidebar-mobile-panel");
    await expect(drawer).toHaveAttribute("inert", "");
    await expect(page.locator(".article-list-header")).toBeVisible();
    expect((await page.locator(".main-content").boundingBox()).width).toBe(width);
    const list = await page.locator(".nextflux-article-list-page").boundingBox();
    if (width < 600) {
      expect(list.width).toBe(width);
    } else {
      const reader = await page.locator(".nextflux-article-page").boundingBox();
      expect(list.width).toBeGreaterThanOrEqual(248);
      expect(reader.width).toBeGreaterThanOrEqual(320);
      expect(reader.x).toBeCloseTo(list.x + list.width, 0);
      expect(reader.x + reader.width).toBeCloseTo(width, 0);
    }
    await page.keyboard.press("Tab");
    expect(await drawer.evaluate((panel) => panel.contains(document.activeElement))).toBe(false);
    await toggle.tap();
    await expect(drawer).toBeFocused();
    await page.keyboard.press("Tab");
    expect(await drawer.evaluate((panel) => panel.contains(document.activeElement))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveAttribute("inert", "");
    await expect(toggle).toBeFocused();
  });
}

test("large text keeps subscription actions, long categories and theme controls usable", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await installNativeBoundary(page, {
    auth: { serverUrl: "https://miniflux.xiaochen.win", userId: 7, token: "fixture", authType: "token" },
    settings: { ...STORED_SETTINGS, syncInterval: "0" },
  });
  await page.goto(`${PRODUCTION_URL}#/`);
  await page.locator('[data-sidebar="trigger"]').first().tap();
  await page.getByRole("button", { name: "添加订阅" }).tap();
  const menu = page.getByRole("menuitem");
  await expect(menu).toHaveCount(3);
  expect(await menu.evaluateAll(items => items.every(item => item.offsetHeight >= 44))).toBe(true);
  await page.evaluate(async () => {
    const { feeds, categories } = await import("/src/stores/feedsStore.js");
    categories.set([{ id: 5, title: "行业资讯 / 国际经济与金融动态跟踪（精选长名称测试）" }, { id: 6, title: "空分类" }]);
    feeds.set([{ id: 1, title: "订阅", categoryId: 5 }]);
  });
  await menu.filter({ hasText: "新增分类" }).tap();
  const list = page.locator(".nf-category-list");
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await page.evaluate(() => { document.documentElement.style.fontSize = "24px"; });
  expect(await list.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth)).toBe(true);
  await expect(list.getByRole("button")).toHaveCount(1);
  await list.getByRole("button", { name: "删除 空分类" }).tap();
  const alert = page.getByRole("alertdialog");
  await expect(alert).toContainText("空分类");
  await alert.getByRole("button", { name: "取消" }).tap();
  await expect(alert).toHaveCount(0);
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await page.getByRole("button", { name: "取消" }).tap();
  await expect(list).toHaveCount(0);
  await page.evaluate(async () => (await import("/src/stores/modalStore.js")).settingsModalOpen.set(true));
  await page.getByRole("button", { name: "外观" }).tap();
  const title = page.getByText("主题模式", { exact: true });
  await expect(title).toBeVisible();
  expect(await title.evaluate(el => el.offsetHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1)).toBe(true);
  const modes = page.locator(".nf-segmented [role=tab]").first();
  expect((await modes.boundingBox()).height).toBeGreaterThanOrEqual(44);
});

for (const mode of ["add", "edit"]) {
  test(mode + " feed submits its category and advanced rules through the native network", async ({ page }) => {
    await installNativeBoundary(page, {
      auth: { serverUrl: "https://miniflux.xiaochen.win", userId: 7, token: "fixture", authType: "token" },
      settings: { ...STORED_SETTINGS, syncInterval: "0" },
    });
    await page.goto(`${PRODUCTION_URL}#/`);
    await expect(page.locator(".nextflux-article-list-page")).toBeVisible();
    await expect(page.locator("#splash-screen")).toHaveCount(0);
    await page.evaluate(async (mode) => {
      const { feeds, categories } = await import("/src/stores/feedsStore.js");
      const modals = await import("/src/stores/modalStore.js");
      categories.set([{ id: 5, title: "Fixture category" }, { id: 6, title: "长分类名称".repeat(12) }]);
      const url = "https://example.test/feed.xml";
      const rules = { scraper_rules: ".old", keeplist_rules: "", blocklist_rules: "", rewrite_rules: "" };
      feeds.set([{ id: 12, title: "Fixture", url, categoryId: 5, crawler: false, hide_globally: false, ...rules }]);
      const original = window.ToolBox.network.request;
      window.ToolBox.network.request = async (request) => {
        const path = new URL(request.url).pathname;
        if (path === "/v1/discover") return { status: 200, body: JSON.stringify([{ title: "Fixture", url }]) };
        if ((path === "/v1/feeds" && request.method === "POST") || (path === "/v1/feeds/12" && request.method === "PUT")) {
          window.__submittedFeed = JSON.parse(request.body);
          return { status: 200, body: '{"feed_id":12}' };
        }
        return original(request);
      };
      if (mode === "add") modals.addFeedModalOpen.set(true);
      else {
        modals.currentFeedId.set(12);
        modals.editFeedModalOpen.set(true);
      }
    }, mode);
    const dialog = page.getByRole("dialog");
    if (mode === "add") {
      await dialog.getByRole("button", { name: /类型/ }).click();
      await expect(page.locator('.nf-feed-picker [aria-selected="true"] .list-box-item__indicator')).toBeVisible();
      await page.keyboard.press("Escape");
      await dialog.getByRole("textbox").fill("https://example.test");
      await dialog.getByRole("button", { name: "搜索" }).click();
      await dialog.getByRole("button", { name: /分类/ }).click();
      const options = page.getByRole("option");
      await expect(options).toHaveCount(2);
      expect(await options.evaluateAll(nodes => nodes.every(node => node.offsetHeight >= 44 &&
        node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().right <= innerWidth))).toBe(true);
      await page.getByRole("option", { name: "Fixture category" }).click();
    }
    await dialog.getByRole("button", { name: "高级选项" }).click();
    const input = (name) => dialog.locator('[name="' + name + '"]');
    await expect(input("scraper_rules")).toHaveValue(mode === "edit" ? ".old" : "");
    const rules = { scraper_rules: ".article", keeplist_rules: "keep", blocklist_rules: "block", rewrite_rules: "rule1\nrule2" };
    for (const [name, value] of Object.entries(rules)) await input(name).fill(value);
    await dialog.getByText("抓取原始内容", { exact: true }).click();
    const hide = dialog.getByText("隐藏订阅", { exact: true });
    if (mode === "edit") await hide.click();
    else await expect(hide).toHaveCount(0);
    await page.locator('button[form="' + mode + '-feed-form"]').click();
    const expected = mode === "edit" ? { title: "Fixture", hide_globally: true } : { feed_url: "https://example.test/feed.xml" };
    await expect.poll(() => page.evaluate(() => window.__submittedFeed)).toEqual({ ...expected, category_id: 5, crawler: true, ...rules });
  });
}

for (const scope of ["all", "category"]) {
  test(`mark all read in ${scope} follows hidden-subscription visibility on the server and in the cache`, async ({ page }) => {
    const auth = { serverUrl: "https://miniflux.xiaochen.win", userId: 7, token: "test", authType: "token" };
    await installNativeBoundary(page, { auth, settings: { ...STORED_SETTINGS, syncInterval: "0", showHiddenFeeds: false, markAsReadOnScroll: false } });
    await page.goto(`${PRODUCTION_URL}#/`);
    await expect(page.locator(".nextflux-article-list-page")).toBeVisible();
    await page.evaluate(async (scope) => {
      const db = await import("/src/db/storage.js");
      const { loadFeeds } = await import("/src/stores/feedsStore.js");
      const { loadArticles } = await import("/src/stores/articlesStore.js");
      const at = "2026-10-01T00:00:00Z";
      const feeds = [1, 2, 3, 4].map(id => ({ id, title: "订阅" + id, categoryId: id === 4 ? 6 : 5, hide_globally: id === 2 }));
      const entries = feeds.map(feed => ({ id: feed.id, feedId: feed.id, title: "文章" + feed.id, status: "unread", starred: 0,
        url: "https://example.test/" + feed.id, content: "<p>正文</p>", published_at: at, changed_at: at }));
      const token = await db.prepareArticleSync({ syncedAt: at });
      await db.stageArticleSync(token, entries);
      await db.commitArticleSync(token, { feeds, categories: [{ id: 5, title: "分类五" }, { id: 6, title: "分类六" }] });
      await loadFeeds();
      await loadArticles();
      if (scope === "category") window.location.hash = "/category/5";
      const unread = new Map([[1, 1], [2, 2], [3, 3], [4, 4], [10, 1], [20, 2], [77, 99]]);
      const writes = [];
      window.__bulkRead = { writes, remaining: () => [...unread.keys()] };
      const original = window.ToolBox.network.request;
      window.ToolBox.network.request = async (request) => {
        const path = new URL(request.url).pathname;
        const reply = (data) => ({ status: 200, body: JSON.stringify(data), headers: {} });
        if (request.method === "GET" && path === "/v1/me") return reply({ id: 7 });
        if (request.method === "GET" && ["/v1/entries", "/v1/categories/5/entries"].includes(path)) {
          const rows = [...unread].filter(([, feed]) => !path.includes("categories") || feed !== 4)
            .map(([id, feed_id]) => ({ id, feed_id })).sort((a, b) => b.id - a.id);
          return reply({ total: rows.length, entries: rows });
        }
        if (request.method === "PUT") {
          const ids = path === "/v1/entries" ? JSON.parse(request.body).entry_ids :
            [...unread].filter(([, feed]) => path === "/v1/users/7/mark-all-as-read" || (path === "/v1/categories/5/mark-all-as-read" && [1, 2, 3].includes(feed))).map(([id]) => id);
          writes.push({ path, ids: [...ids].sort((a, b) => a - b) });
          for (const id of ids) unread.delete(id);
          return { status: 204, headers: {}, body: "" };
        }
        return original(request);
      };
    }, scope);
    async function markFromMenu() {
      await page.locator(".article-list-header").getByRole("button", { name: "全部标记为已读" }).click();
      await page.getByRole("menuitem", { name: "全部标记为已读" }).click();
    }
    const cachedUnread = () => page.evaluate(async () => (await (await import("/src/db/storage.js")).getArticleIds({ filter: "unread" })).sort((a,b) => a-b));
    const expected = scope === "all" ? [1, 3, 4, 10] : [1, 3, 10];
    await markFromMenu();
    await expect.poll(() => page.evaluate(() => window.__bulkRead.writes)).toEqual([{ path: "/v1/entries", ids: expected }]);
    await expect.poll(cachedUnread).toEqual(scope === "all" ? [2] : [2, 4]);
    expect(await page.evaluate(() => window.__bulkRead.remaining())).toEqual(scope === "all" ? [2, 20, 77] : [2, 4, 20, 77]);
    // A stale direct link to a hidden feed must also be harmless.
    const markFeed = (id) => page.evaluate(async (feedId) => (await import("/src/stores/articlesStore.js")).markAllAsRead("feed", feedId), id);
    await markFeed(2);
    expect(await page.evaluate(() => window.__bulkRead.writes.length)).toBe(1);
    await markFeed(1);
    expect(await page.evaluate(() => window.__bulkRead.writes.at(-1).path)).toBe("/v1/feeds/1/mark-all-as-read");
    await page.evaluate(async () => (await import("/src/stores/settingsStore.js")).updateSettings({ showHiddenFeeds: true }));
    await markFromMenu();
    await expect.poll(cachedUnread).toEqual(scope === "all" ? [] : [4]);
    const last = await page.evaluate(() => window.__bulkRead.writes.at(-1));
    expect(last.path).toBe(scope === "all" ? "/v1/users/7/mark-all-as-read" : "/v1/categories/5/mark-all-as-read");
    expect(last.ids).toContain(20);
  });
}

test("portrait sync status appears only while syncing and never leaves a blank row", async ({ page }) => {
  await installNativeBoundary(page, {
    auth: { serverUrl: "https://miniflux.xiaochen.win", userId: 7, token: "test", authType: "token" },
    settings: { ...STORED_SETTINGS, syncInterval: "0" },
  });
  await page.goto(`${PRODUCTION_URL}#/`);
  const list = page.locator(".nextflux-article-list-page");
  const row = list.locator(".article-list-caption-row");
  // The caption row is only a status line; idle lists must not reserve a blank gap.
  await expect(row).toHaveCount(0);
  const geometry = () => list.evaluate((pane) => {
    const header = pane.querySelector(".article-list-header-wrap").getBoundingClientRect();
    const status = pane.querySelector(".article-list-caption-row")?.getBoundingClientRect();
    return {
      height: header.height, headerBottom: header.bottom,
      statusBottom: status?.bottom ?? null,
      inset: parseFloat(getComputedStyle(pane).getPropertyValue("--list-header-h")),
    };
  });
  const idle = await geometry();
  expect(idle.inset).toBeCloseTo(idle.height, 0);
  await page.evaluate(async () => {
    const { isSyncing, syncProgress } = await import("/src/stores/syncStore.js");
    syncProgress.set("正在同步已读状态与收藏 · 400");
    isSyncing.set(true);
  });
  await expect(row.getByRole("status")).toHaveText("正在同步已读状态与收藏 · 400");
  const syncing = await geometry();
  expect(syncing.statusBottom).toBeGreaterThan(syncing.headerBottom);
  // The status overlays below the bar; it never changes the header height or
  // the list's reserved inset.
  expect(syncing.inset).toBeCloseTo(idle.inset, 0);
  expect(syncing.height).toBeCloseTo(idle.height, 0);
  await page.evaluate(async () => (await import("/src/stores/syncStore.js")).isSyncing.set(false));
  await expect(row).toHaveCount(0);
  expect((await geometry()).inset).toBeCloseTo(idle.inset, 0);
});


test("pinned feed width resizes its gap without changing the split scale or phone drawer", async ({ page }) => {
  await page.setViewportSize({ width: 1120, height: 800 });
  await installNativeBoundary(page, {
    auth: { userId: 7, serverUrl: "https://miniflux.xiaochen.win", token: "fixture-token", authType: "token" },
    settings: { ...STORED_SETTINGS, syncInterval: "0", reduceMotion: true, listWidthScale: 0.95 },
    persistStorage: true,
  });
  await page.goto(`${PRODUCTION_URL}#/`);
  const sizes = () => page.locator(".sidebar-desktop").evaluate(el =>
    [el, el.lastElementChild, document.querySelector("main")].map(node => node.getBoundingClientRect().width));
  await expect.poll(sizes).toEqual([256, 256, 864]);
  await page.evaluate(async () => (await import("/src/stores/modalStore.js")).settingsModalOpen.set(true));
  await page.getByRole("button", { name: "外观" }).click();
  const slider = page.getByRole("slider", { name: "订阅栏宽度" });
  await slider.press("ArrowRight");
  await expect.poll(sizes).toEqual([264, 264, 856]);
  await slider.press("End");
  const stored = () => page.evaluate(() => JSON.parse(window.__startupNative.persistedPreferences().settings));
  await expect.poll(stored).toMatchObject({ sidebarWidth: 24, listWidthScale: 0.95 });
  await page.reload();
  await expect.poll(sizes).toEqual([384, 384, 736]);
  await page.setViewportSize({ width: 400, height: 900 });
  await expect(page.locator(".sidebar-mobile-panel")).toHaveCSS("width", "288px");
});

test("split list width persists, reserves the reader and leaves single-column phones unchanged", async ({ page }) => {
  await page.setViewportSize({ width: 696, height: 970 });
  await installNativeBoundary(page, {
    auth: { userId: 7, serverUrl: "https://miniflux.xiaochen.win", token: "fixture-token", authType: "token" },
    settings: { ...STORED_SETTINGS, syncInterval: "0", reduceMotion: true },
    persistStorage: true,
  });
  await page.goto(`${PRODUCTION_URL}#/`);
  const list = page.locator(".nextflux-reader-list-pane");
  const width = () => list.evaluate(el => el.getBoundingClientRect().width);
  const storedScale = () => page.evaluate(() => JSON.parse(window.__startupNative.persistedPreferences().settings).listWidthScale);
  await expect(list).toBeVisible();
  await expect.poll(width).toBe(288);
  await page.evaluate(async () => (await import("/src/stores/modalStore.js")).settingsModalOpen.set(true));
  await page.getByRole("button", { name: "外观" }).tap();
  const slider = page.getByRole("slider", { name: "分栏列表宽度" });
  await slider.press("ArrowLeft");
  await expect.poll(storedScale).toBe(0.95);
  await expect.poll(width).toBeCloseTo(273.6, 1);
  await page.reload();
  await expect(list).toBeVisible();
  await expect.poll(width).toBeCloseTo(273.6, 1);
  const setScale = value => page.evaluate(async v => {
    const { updateSettings } = await import("/src/stores/settingsStore.js");
    await updateSettings({ listWidthScale: v });
  }, value);
  await setScale(0.8);
  await expect.poll(width).toBeCloseTo(230.4, 1);
  const tabs = list.locator(".article-list-inline-tabs .tabs__list");
  await expect.poll(() => tabs.evaluate(el => el.scrollWidth <= el.clientWidth + 1 ||
    el.closest(".article-list-inline-tabs")?.dataset.scroll === "true")).toBe(true);
  await setScale(1.4);
  await expect.poll(width).toBe(696 - 350);
  await page.setViewportSize({ width: 400, height: 900 });
  await expect.poll(width).toBe(400);
  await page.setViewportSize({ width: 970, height: 696 });
  await expect.poll(width).toBeGreaterThan(350);
  await setScale(1);
  await expect.poll(storedScale).toBeUndefined();
  await page.setViewportSize({ width: 696, height: 970 });
  await expect.poll(width).toBe(288);
});

test("pinned list keeps filters and actions on one row at 80% width", async ({ page }) => {
  await page.setViewportSize({ width: 696, height: 970 });
  await installNativeBoundary(page, {
    auth: { userId: 7, serverUrl: "https://miniflux.xiaochen.win", token: "fixture-token", authType: "token" },
    settings: { ...STORED_SETTINGS, syncInterval: "0", reduceMotion: true, listWidthScale: 0.8 },
    persistStorage: true,
  });
  await page.goto(`${PRODUCTION_URL}#/`);
  const list = page.locator(".nextflux-reader-list-pane");
  await expect(list).toBeVisible();
  await expect.poll(() => list.evaluate((el) => el.getBoundingClientRect().width)).toBeCloseTo(230.4, 1);
  await expect(page.locator(".article-list-inline-tabs .tabs__list")).toBeVisible();
  const layout = await page.evaluate(() => {
    const rect = (element) => {
      const box = element.getBoundingClientRect();
      return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height };
    };
    const query = (selector) => document.querySelector(selector);
    const tabsList = query(".article-list-inline-tabs .tabs__list");
    return {
      trigger: rect(query('.article-list-header > [data-sidebar="trigger"]')),
      tabsList: { ...rect(tabsList), scrollWidth: tabsList.scrollWidth, clientWidth: tabsList.clientWidth },
      actionsBox: rect(query(".article-list-header .article-list-actions")),
      tabs: [...tabsList.querySelectorAll(".tabs__tab")].map((tab) => ({ text: tab.textContent, ...rect(tab) })),
      actions: [...document.querySelectorAll(".article-list-header .article-list-actions .nextflux-toolbar-button")].map(rect),
      pageOverflow: document.documentElement.scrollWidth > innerWidth + 1,
    };
  });
  const center = (box) => (box.top + box.bottom) / 2;
  const wrapped = layout.tabsList.top >= layout.actionsBox.bottom - 1;
  if (wrapped) {
    // P3: at 80% width the pane is narrower than one row can hold with 48px
    // targets, so the filter capsule takes its own row below trigger+actions.
    expect(Math.abs(center(layout.actionsBox) - center(layout.trigger))).toBeLessThan(3);
    expect(layout.trigger.right).toBeLessThanOrEqual(layout.actionsBox.left + 0.5);
    expect(layout.tabsList.top).toBeGreaterThanOrEqual(layout.actionsBox.bottom - 1);
    expect(layout.tabsList.width).toBeLessThanOrEqual(layout.actionsBox.right + 1);
  } else {
    for (const piece of [layout.tabsList, layout.actionsBox]) {
      expect(Math.abs(center(piece) - center(layout.trigger))).toBeLessThan(3);
    }
    expect(layout.trigger.right).toBeLessThanOrEqual(layout.tabsList.left + 0.5);
    expect(layout.tabsList.right).toBeLessThanOrEqual(layout.actionsBox.left + 0.5);
  }
  const scrolls = await page.locator(".article-list-inline-tabs").evaluate(el => el.dataset.scroll === "true");
  if (!scrolls) {
    expect(layout.tabsList.scrollWidth).toBeLessThanOrEqual(layout.tabsList.clientWidth + 1);
    for (const tab of layout.tabs) {
      expect(tab.left).toBeGreaterThanOrEqual(layout.tabsList.left - 1);
      expect(tab.right).toBeLessThanOrEqual(layout.tabsList.right + 1);
    }
  }
  expect(layout.tabs.map((tab) => tab.text)).toEqual(["收藏", "未读", "全部"]);
  expect(layout.actions.every((button) => button.width >= 44 && button.height >= 44)).toBe(true);
  expect(layout.actionsBox.width).toBeLessThanOrEqual(104);
  expect(layout.pageOverflow).toBe(false);
});

const POINTER_EVENTS = ["pointerdown", "pointermove", "pointerup", "pointercancel", "pointerover", "pointerout", "pointerenter", "pointerleave", "gotpointercapture", "lostpointercapture"];

async function openSidebarWidthSlider(page) {
  await page.setViewportSize({ width: 400, height: 900 });
  await installNativeBoundary(page, {
    auth: { userId: 7, serverUrl: "https://miniflux.xiaochen.win", token: "fixture-token", authType: "token" },
    settings: { ...STORED_SETTINGS, syncInterval: "0", reduceMotion: true },
    persistStorage: true,
  });
  await page.goto(`${PRODUCTION_URL}#/`);
  await expect(page.locator(".nextflux-article-list-page")).toBeVisible();
  await page.evaluate(async () => (await import("/src/stores/modalStore.js")).settingsModalOpen.set(true));
  await page.getByRole("button", { name: "外观" }).tap();
  const row = page.locator(".nf-slider-row").filter({ hasText: "订阅栏宽度" });
  await row.scrollIntoViewIfNeeded();
  const track = row.locator(".slider__track");
  await expect(track).toBeVisible();
  return { row, track, slider: row.getByRole("slider", { name: "订阅栏宽度" }) };
}

test("settings sliders follow a real touch drag", async ({ page, context }) => {
  const { track, slider } = await openSidebarWidthSlider(page);
  const before = Number(await slider.getAttribute("aria-valuetext"));
  const box = await track.boundingBox();
  const cdp = await context.newCDPSession(page);
  const y = box.y + box.height / 2;
  const startX = box.x + box.width * 0.25;
  const endX = box.x + box.width * 0.8;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: startX, y, id: 1 }] });
  for (let step = 1; step <= 5; step += 1) {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: startX + (endX - startX) * step / 5, y, id: 1 }],
    });
    await page.waitForTimeout(20);
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect.poll(async () => Number(await slider.getAttribute("aria-valuetext"))).toBeGreaterThan(before);
});

test("settings sliders follow a touch drag without pointer events", async ({ page, context }) => {
  await page.addInitScript((types) => {
    for (const type of types) {
      window.addEventListener(type, (event) => event.stopImmediatePropagation(), { capture: true });
    }
  }, POINTER_EVENTS);
  const { track, slider } = await openSidebarWidthSlider(page);
  const before = Number(await slider.getAttribute("aria-valuetext"));
  const box = await track.boundingBox();
  const y = box.y + box.height / 2;
  const startX = box.x + box.width * 0.25;
  const endX = box.x + box.width * 0.8;
  const cdp = await context.newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: startX, y, id: 1 }] });
  for (let step = 1; step <= 5; step += 1) {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: startX + (endX - startX) * step / 5, y, id: 1 }],
    });
    await page.waitForTimeout(20);
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect.poll(async () => Number(await slider.getAttribute("aria-valuetext"))).toBeGreaterThan(before);
});

for (const width of [600, 696, 767]) {
  test(`inner portrait ${width}px keeps all filter labels visible`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await installNativeBoundary(page, {
      auth: { userId: 7, serverUrl: "https://miniflux.xiaochen.win", token: "fixture-token", authType: "token" },
      settings: { ...STORED_SETTINGS, syncInterval: "0" },
    });
    await page.goto(`${PRODUCTION_URL}#/`);
    const list = page.locator(".article-list-inline-tabs .tabs__list");
    await expect(list).toBeVisible();
    await expect.poll(() => list.evaluate(el => {
      const bounds = el.getBoundingClientRect();
      const tabs = [...el.querySelectorAll(".tabs__tab")];
      if (el.closest(".article-list-inline-tabs")?.dataset.scroll === "true") {
        return tabs.length === 3 && tabs.every(tab => tab.getBoundingClientRect().width > 0);
      }
      return tabs.every(tab => {
        const rect = tab.getBoundingClientRect();
        return rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1;
      });
    })).toBe(true);
    const actions = page.locator(".article-list-header .article-list-actions");
    await expect(actions.locator(".nextflux-toolbar-button")).toHaveCount(2);
    const boxes = await actions.locator(".nextflux-toolbar-button").evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
    expect(boxes.every(box => box.width >= (width >= 648 ? 44 : 40) && box.height >= 44)).toBe(true);
    expect(boxes[0].right).toBeLessThanOrEqual(boxes[1].left + 0.5);
    const listBox = await list.boundingBox();
    // The filter capsule sits left of the actions on one row, or takes its own
    // full-width row below them when the split pane is too narrow.
    expect(listBox.x + listBox.width <= boxes[0].left + 1 || listBox.y >= boxes[0].bottom - 1).toBe(true);
  });
}

test("resume cached reading only on request after reopening, including an empty unread tab and a wider fold", async ({ page }) => {
  await installNativeBoundary(page, {
    auth: { serverUrl: "https://miniflux.xiaochen.win", userId: 7, token: "test", authType: "token" },
    settings: { ...STORED_SETTINGS, syncInterval: "0", showUnreadByDefault: true, reduceMotion: true },
    persistStorage: true,
  });
  await page.goto(`${PRODUCTION_URL}#/`);
  await expect(page.locator(".nextflux-article-list-page")).toBeVisible();
  await page.evaluate(async () => {
    const db = await import("/src/db/storage.js");
    const at = "2026-10-01T00:00:00Z";
    const token = await db.prepareArticleSync({ syncedAt: at });
    await db.stageArticleSync(token, [{
      id: 81, feedId: 1, title: "晨间长文", status: "read", starred: 0, published_at: at, changed_at: at,
      url: "https://example.test/81", content: Array.from({ length: 100 }, (_, i) =>
        "<p>第 " + i + " 段，折叠屏展开后依然应该找到这一段。" + "一行文字。".repeat(9) + "</p>").join(""),
    }]);
    await db.commitArticleSync(token, { feeds: [{ id: 1, title: "测试订阅", categoryId: 5 }], categories: [{ id: 5, title: "分类" }] });
    window.location.hash = "/article/81";
  });
  const body = page.locator('.nextflux-continuous-current-surface [data-font-article-id="81"]');
  await expect(body).toHaveAttribute("data-reading-complete", "true");
  const paragraph = body.locator("p").nth(46);
  await paragraph.evaluate(p => p.scrollIntoView({ block: "start" }));
  await page.evaluate(async () => {
    await new Promise(requestAnimationFrame);
    await window.__startupNative.flush();
  });
  await page.setViewportSize({ width: 767, height: 900 });
  await page.goto(`${PRODUCTION_URL}?reopen=1#/`);
  const resume = page.getByRole("button", { name: /继续阅读.*晨间长文/ });
  await expect(resume).toBeVisible();
  await expect(body).toHaveCount(0);
  await expect(page.locator(".article-card")).toHaveCount(0);
  await resume.click();
  await expect(body).toHaveAttribute("data-reading-complete", "true");
  await expect.poll(() => paragraph.evaluate(p => {
    const rect = p.getBoundingClientRect();
    return rect.top < 160 && rect.bottom > 0;
  })).toBe(true);
  expect(await page.evaluate(async () => (await import("/src/stores/articlesStore.js")).filter.get())).toBe("unread");
  await page.evaluate(async () => {
    await (await import("/src/stores/settingsStore.js")).updateSettings({ rememberReading: false });
    await window.__startupNative.flush();
  });
  expect(await page.evaluate(() => window.ToolBox.storage.get("nextflux.reading-position.v1"))).toBeNull();
  await page.goto(`${PRODUCTION_URL}?reopen=2#/`);
  await expect(page.locator(".nextflux-article-list-page")).toBeVisible();
  await expect(resume).toHaveCount(0);
});

test("resume card can be dismissed while the resumed article remains open in split view", async ({ page }) => {
  const auth = { serverUrl: "https://miniflux.xiaochen.win", userId: 7, token: "test", authType: "token" };
  await page.setViewportSize({ width: 767, height: 900 });
  await installNativeBoundary(page, {
    auth, settings: { ...STORED_SETTINGS, syncInterval: "0", rememberReading: true, reduceMotion: true }, persistStorage: true,
  });
  await page.goto(`${PRODUCTION_URL}#/`);
  await expect(page.locator(".nextflux-article-list-page")).toBeVisible();
  await page.evaluate(async (server) => {
    const db = await import("/src/db/storage.js");
    const at = "2026-10-01T00:00:00Z";
    const token = await db.prepareArticleSync({ syncedAt: at });
    await db.stageArticleSync(token, [{ id: 83, feedId: 1, title: "上次阅读的文章", status: "read", starred: 0,
      published_at: at, changed_at: at, url: "https://example.test/83", content: "<p>继续阅读正文</p>" }]);
    await db.commitArticleSync(token, { feeds: [{ id: 1, title: "测试订阅", categoryId: 5 }], categories: [{ id: 5, title: "分类" }] });
    await window.ToolBox.storage.set("nextflux.reading-position.v1", { account: JSON.stringify([server, "7"]), id: 83, top: 30, range: 120 });
  }, auth.serverUrl);
  await page.reload();
  const resume = page.getByRole("button", { name: /继续阅读.*上次阅读的文章/ });
  const dismiss = page.getByRole("button", { name: "清除阅读位置" });
  const body = page.locator('.nextflux-continuous-current-surface [data-font-article-id="83"]');
  await expect(resume).toBeVisible();
  await expect(dismiss).toBeEnabled();
  await resume.click();
  await expect(body).toHaveAttribute("data-reading-complete", "true");
  await expect(resume).toBeDisabled();
  await expect(dismiss).toBeEnabled();
  await dismiss.click();
  await expect(resume).toHaveCount(0);
  await expect(dismiss).toHaveCount(0);
  await expect(body).toBeVisible();
  await expect(page).toHaveURL(/article\/83/);
  await page.locator(".nextflux-article-page .nextflux-close-button").click();
  await expect(body).toHaveCount(0);
  await expect(resume).toHaveCount(0);
  expect(await page.evaluate(async () => (await import("/src/stores/readingPosition.js")).loadReadingPosition())).toBeNull();
  expect(await page.evaluate(async () => (await import("/src/stores/settingsStore.js")).settingsState.get().rememberReading)).toBe(true);
});

test("resume suppresses another account and rechecks a removed article before navigating", async ({ page }) => {
  const auth = { serverUrl: "https://miniflux.xiaochen.win", userId: 7, token: "test", authType: "token" };
  await installNativeBoundary(page, { auth, settings: { ...STORED_SETTINGS, syncInterval: "0" }, persistStorage: true });
  await page.goto(`${PRODUCTION_URL}#/`);
  await expect(page.locator(".nextflux-article-list-page")).toBeVisible();
  await page.evaluate(async server => {
    const db = await import("/src/db/storage.js");
    const at = "2026-10-01T00:00:00Z";
    const token = await db.prepareArticleSync({ syncedAt: at });
    await db.stageArticleSync(token, [{ id: 82, feedId: 1, title: "本地文章", status: "read", starred: 0,
      published_at: at, changed_at: at, url: "https://example.test/82", content: "<p>正文</p>" }]);
    await db.commitArticleSync(token, { feeds: [{ id: 1, title: "测试", categoryId: 5 }], categories: [{ id: 5, title: "分类" }] });
    await window.ToolBox.storage.set("nextflux.reading-position.v1", { account: JSON.stringify([server, "8"]), id: 82, top: 30, range: 120 });
  }, auth.serverUrl);
  await page.reload();
  await expect(page.locator(".article-card")).toBeVisible();
  const resume = page.getByRole("button", { name: /继续阅读.*本地文章/ });
  expect(await page.evaluate(async () => (await import("/src/stores/readingPosition.js")).loadReadingPosition())).toBeNull();
  await expect(resume).toHaveCount(0);
  await page.evaluate(async server => {
    await window.ToolBox.storage.set("nextflux.reading-position.v1", { account: JSON.stringify([server, "7"]), id: 82, top: 30, range: 120 });
  }, auth.serverUrl);
  await page.reload();
  await expect(resume).toBeVisible();
  await page.evaluate(async () => (await import("/src/db/storage.js")).deleteFeedWithArticles(1));
  await resume.click();
  await expect(resume).toHaveCount(0);
  await expect(page).not.toHaveURL(/article\/82/);
  expect(await page.evaluate(() => window.ToolBox.storage.get("nextflux.reading-position.v1"))).toBeNull();
});

test("mixed read and unread rows keep distinct surfaces in every palette and split-pane selection", async ({ page }) => {
  await page.setViewportSize({ width: 696, height: 900 });
  await installNativeBoundary(page, {
    auth: { serverUrl: "https://miniflux.xiaochen.win", userId: 7, token: "test", authType: "token" },
    settings: { ...STORED_SETTINGS, syncInterval: "0", reduceMotion: true, showFavicon: false, hideDuplicateArticles: false },
  });
  await page.goto(`${PRODUCTION_URL}#/`);
  await expect(page.locator(".nextflux-article-list-page")).toBeVisible();
  await page.evaluate(async () => {
    const db = await import("/src/db/storage.js");
    const at = "2026-10-01T00:00:00Z";
    const token = await db.prepareArticleSync({ syncedAt: at });
    await db.stageArticleSync(token, [1, 2].map(id => ({
      id, feedId: 1, title: "相同标题不挤占正文", status: id === 1 ? "unread" : "read", starred: 0,
      published_at: at, changed_at: at, reading_time: 3, url: "https://example.test/" + id, content: "<p>预览文字依然清晰。</p>",
    })));
    await db.commitArticleSync(token, { feeds: [{ id: 1, title: "订阅" }], categories: [] });
    await (await import("/src/stores/articlesStore.js")).loadArticles();
  });
  const read = page.locator('.article-card[data-read="true"]');
  const unread = page.locator('.article-card:not([data-read])');
  await expect(unread.locator(".card-unread-dot")).toBeVisible();
  await expect(read.locator(".card-unread-dot")).toHaveCount(0);

  // Normalize both rgb() and color(srgb ...) values to rendered sRGB bytes.
  const surfaces = () => page.evaluate(() => {
    const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    const rgb = color => {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
    };
    const luminance = channels => channels.reduce((sum, byte, index) => {
      const channel = byte / 255;
      return sum + [0.2126, 0.7152, 0.0722][index] * (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
    }, 0);
    const row = document.querySelector('.article-card[data-read="true"]');
    const fresh = document.querySelector('.article-card:not([data-read])');
    const fill = rgb(getComputedStyle(row).backgroundColor);
    const paper = rgb(getComputedStyle(fresh).backgroundColor);
    const contrast = selector => {
      const a = luminance(fill), b = luminance(rgb(getComputedStyle(row.querySelector(selector)).color));
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    };
    return {
      fill, paper, theme: rgb(getComputedStyle(fresh).getPropertyValue("--surface")),
      contrast: Math.min(...[".card-title", ".card-preview", ".card-source-title", ".card-time-wrapper", ".card-reading-time"].map(contrast)),
      titleColors: [row, fresh].map(card => getComputedStyle(card.querySelector(".card-title")).color),
      shadow: getComputedStyle(row).boxShadow,
      widths: [row, fresh].map(card => card.querySelector(".card-title").clientWidth),
      motion: [row, row.querySelector(".card-title")].some(el => getComputedStyle(el).transitionDuration.split(",").some(s => parseFloat(s) > 0)),
    };
  });
  for (const style of ["lines", "cards"]) {
    await page.evaluate(async articleListStyle => (await import("/src/stores/settingsStore.js")).updateSettings({ articleListStyle }), style);
    // This test runs in a 696px medium window, where the "cards" preference
    // intentionally falls back to the grouped lines list.
    await expect(page.locator(".nextflux-article-list-page")).toHaveAttribute("data-list-style", "lines");
    for (const theme of ["light", "stone", "leaf", "dark", "nord-dark"]) {
      await page.evaluate(async name => (await import("/src/stores/themeStore.js")).setTheme(name.includes("dark") ? "dark" : "light", name), theme);
      const result = await surfaces();
      expect(result.paper, theme).toEqual(result.theme);
      // P3: read and unread share the same card surface; only the title colour changes.
      expect(result.fill, theme).toEqual(result.paper);
      expect(result.titleColors[0], theme).not.toEqual(result.titleColors[1]);
      expect(result.contrast, theme).toBeGreaterThanOrEqual(4.5);
      expect(result.shadow).toBe("none");
      expect(result.widths[0]).toBe(result.widths[1]);
      expect(result.motion).toBe(false);

      // Run the one-shot flash with normal motion; this palette test itself
      // keeps transitions reduced while checking surfaces.
      await page.evaluate(async () => (await import("/src/stores/settingsStore.js")).updateSettings({ reduceMotion: false }));
      await read.click();
      await expect(read).toHaveClass(/is-active/);
      // iOS select: no accent bar and no persistent tint. The whole row
      // flashes bright, then settles back to the normal card surface.
      const flash = await read.evaluate((element) => {
        const style = getComputedStyle(element);
        const animation = element.getAnimations().find((item) => item.animationName === "nf-article-row-flash");
        return {
          animationName: style.animationName,
          borderInlineStartWidth: style.borderInlineStartWidth,
          boxShadow: style.boxShadow,
          frames: animation?.effect.getKeyframes().map((frame) => frame.backgroundColor) ?? [],
        };
      });
      expect(flash.borderInlineStartWidth).toBe("0px");
      expect(flash.boxShadow).toBe("none");
      expect(flash.animationName).toBe("nf-article-row-flash");
      expect(flash.frames.length).toBeGreaterThan(1);
      expect(new Set(flash.frames).size).toBeGreaterThan(1);
      await read.evaluate((element) => Promise.all(element.getAnimations().map((item) => item.finished)));
      await page.evaluate(async () => (await import("/src/stores/settingsStore.js")).updateSettings({ reduceMotion: true }));
      const selected = await surfaces();
      expect(selected.fill).toEqual(result.fill);
      expect(selected.paper).toEqual(result.paper);
      expect(selected.shadow).toBe("none");
      expect(selected.contrast, theme).toBeGreaterThanOrEqual(4.5);
      await page.evaluate(() => { window.location.hash = "/"; });
      await expect(read).not.toHaveClass(/is-active/);
      expect((await surfaces()).shadow).toBe("none");
      expect((await surfaces()).fill).toEqual(result.fill);
    }
  }
  // Both the in-app setting and the OS preference should suppress fades.
  await page.evaluate(async () => (await import("/src/stores/settingsStore.js")).updateSettings({ reduceMotion: false }));
  await expect(page.locator("html")).not.toHaveAttribute("data-reduce-motion", "true");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  expect(await read.evaluate(row => {
    const style = getComputedStyle(row);
    const index = style.transitionProperty.split(", ").indexOf("background-color");
    return index >= 0 && parseFloat(style.transitionDuration.split(", ")[index]) > 0;
  })).toBe(true);
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect((await surfaces()).motion).toBe(false);
});

async function openFeedHandoff(page) {
  await installNativeBoundary(page, {
    auth: { serverUrl: "https://miniflux.xiaochen.win", userId: 7, token: "fixture", authType: "token" },
    settings: { ...STORED_SETTINGS, syncInterval: "0" },
  });
  await page.goto(`${PRODUCTION_URL}#/`);
  await expect(page.locator(".nextflux-article-list-page")).toBeVisible();
  await page.evaluate(async () => {
    const { feeds, categories } = await import("/src/stores/feedsStore.js");
    const { addFeedModalOpen } = await import("/src/stores/modalStore.js");
    categories.set([{ id: 5, title: "科技" }]);
    feeds.set([{ id: 12, title: "已有订阅", url: "https://example.test/existing", categoryId: 5 }]);
    const state = window.handoff = { reads: 0, calls: [], text: "https://example.test/rss?%6Bey=private-value&lang=zh" };
    window.ToolBox.clipboard = { readText: async () => {
      state.reads++;
      if (state.denied) throw new Error("permission denied");
      if (state.pending) return new Promise(resolve => { state.resolve = resolve; });
      return state.text;
    } };
    const original = window.ToolBox.network.request;
    window.ToolBox.network.request = async req => {
      const path = new URL(req.url).pathname;
      if (path === "/v1/discover" || path === "/v1/feeds" && req.method === "POST") {
        state.calls.push({ path, data: JSON.parse(req.body) });
        return { status: 201, body: '{"feed_id":19}' };
      }
      return original(req);
    };
    addFeedModalOpen.set(true);
  });
  return page.getByRole("dialog");
}

test("RSS Scout handoff reads only on press and creates one feed only on save", async ({ page }) => {
  const dialog = await openFeedHandoff(page);
  const paste = dialog.getByRole("button", { name: "粘贴订阅链接" });
  await expect(paste).toBeVisible();
  expect(await page.evaluate(() => window.handoff.reads)).toBe(0);
  await paste.click();
  await expect(dialog.getByRole("status")).toContainText("鉴权参数");
  await expect(dialog).not.toContainText("private-value");
  await expect(dialog.locator('input[name="feed_url"]')).toHaveCount(0);
  await dialog.getByRole("button", { name: "查看并编辑完整链接" }).click();
  const url = await page.evaluate(() => window.handoff.text);
  await expect(dialog.locator('input[name="feed_url"]')).toHaveValue(url);
  await dialog.getByRole("button", { name: /分类/ }).click();
  await page.getByRole("option", { name: "科技" }).click();
  expect(await page.evaluate(() => window.handoff.calls)).toEqual([]);
  await dialog.getByRole("button", { name: "保存" }).click();
  await expect.poll(() => page.evaluate(() => window.handoff.calls)).toEqual([
    { path: "/v1/feeds", data: expect.objectContaining({ feed_url: url, category_id: 5 }) },
  ]);
  expect(await page.evaluate(() => window.handoff.reads)).toBe(1);
});

test("RSS Scout handoff rejects invalid input and lets manual edits supersede a delayed clipboard", async ({ page }) => {
  const dialog = await openFeedHandoff(page);
  const paste = dialog.getByRole("button", { name: "粘贴订阅链接" });
  await page.evaluate(() => { window.handoff.text = "https://first.test\nhttps://second.test"; });
  await paste.click();
  await expect(dialog.getByRole("alert")).toContainText("完整");
  await page.evaluate(() => { window.handoff.denied = true; });
  await paste.click();
  await expect(dialog.getByRole("alert")).toContainText("手动粘贴");
  await page.evaluate(() => { Object.assign(window.handoff, { denied: false, pending: true }); });
  await paste.click();
  await dialog.getByRole("textbox").fill("https://example.test/existing");
  await page.evaluate(() => window.handoff.resolve("https://late.test/feed"));
  await dialog.getByRole("button", { name: "直接预览此链接" }).click();
  await expect(dialog.getByRole("status")).toContainText("已有");
  const save = dialog.getByRole("button", { name: "保存" });
  await expect(save).toBeDisabled();
  const field = dialog.locator('input[name="feed_url"]');
  await field.fill("file:///invalid");
  await expect(save).toBeDisabled();
  await field.fill("https://example.test/other");
  await expect(dialog.getByRole("status")).toContainText("尚未联网验证");
  await expect(save).toBeEnabled();
  await dialog.getByRole("button", { name: "返回" }).click();
  await expect(dialog.getByRole("textbox")).toHaveValue("https://example.test/existing");
  expect(await page.evaluate(() => window.handoff.reads)).toBe(3);
  expect(await page.evaluate(() => window.handoff.calls)).toEqual([]);
});

test("virtual rows keep their day headers without rescanning every article on read changes", async ({ page }) => {
  await installNativeBoundary(page, {
    auth: { serverUrl: "https://miniflux.xiaochen.win", userId: 7, token: "test", authType: "token" },
    settings: { ...STORED_SETTINGS, syncInterval: "0", reduceMotion: true, showFavicon: false, markAsReadOnScroll: false },
  });
  await page.goto(`${PRODUCTION_URL}#/`);
  await expect(page.locator(".nextflux-article-list-page")).toBeVisible();
  await expect.poll(() => page.evaluate(async () => (await import("/src/stores/syncStore.js")).isSyncing.get())).toBe(false);
  await page.evaluate(async () => {
    const { filteredArticles, hasMore } = await import("/src/stores/articlesStore.js");
    hasMore.set(false);
    filteredArticles.set(Array.from({ length: 4000 }, (_, index) => ({
      id: index + 1, feedId: 1, title: "文章 " + index, status: "unread", starred: 0,
      published_at: new Date(2020, 4, 30 - index, 12).toISOString(), reading_time: 2,
    })));
  });
  const row = page.locator('.article-card[data-article-id="2"]');
  await expect(row).toBeVisible();
  const first = page.locator(".article-list-item").first();
  const second = page.locator(".article-list-item").nth(1);
  await expect(second.locator(".article-day")).toBeVisible();
  await expect(first).toHaveClass(/day-end/);
  const work = await page.evaluate(async () => {
    const { filteredArticles } = await import("/src/stores/articlesStore.js");
    const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    await settle();
    const original = Date.prototype.toLocaleDateString;
    let dates = 0, visits = 0;
    // Count only the two mounted headings. Virtuoso may extend its overscan
    // independently as it receives row sizes.
    const headings = new Set(filteredArticles.get().slice(0, 2).map(row => Date.parse(row.published_at)));
    Date.prototype.toLocaleDateString = function (...args) {
      if (headings.has(this.getTime())) dates++;
      return original.apply(this, args);
    };
    try {
      for (const status of ["read", "unread", "read"]) {
        const rows = filteredArticles.get().slice();
        rows[1] = { ...rows[1], status };
        rows.findIndex = predicate => Array.prototype.findIndex.call(rows, value => { visits++; return predicate(value); });
        filteredArticles.set(rows);
        await settle();
      }
      return { dates, visits };
    } finally { Date.prototype.toLocaleDateString = original; }
  });
  expect(work).toEqual({ dates: 0, visits: 0 });
  await expect(row).toHaveAttribute("data-read", "true");
  // A changed neighbour must still invalidate both sides of a day break.
  await page.evaluate(async () => {
    const { filteredArticles } = await import("/src/stores/articlesStore.js");
    const rows = filteredArticles.get().slice();
    rows[1] = { ...rows[1], published_at: rows[0].published_at };
    filteredArticles.set(rows);
  });
  await expect(second.locator(".article-day")).toHaveCount(0);
  await expect(first).not.toHaveClass(/day-end/);
  await expect(second).toHaveClass(/day-end/);

  // Build the row menu from the latest status, including after virtual row updates.
  const menu = page.locator(".nextflux-context-menu");
  await row.dispatchEvent("contextmenu");
  await expect(menu).toContainText("标为未读");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await first.locator(".article-card").dispatchEvent("contextmenu");
  await expect(menu).toContainText("标为已读");
  await expect(menu).not.toContainText("标为未读");
  await page.keyboard.press("Escape");
  await expect(page.locator(".nextflux-context-menu,.nextflux-context-lift,.nextflux-context-scrim")).toHaveCount(0);
});

test("expanded category lifts only the header and disclosure without cloning feed links", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 840 });
  await installNativeBoundary(page, {
    auth: { serverUrl: "https://miniflux.xiaochen.win", username: "catalog", userId: 7, token: "fixture", authType: "token" },
    settings: { ...STORED_SETTINGS, syncInterval: "0", showUnreadByDefault: false },
  });
  await page.goto(`${PRODUCTION_URL}#/`);
  await page.locator('.article-list-header > [data-sidebar="trigger"]').click();
  await expect.poll(() => page.evaluate(async () => (await import("/src/stores/syncStore.js")).isSyncing.get())).toBe(false);
  await page.evaluate(async () => {
    const store = await import("/src/stores/feedsStore.js");
    // No menu label should be translated pre-emptively for every mounted row.
    const { default: i18n } = await import("/src/i18n/index.js");
    const translate = i18n.t.bind(i18n);
    window.menuLabels = [];
    i18n.t = (key, ...args) => {
      if (key === "articleList.editFeed" || key === "articleList.renameCategory.title") window.menuLabels.push(key);
      return translate(key, ...args);
    };
    store.categories.set([{ id: 37, title: "展开分类" }]);
    store.updateCategoryExpandState(37, true);
    store.feeds.set(Array.from({ length: 100 }, (_, i) => ({ id: i + 1, categoryId: 37, title: "订阅源 " + i })));
  });
  const category = page.locator('a[href="#/category/37"]');
  await expect(page.locator('a[href^="#/feed/"]')).toHaveCount(100);
  expect(await page.evaluate(() => window.menuLabels)).toEqual([]);
  await category.dispatchEvent("contextmenu", { bubbles: true, cancelable: true });
  const lift = page.locator(".nextflux-context-lift");
  await expect(lift).toContainText("展开分类");
  await expect(lift.locator(".sidebar-disclosure")).toHaveCount(1);
  await expect(lift.locator('a[href^="#/feed/"], [id]')).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(lift).toHaveCount(0);
  await expect(category).toBeInViewport();
  await expect(page.locator('a[href^="#/feed/"]')).toHaveCount(100);
  expect(await page.evaluate(() => window.menuLabels)).toContain("articleList.renameCategory.title");
  const first = page.locator('a[href="#/feed/1"]');
  const menu = page.locator(".nextflux-context-menu");
  await first.dispatchEvent("contextmenu");
  await expect(menu).toContainText("开启更新通知");
  expect(await page.evaluate(() => window.menuLabels)).toContain("articleList.editFeed");
  await page.evaluate(async () => (await import("/src/toolbox/feed-notifications.js")).watchedFeeds.set([1]));
  await expect(menu).toContainText("关闭更新通知");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(lift).toHaveCount(0);
  await first.dispatchEvent("contextmenu");
  await expect(menu).toContainText("关闭更新通知");
  await page.keyboard.press("Escape");
  await page.locator('.sidebar-disclosure[aria-label="展开分类"]').click();
  await expect(page.locator('a[href^="#/feed/"]')).toHaveCount(0);
  await expect(page.locator(".nextflux-context-menu,.nextflux-context-lift,.nextflux-context-scrim")).toHaveCount(0);
});

test("4-tier performance mode syncs live from host and allows local override", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 840 });
  await installNativeBoundary(page, {
    auth: { serverUrl: "https://miniflux.xiaochen.win", username: "perf", userId: 7, token: "fixture", authType: "token" },
    settings: { ...STORED_SETTINGS, syncInterval: "0" },
  });
  await page.goto(`${PRODUCTION_URL}#/`);
  const trigger = page.locator('.article-list-header > [data-sidebar="trigger"]');
  await expect(trigger).toBeVisible();

  const inspect = () => page.evaluate(() => {
    const el = document.querySelector('.article-list-header > [data-sidebar="trigger"]');
    const before = getComputedStyle(el, "::before");
    const svgFilters = document.querySelectorAll('svg[data-nf-lens] filter').length;
    return {
      tier: document.documentElement.dataset.nfPerfTier ?? null,
      perf: document.documentElement.dataset.nfPerf ?? null,
      reduceMotion: document.documentElement.dataset.reduceMotion ?? null,
      backdrop: before.backdropFilter || before.webkitBackdropFilter || "",
      inlineLens: el.style.getPropertyValue("--ds-lens") || "",
      transitionDuration: getComputedStyle(el).transitionDuration,
      svgFilters,
    };
  });

  // Tier 0 (full): default liquid glass, no perf attributes.
  const full = await inspect();
  expect(full.tier).toBeNull();
  expect(full.perf).toBeNull();

  // Tier 1 (frosted): real CSS blur kept, SVG lens cleared and zero filter nodes retained.
  await page.evaluate(() => window.__startupNative.setRuntime(true, false, { performanceTier: "frosted", performanceMode: false }));
  await expect.poll(inspect).toMatchObject({ tier: "frosted", perf: null, inlineLens: "", svgFilters: 0 });
  const frosted = await inspect();
  expect(frosted.backdrop).toContain("blur(");
  expect(frosted.backdrop).not.toContain("url(");

  // Tier 2 (light): solid surface, backdrop-filter stripped, reduced motion enabled.
  await page.evaluate(() => window.__startupNative.setRuntime(true, false, { performanceTier: "light", performanceMode: true }));
  await expect.poll(inspect).toMatchObject({ tier: "light", perf: "true", reduceMotion: "true", backdrop: "none", svgFilters: 0 });

  // Tier 3 (extreme): solid surface, zero backdrop-filter, zero transition duration.
  await page.evaluate(() => window.__startupNative.setRuntime(true, false, { performanceTier: "extreme", performanceMode: true }));
  await expect.poll(inspect).toMatchObject({ tier: "extreme", perf: "true", reduceMotion: "true", backdrop: "none", transitionDuration: "0s", svgFilters: 0 });

  // Local explicit override to frosted overrides host extreme tier live.
  await page.evaluate(async () => {
    const { updateSettings } = await import("/src/stores/settingsStore.js");
    await updateSettings({ performanceTier: "frosted", performanceMode: false });
  });
  await expect.poll(inspect).toMatchObject({ tier: "frosted", perf: null, svgFilters: 0 });
  const overridden = await inspect();
  expect(overridden.backdrop).toContain("blur(");
});
