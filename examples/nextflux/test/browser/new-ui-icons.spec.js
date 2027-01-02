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
const PNG = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR42mP4b2xMEmIY1TCqYfhqAACXHWUQdfT2ygAAAABJRU5ErkJggg==";

async function fixTodayTestClock(page) {
  const noon = await page.evaluate(() => new Date(2027, 0, 2, 12, 0, 0, 0).getTime());
  await page.clock.setFixedTime(noon);
}

test.beforeEach(async ({ page }) => {
  await fixTodayTestClock(page);
});

test("feed icons accept Miniflux image/type;base64 data and bad icons fall back", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 393, height: 852 });
  await page.emulateMedia({ colorScheme: "light" });
  await installNativeBoundary(page, { auth, settings, persistStorage: false, enableRecords: true, cacheRoot });
  await page.goto(`${PRODUCTION_URL}#/today`);
  await expect(page.getByRole("button", { name: "订阅侧栏" })).toBeVisible({ timeout: 20000 });
  await page.waitForTimeout(500);

  await page.evaluate(({ png }) => {
    const feeds = [
      { id: 1, title: "城市交通报", feed_url: "https://example.test/1.xml", site_url: "https://example.test/1", crawler: false, hide_globally: false, category: { id: 7, title: "日常" }, parsing_error_count: 0 },
      { id: 2, title: "海湾新闻", feed_url: "https://example.test/2.xml", site_url: "https://example.test/2", crawler: false, hide_globally: false, category: { id: 7, title: "日常" }, parsing_error_count: 0 },
    ];
    const categories = [{ id: 7, title: "日常" }];
    const stamp = (seconds) => new Date(Date.now() - seconds * 1000).toISOString();
    const entries = [
      { id: 9201, feed_id: 1, feed: { id: 1, title: feeds[0].title }, title: "夜班车加开", author: "编辑部", content: "<p>夜班车加开。</p>", url: "https://example.test/1", status: "unread", starred: false, reading_time: 2, published_at: stamp(1), created_at: stamp(1), changed_at: stamp(1), enclosures: [] },
      { id: 9202, feed_id: 2, feed: { id: 2, title: feeds[1].title }, title: "海湾新展", author: "编辑部", content: "<p>海湾新展。</p>", url: "https://example.test/2", status: "unread", starred: false, reading_time: 2, published_at: stamp(2), created_at: stamp(2), changed_at: stamp(2), enclosures: [] },
    ];
    const iconCalls = [];
    window.mockIcons = { iconCalls };
    const raw = window.ToolBox.network.request;
    window.ToolBox.network.request = async (payload) => {
      const url = new URL(payload.url);
      const method = payload.method || "GET";
      if (url.origin !== "https://miniflux.xiaochen.win") return raw(payload);
      const json = (data, status = 200) => ({ status, headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
      if (url.pathname === "/v1/me") return json({ id: 7, username: "reader" });
      if (url.pathname === "/v1/feeds" && method === "GET") return json(feeds);
      if (url.pathname === "/v1/categories" && method === "GET") return json(categories);
      if (url.pathname === "/v1/integrations/status") return json({ has_integrations: false });
      if (url.pathname === "/v1/entries" && method === "GET") {
        const status = url.searchParams.getAll("status");
        let list = entries.slice();
        if (status.length) list = list.filter((entry) => status.includes(entry.status));
        if (url.searchParams.get("starred") === "true") list = list.filter((entry) => entry.starred);
        if (url.searchParams.get("starred") === "false") list = list.filter((entry) => !entry.starred);
        const asc = url.searchParams.get("direction") === "asc";
        list.sort((a, b) => asc ? a.id - b.id : b.id - a.id);
        const after = Number(url.searchParams.get("after_entry_id"));
        const before = Number(url.searchParams.get("before_entry_id"));
        if (after > 0) list = list.filter((entry) => entry.id > after);
        if (before > 0) list = list.filter((entry) => entry.id < before);
        const limit = Number(url.searchParams.get("limit")) || 100;
        return json({ total: list.length, entries: list.slice(0, limit) });
      }
      if (url.pathname === "/v1/entries" && method === "PUT") return { status: 204, headers: {}, body: "" };
      const iconMatch = /^\/v1\/feeds\/(\d+)\/icon$/.exec(url.pathname);
      if (iconMatch) {
        iconCalls.push(Number(iconMatch[1]));
        // Miniflux returns "image/type;base64,..." in the data field (no data: prefix).
        if (iconMatch[1] === "1") return json({ mime_type: "image/png", data: `image/png;base64,${png}` });
        return json({ mime_type: "image/png", data: "image/png;base64,AAAA" });
      }
      if (method === "GET") return json({});
      return { status: 204, headers: {}, body: "" };
    };
  }, { png: PNG });

  await page.getByRole("button", { name: "订阅侧栏" }).click();
  const syncButton = page.getByRole("button", { name: "立即同步" });
  await expect(syncButton).toBeEnabled({ timeout: 15000 });
  await syncButton.click();
  await expect(page.locator(".articleRow")).toHaveCount(2, { timeout: 30000 });
  // Sync commits must refresh the sidebar feed tree/categories, not only the article list.
  await expect.poll(() => page.evaluate(() => {
    const sidebar = document.querySelector(".sidebar");
    return Boolean(sidebar && sidebar.querySelectorAll("section").length && sidebar.innerText.includes("日常") && sidebar.innerText.includes("城市交通报"));
  }), { timeout: 10000 }).toBe(true);
  await page.getByRole("button", { name: "收起订阅栏" }).click();
  await expect(page.locator('.feedDot img')).toHaveCount(1, { timeout: 15000 });
  const listSources = await page.locator(".articleRow .byline .source").allTextContents();
  expect(listSources).toEqual(["城市交通报", "海湾新闻"]);
  expect(listSources.every((name) => name.trim().length > 0)).toBe(true);

  const icon = await page.locator(".feedDot img").first().evaluate(async (img) => {
    try { await img.decode(); } catch { /* reported below */ }
    return { src: img.getAttribute("src"), complete: img.complete, width: img.naturalWidth, height: img.naturalHeight };
  });
  expect(icon.src.startsWith("data:image/png;base64,iVBOR")).toBe(true);
  expect(icon.src.includes("base64,image/")).toBe(false);
  expect(icon.width).toBe(16);
  expect(icon.height).toBe(16);
  // The malformed second icon is cleared from the cache and shown as its letter fallback.
  await expect.poll(() => page.evaluate(() => window.mockIcons.iconCalls.includes(2))).toBe(true);
  await expect(page.locator(".feedDot", { hasText: "海" }).locator("img")).toHaveCount(0);
  expect(errors).toEqual([]);
});


const ICON_RED = "image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR42mN4KOtBEmIY1TCqYfhqAADpTUYQfucvGgAAAABJRU5ErkJggg==";
const ICON_GREEN = "image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR42mMQW+xFEmIY1TCqYfhqAAB+RAMQac+IlwAAAABJRU5ErkJggg==";

test("feed icon cache is isolated after logout and account switch", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 393, height: 852 });
  await page.emulateMedia({ colorScheme: "light" });
  await installNativeBoundary(page, { auth, settings, persistStorage: false, enableRecords: true, cacheRoot });
  await page.goto(`${PRODUCTION_URL}#/today`);
  await expect(page.getByRole("button", { name: "订阅侧栏" })).toBeVisible({ timeout: 20000 });
  await page.waitForTimeout(500);

  await page.evaluate(({ red, green }) => {
    const feeds = [
      { id: 1, title: "城市交通报", feed_url: "https://example.test/1.xml", site_url: "https://example.test/1", crawler: false, hide_globally: false, category: { id: 7, title: "日常" }, parsing_error_count: 0 },
    ];
    const categories = [{ id: 7, title: "日常" }];
    const stamp = (seconds) => new Date(Date.now() - seconds * 1000).toISOString();
    const entries = [
      { id: 9301, feed_id: 1, feed: { id: 1, title: feeds[0].title }, title: "账号隔离测试", author: "编辑部", content: "<p>账号图标隔离。</p>", url: "https://example.test/1", status: "unread", starred: false, reading_time: 2, published_at: stamp(1), created_at: stamp(1), changed_at: stamp(1), enclosures: [] },
    ];
    window.iconSwitch = { user: "A", calls: [], iconA: red, iconB: green };
    const raw = window.ToolBox.network.request;
    window.ToolBox.network.request = async (payload) => {
      const url = new URL(payload.url);
      const method = payload.method || "GET";
      if (url.origin !== "https://miniflux.xiaochen.win") return raw(payload);
      const json = (data, status = 200) => ({ status, headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
      const user = window.iconSwitch.user;
      if (url.pathname === "/v1/me") return json({ id: user === "A" ? 7 : 8, username: user === "A" ? "reader" : "reader-b" });
      if (url.pathname === "/v1/feeds" && method === "GET") return json(feeds);
      if (url.pathname === "/v1/categories" && method === "GET") return json(categories);
      if (url.pathname === "/v1/integrations/status") return json({ has_integrations: false });
      if (url.pathname === "/v1/entries" && method === "GET") {
        const status = url.searchParams.getAll("status");
        let list = entries.slice();
        if (status.length) list = list.filter((entry) => status.includes(entry.status));
        if (url.searchParams.get("starred") === "true") list = list.filter((entry) => entry.starred);
        if (url.searchParams.get("starred") === "false") list = list.filter((entry) => !entry.starred);
        const limit = Number(url.searchParams.get("limit")) || 100;
        return json({ total: list.length, entries: list.slice(0, limit) });
      }
      if (url.pathname === "/v1/entries" && method === "PUT") return { status: 204, headers: {}, body: "" };
      if (url.pathname === "/v1/feeds/1/icon") {
        window.iconSwitch.calls.push({ user, feedId: 1 });
        return json({ mime_type: "image/png", data: user === "A" ? window.iconSwitch.iconA : window.iconSwitch.iconB });
      }
      if (method === "GET") return json({});
      return { status: 204, headers: {}, body: "" };
    };
  }, { red: ICON_RED, green: ICON_GREEN });

  async function syncFromSidebar() {
    if (!(await page.locator(".sidebar").count())) {
      await page.getByRole("button", { name: "订阅侧栏" }).click();
    }
    const syncButton = page.getByRole("button", { name: "立即同步" });
    await expect(syncButton).toBeEnabled({ timeout: 15000 });
    await syncButton.click();
    await expect(page.locator(".articleRow")).toHaveCount(1, { timeout: 30000 });
    await page.getByRole("button", { name: "收起订阅栏" }).click();
    await expect(page.locator(".feedDot img")).toHaveCount(1, { timeout: 15000 });
  }

  await syncFromSidebar();
  const srcA = await page.locator(".articleRow .feedDot img").first().getAttribute("src");
  expect(srcA).toBe(`data:${ICON_RED}`);

  // Log out, switch the synthetic server to user B, and sign back in with the same feedId.
  await page.getByRole("button", { name: "订阅侧栏" }).click();
  await page.locator(".sidebar .accountBtn").click();
  await expect(page.locator(".sheetBox .v2Row.danger", { hasText: "退出登录" })).toBeVisible();
  await page.locator(".sheetBox .v2Row.danger", { hasText: "退出登录" }).click();
  await page.getByRole("button", { name: "确认退出" }).click();
  await expect(page.getByRole("heading", { name: "NextFlux" })).toBeVisible({ timeout: 15000 });
  await page.evaluate(() => { window.iconSwitch.user = "B"; });
  await page.locator('input[type="password"]').fill("tok-b");
  await page.locator('button[type="submit"]').click();
  await expect(page.getByRole("button", { name: "订阅侧栏" })).toBeVisible({ timeout: 15000 });
  await page.waitForTimeout(500);

  await syncFromSidebar();
  const srcB = await page.locator(".articleRow .feedDot img").first().getAttribute("src");
  expect(srcB).toBe(`data:${ICON_GREEN}`);
  expect(srcB).not.toBe(`data:${ICON_RED}`);
  const callsB = await page.evaluate(() => window.iconSwitch.calls.filter((call) => call.user === "B"));
  expect(callsB.length).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});
