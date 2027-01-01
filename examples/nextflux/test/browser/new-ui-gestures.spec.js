import { test, expect } from "@playwright/test";
import { PRODUCTION_URL, STORED_SETTINGS, installNativeBoundary } from "./fixtures/startup-native.js";

const auth = { serverUrl: "https://miniflux.xiaochen.win", username: "reader", password: "", userId: 7,
  token: "fixed-synthetic-test-token", authType: "token" };
const settings = { ...STORED_SETTINGS, syncInterval: "0", autoBoardEnabled: false,
  articleListStyle: "cards", cardImageSize: "small", fontSize: 17, titleFontSize: 1.4 };
const cacheRoot = {
  version: 3, revision: 1, account: { serverUrl: auth.serverUrl, userId: "7" },
  lastSyncTime: null, transaction: null,
  tables: { articles: null, feeds: null, categories: null, feedIcons: null },
};

async function prepare(page, { persistStorage = false } = {}) {
  await page.setViewportSize({ width: 393, height: 852 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await installNativeBoundary(page, { auth, settings, persistStorage, enableRecords: true, cacheRoot });
  await page.goto(`${PRODUCTION_URL}#/today`);
  await expect(page.getByRole("button", { name: "订阅侧栏" })).toBeVisible({ timeout: 20000 });
  await page.waitForTimeout(400);
}

async function firePointer(page, selector, events) {
  await page.evaluate(({ selector, events }) => {
    const el = document.querySelector(selector);
    if (!el) throw new Error("missing " + selector);
    for (const item of events) {
      el.dispatchEvent(new PointerEvent(item.type, {
        bubbles: true, cancelable: true,
        pointerId: item.id ?? 1,
        pointerType: "mouse",
        isPrimary: item.primary !== false,
        clientX: item.x, clientY: item.y,
        button: 0,
        buttons: item.type === "pointerup" || item.type === "pointercancel" ? 0 : 1,
      }));
    }
  }, { selector, events });
}

function dragEvents({ startX, startY, midX, midY, endX, endY }) {
  const events = [{ type: "pointerdown", x: startX, y: startY }];
  if (midX != null) events.push({ type: "pointermove", x: midX, y: midY });
  if (endX != null) events.push({ type: "pointermove", x: endX, y: endY });
  events.push({ type: "pointerup", x: endX ?? midX ?? startX, y: endY ?? midY ?? startY });
  return events;
}

test("swipe right returns to Today only from search; source lists open the sidebar", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await prepare(page);

  // Search is the only secondary page with a back affordance; swipe back follows the finger.
  await page.evaluate(() => { location.hash = "#/search"; });
  await expect(page.locator('input[aria-label="搜索"]')).toBeVisible({ timeout: 10000 });
  await page.waitForTimeout(300);
  await firePointer(page, ".nf-stage", [{ type: "pointerdown", x: 40, y: 300 }, { type: "pointermove", x: 100, y: 300 }]);
  expect(await page.locator(".nf-stage").evaluate((el) => el.style.transform), "search follows finger").toMatch(/translate3d\(60(?:\.0)?px/);
  await firePointer(page, ".nf-stage", [{ type: "pointermove", x: 180, y: 300 }, { type: "pointerup", x: 180, y: 300 }]);
  await expect(page).toHaveURL(/#\/today$/);
  await page.waitForTimeout(150);

  // all / board / feed / category / starred expose a drawer button: right swipe opens the sidebar instead of leaving.
  const drawerViews = [
    ["#/all", ".nf-pane-list"],
    ["#/board", ".boardScroll"],
    ["#/feed/1", ".nf-pane-list"],
    ["#/category/7", ".nf-pane-list"],
    ["#/starred", ".nf-pane-list"],
  ];
  for (const [hash, ready] of drawerViews) {
    await page.evaluate((value) => { location.hash = value; }, hash);
    await expect(page.locator(ready).first()).toBeVisible({ timeout: 10000 });
    await page.waitForTimeout(300);
    await firePointer(page, ".nf-stage", [
      { type: "pointerdown", x: 150, y: 300 },
      { type: "pointermove", x: 195, y: 300 },
      { type: "pointermove", x: 235, y: 300 },
      { type: "pointerup", x: 235, y: 300 },
    ]);
    await expect(page.locator(".sidebar")).toBeVisible({ timeout: 5000 });
    expect(new URL(page.url()).hash, `drawer swipe keeps ${hash}`).toBe(hash);
    await page.locator('.sidebar button[aria-label="收起订阅栏"]').click({ timeout: 5000 });
    await expect(page.locator(".sidebar")).toHaveCount(0, { timeout: 5000 });
    await page.waitForTimeout(200);
  }

  // A short/slow drag bounces back and keeps the view.
  await page.evaluate(() => { location.hash = "#/search"; });
  await expect(page.locator('input[aria-label="搜索"]')).toBeVisible();
  await page.waitForTimeout(250);
  await firePointer(page, ".nf-stage", dragEvents({ startX: 40, startY: 300, midX: 70, midY: 300 }));
  await page.waitForTimeout(350);
  await expect(page).toHaveURL(/#\/search$/);
  expect(await page.locator(".nf-stage").evaluate((el) => el.style.transform)).toBe("");

  // Dragging past the 30% threshold and then pulling back cancels the return.
  await firePointer(page, ".nf-stage", [
    { type: "pointerdown", x: 40, y: 300 },
    { type: "pointermove", x: 260, y: 300 },
    { type: "pointermove", x: 160, y: 300 },
    { type: "pointerup", x: 160, y: 300 },
  ]);
  await page.waitForTimeout(350);
  await expect(page).toHaveURL(/#\/search$/);
  expect(await page.locator(".nf-stage").evaluate((el) => el.style.transform)).toBe("");

  // Window blur cancels an in-flight drag instead of leaving a stuck transform.
  await firePointer(page, ".nf-stage", [
    { type: "pointerdown", x: 40, y: 300 },
    { type: "pointermove", x: 150, y: 300 },
  ]);
  expect(await page.locator(".nf-stage").evaluate((el) => el.style.transform)).not.toBe("");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  expect(await page.locator(".nf-stage").evaluate((el) => el.style.transform)).toBe("");
  await expect(page).toHaveURL(/#\/search$/);

  // Multi-touch interrupts and resets the transform immediately.
  await firePointer(page, ".nf-stage", [
    { type: "pointerdown", x: 40, y: 300 },
    { type: "pointermove", x: 150, y: 300 },
    { type: "pointerdown", id: 2, primary: false, x: 240, y: 300 },
  ]);
  expect(await page.locator(".nf-stage").evaluate((el) => el.style.transform)).toBe("");
  await firePointer(page, ".nf-stage", [
    { type: "pointerup", id: 1, x: 150, y: 300 },
    { type: "pointerup", id: 2, primary: false, x: 240, y: 300 },
  ]);
  await expect(page).toHaveURL(/#\/search$/);
  expect(errors).toEqual([]);
});

test("left-edge swipe on Today opens the drawer, sidebar left swipe dismisses and multi-touch resets", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await prepare(page);
  expect(await page.locator(".sidebar").count()).toBe(0);

  // Today left edge 10–36px opens the sidebar.
  await firePointer(page, ".nf-stage", dragEvents({ startX: 20, startY: 300, midX: 60, midY: 300, endX: 92, endY: 300 }));
  await expect(page.locator(".sidebar")).toBeVisible({ timeout: 5000 });
  await page.waitForTimeout(350);

  const box = await page.locator(".sidebar").boundingBox();
  const startX = Math.min(380, box.x + box.width - 24);
  const y = box.y + Math.min(300, box.height / 2);

  // A short left drag springs back and keeps the drawer open.
  await firePointer(page, ".sidebar", dragEvents({ startX, startY: y, midX: startX - 30, midY: y }));
  await page.waitForTimeout(350);
  await expect(page.locator(".sidebar")).toBeVisible();
  expect(await page.locator(".sidebar").evaluate((el) => el.style.transform)).toBe("");
  await page.waitForTimeout(300);

  // Multi-touch interrupts the drag and resets the panel before any dismiss.
  await firePointer(page, ".sidebar", [
    { type: "pointerdown", x: startX, y },
    { type: "pointermove", x: startX - 90, y },
    { type: "pointerdown", id: 2, primary: false, x: startX - 60, y: y + 30 },
  ]);
  await page.waitForTimeout(320);
  await expect(page.locator(".sidebar")).toBeVisible();
  expect(await page.locator(".sidebar").evaluate((el) => el.style.transform)).toBe("");
  await firePointer(page, ".sidebar", [
    { type: "pointerup", id: 1, x: startX - 90, y },
    { type: "pointerup", id: 2, primary: false, x: startX - 60, y: y + 30 },
  ]);

  // A long left swipe dismisses the drawer.
  await firePointer(page, ".sidebar", dragEvents({ startX, startY: y, midX: startX - 100, midY: y, endX: startX - 190, endY: y }));
  await expect(page.locator(".sidebar")).toHaveCount(0, { timeout: 5000 });
  expect(errors).toEqual([]);
});

test("open overlays stay put while an edge start still follows the finger", async ({ page }) => {
  await prepare(page);
  await page.evaluate(() => { location.hash = "#/search"; });
  await expect(page.locator('input[aria-label="搜索"]')).toBeVisible();
  await page.waitForTimeout(250);

  // 2.4.14: a near-edge start is no longer discarded as a system gesture; it
  // locks at 18px and returns, while a system takeover would arrive as touchcancel.
  await firePointer(page, ".nf-stage", dragEvents({ startX: 4, startY: 300, midX: 120, midY: 300, endX: 220, endY: 300 }));
  await expect(page).toHaveURL(/#\/today$/);
  await page.evaluate(() => { location.hash = "#/search"; });
  await expect(page.locator('input[aria-label="搜索"]')).toBeVisible();
  await page.waitForTimeout(250);

  // An ancestor that actually scrolls horizontally keeps its horizontal drag.
  await page.evaluate(() => {
    const wrapper = document.createElement("div");
    wrapper.id = "horizontal-scroll-fixture";
    wrapper.style.cssText = "overflow-x:auto;width:180px;height:36px";
    const inner = document.createElement("div");
    inner.style.cssText = "width:600px;height:36px";
    wrapper.append(inner);
    document.querySelector(".nf-stage").append(wrapper);
  });
  await firePointer(page, "#horizontal-scroll-fixture > div", dragEvents({ startX: 40, startY: 300, midX: 160, midY: 300, endX: 240, endY: 300 }));
  await expect(page).toHaveURL(/#\/search$/);
  expect(await page.locator(".nf-stage").evaluate((el) => el.style.transform)).toBe("");
  await page.evaluate(() => document.querySelector("#horizontal-scroll-fixture")?.remove());

  // While a sheet is open, neither swipe back nor the Today edge gesture runs.
  await page.evaluate(() => { location.hash = "#/today"; });
  await expect(page.locator('button[aria-label="列表更多"]')).toBeVisible();
  await page.waitForTimeout(250);
  await page.locator('button[aria-label="列表更多"]').click();
  await expect(page.locator(".sheetVeil")).toBeVisible();
  await page.waitForTimeout(350);
  await firePointer(page, ".nf-stage", dragEvents({ startX: 20, startY: 300, midX: 70, midY: 300, endX: 120, endY: 300 }));
  await expect(page.locator(".sidebar")).toHaveCount(0);
  await expect(page).toHaveURL(/#\/today$/);
  await page.locator('.sheetBox button[aria-label="关闭"]').click();
  await expect(page.locator(".sheetVeil")).toHaveCount(0);
});

test("swipe back rejects stale fast-flick and cancels on resize, overlay and route changes", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await prepare(page);
  await page.evaluate(() => { location.hash = "#/search"; });
  await expect(page.locator('input[aria-label="搜索"]')).toBeVisible();
  await page.waitForTimeout(250);

  // A fast flick followed by a long hold before pointerup is stale: 70px is
  // below the 30% distance threshold and must bounce back.
  await firePointer(page, ".nf-stage", [{ type: "pointerdown", x: 40, y: 300 }, { type: "pointermove", x: 110, y: 300 }]);
  await page.waitForTimeout(480);
  await firePointer(page, ".nf-stage", [{ type: "pointerup", x: 110, y: 300 }]);
  await page.waitForTimeout(350);
  await expect(page).toHaveURL(/#\/search$/);
  expect(await page.locator(".nf-stage").evaluate((el) => el.style.transform)).toBe("");

  // Resize aborts an in-flight drag.
  await firePointer(page, ".nf-stage", [{ type: "pointerdown", x: 40, y: 300 }, { type: "pointermove", x: 180, y: 300 }]);
  expect(await page.locator(".nf-stage").evaluate((el) => el.style.transform)).not.toBe("");
  await page.evaluate(() => window.dispatchEvent(new Event("resize")));
  expect(await page.locator(".nf-stage").evaluate((el) => el.style.transform)).toBe("");
  await firePointer(page, ".nf-stage", [{ type: "pointerup", x: 180, y: 300 }]);
  await expect(page).toHaveURL(/#\/search$/);

  // An overlay appearing mid-drag cancels instead of committing on pointerup.
  await firePointer(page, ".nf-stage", [{ type: "pointerdown", x: 40, y: 300 }, { type: "pointermove", x: 180, y: 300 }]);
  expect(await page.locator(".nf-stage").evaluate((el) => el.style.transform)).not.toBe("");
  await page.evaluate(() => {
    const overlay = document.createElement("div");
    overlay.className = "sheetVeil";
    overlay.id = "gesture-overlay-fixture";
    document.body.append(overlay);
  });
  await firePointer(page, ".nf-stage", [{ type: "pointermove", x: 220, y: 300 }]);
  expect(await page.locator(".nf-stage").evaluate((el) => el.style.transform)).toBe("");
  await firePointer(page, ".nf-stage", [{ type: "pointerup", x: 220, y: 300 }]);
  await page.evaluate(() => document.querySelector("#gesture-overlay-fixture")?.remove());
  await expect(page).toHaveURL(/#\/search$/);

  // A route change while dragging resets the stage and never commits the old view.
  await firePointer(page, ".nf-stage", [{ type: "pointerdown", x: 40, y: 300 }, { type: "pointermove", x: 180, y: 300 }]);
  await page.evaluate(() => { location.hash = "#/feed/1"; });
  await expect(page.locator(".nf-pane-list")).toBeVisible();
  expect(await page.locator(".nf-stage").evaluate((el) => el.style.transform)).toBe("");
  await firePointer(page, ".nf-stage", [{ type: "pointerup", x: 180, y: 300 }]);
  await expect(page).toHaveURL(/#\/feed\/1$/);
  expect(errors).toEqual([]);
});

test("markAsReadOnScroll reading switch writes state, persists and can be turned off", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await prepare(page, { persistStorage: true });
  const openReading = async () => {
    if (!(await page.locator(".sidebar").count())) {
      await page.getByRole("button", { name: "订阅侧栏" }).click();
    }
    await expect(page.locator(".sidebar")).toBeVisible();
    await page.getByRole("button", { name: "设置" }).click();
    await expect(page.locator(".sheetBox")).toBeVisible();
    await page.locator(".sheetBox .v2Row", { hasText: "阅读" }).first().click();
    await expect(page.getByRole("switch", { name: "滚动时标记为已读" })).toBeVisible();
  };

  await openReading();
  const toggle = page.getByRole("switch", { name: "滚动时标记为已读" });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect.poll(() => page.evaluate(async () => (await import("/src/stores/settingsStore.js")).settingsState.get().markAsReadOnScroll)).toBe(true);
  await expect.poll(() => page.evaluate(() => JSON.parse(window.__startupNative.persistedPreferences().settings).markAsReadOnScroll)).toBe(true);

  await page.reload();
  await expect(page.getByRole("button", { name: "订阅侧栏" })).toBeVisible({ timeout: 15000 });
  await page.waitForTimeout(400);
  await openReading();
  const restored = page.getByRole("switch", { name: "滚动时标记为已读" });
  await expect(restored).toHaveAttribute("aria-checked", "true");
  await restored.click();
  await expect(restored).toHaveAttribute("aria-checked", "false");
  await expect.poll(() => page.evaluate(async () => (await import("/src/stores/settingsStore.js")).settingsState.get().markAsReadOnScroll)).toBe(false);
  expect(errors).toEqual([]);
});
