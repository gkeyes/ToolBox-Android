import { test, expect } from "@playwright/test";
import { PRODUCTION_URL, STORED_SETTINGS, installNativeBoundary } from "./fixtures/startup-native.js";

const auth = { serverUrl: "https://miniflux.xiaochen.win", username: "reader", password: "", userId: 7,
  token: "fixed-synthetic-test-token", authType: "token" };
const settings = { ...STORED_SETTINGS, syncInterval: "0", autoBoardEnabled: false,
  articleListStyle: "cards", cardImageSize: "small", fontSize: 17, titleFontSize: 1.4, showIndicator: false };
const cacheRoot = {
  version: 3, revision: 1, account: { serverUrl: auth.serverUrl, userId: "7" },
  lastSyncTime: null, transaction: null,
  tables: { articles: null, feeds: null, categories: null, feedIcons: null },
};
async function fixTodayTestClock(page) {
  const noon = await page.evaluate(() => new Date(2027, 0, 2, 12, 0, 0, 0).getTime());
  await page.clock.setFixedTime(noon);
}

test.beforeEach(async ({ page }) => {
  await fixTodayTestClock(page);
});

test("new v2.3 UI syncs Miniflux data, opens reader, and marks read", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 393, height: 852 });
  await page.emulateMedia({ colorScheme: "light" });
  await installNativeBoundary(page, { auth, settings, persistStorage: false, enableRecords: true, cacheRoot });
  await page.goto(`${PRODUCTION_URL}#/today`);
  await expect(page.getByRole("button", { name: "订阅侧栏" })).toBeVisible({ timeout: 20000 });

  await page.evaluate(() => {
    const feeds = [
      { id: 1, title: "城市交通报", feed_url: "https://example.test/1.xml", site_url: "https://example.test/1", crawler: false, hide_globally: false, category: { id: 7, title: "日常" }, parsing_error_count: 0, scraper_rules: "", keeplist_rules: "", blocklist_rules: "", rewrite_rules: "" },
      { id: 2, title: "海湾新闻", feed_url: "https://example.test/2.xml", site_url: "https://example.test/2", crawler: false, hide_globally: false, category: { id: 7, title: "日常" }, parsing_error_count: 0, scraper_rules: "", keeplist_rules: "", blocklist_rules: "", rewrite_rules: "" },
    ];
    const categories = [{ id: 7, title: "日常" }];
    const body = `<p>周六开始，海岸线城际列车将在晚间增加两个班次，分别在 22:40 和 23:30 从南站发车。</p>
      <h2>赶末班车，多了些余地</h2><p>以往从剧场散场，沿着海滨大道走到车站，往往只剩几分钟。调整以后，即使错过第一班夜车，也还有另一班可以选择。</p>
      <p>夜班列车仍从南站的二号站台发车。乘客可以在进站大厅查看列车时刻，也可以从站内的电子屏确认检票口。</p>`;
    const titles = [
      ["海岸线城际本周六起加开两班夜车，末班车延至 23:30", 1],
      ["城南美术馆新展：用三十张底片拼出老街的夏天", 2],
      ["换上电子纸一个月，我还会随身带纸质书吗？", 1],
      ["把最后一班车往后挪，真的能留住夜归人吗？", 2],
      ["雨后骑行笔记：绕湖绿道的三个新入口", 1],
      ["港口书店的灯，终于亮到了午夜", 2],
    ];
    const stamp = (seconds) => new Date(Date.now() - seconds * 1000).toISOString();
    const entries = titles.map(([title, feedId], i) => ({
      id: 9101 + i, feed_id: feedId, feed: { id: feedId, title: feeds[feedId - 1].title },
      title, author: "编辑部", content: i === 0 ? body : `<p>${title}。</p>`,
      url: `https://example.test/reader/${i}`, status: "unread", starred: i < 2,
      reading_time: 3, published_at: stamp(i + 1), created_at: stamp(i + 1),
      changed_at: stamp(i + 1), enclosures: [],
    }));
    const calls = [];
    window.mockFeed = { calls, writes: [] };
    const raw = window.ToolBox.network.request;
    window.ToolBox.network.request = async (payload) => {
      const url = new URL(payload.url);
      const method = payload.method || "GET";
      calls.push([method, url.pathname, url.search]);
      const json = (data, status = 200) => ({ status, headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
      if (url.origin !== "https://miniflux.xiaochen.win") return raw(payload);
      if (url.pathname === "/v1/me") return json({ id: 7, username: "reader", is_admin: false });
      if (url.pathname === "/v1/feeds" && method === "GET") return json(feeds);
      if (url.pathname === "/v1/categories" && method === "GET") return json(categories);
      if (url.pathname === "/v1/integrations/status") return json({ has_integrations: false });
      if (url.pathname === "/v1/entries" && method === "GET") {
        const status = url.searchParams.getAll("status");
        let list = entries.slice();
        if (status.length) list = list.filter((e) => status.includes(e.status));
        if (url.searchParams.get("starred") === "true") list = list.filter((e) => e.starred);
        if (url.searchParams.get("starred") === "false") list = list.filter((e) => !e.starred);
        const asc = url.searchParams.get("direction") === "asc";
        list.sort((a, b) => asc ? a.id - b.id : b.id - a.id);
        const after = Number(url.searchParams.get("after_entry_id"));
        const before = Number(url.searchParams.get("before_entry_id"));
        if (after > 0) list = list.filter((e) => e.id > after);
        if (before > 0) list = list.filter((e) => e.id < before);
        const limit = Number(url.searchParams.get("limit")) || 100;
        const total = list.length;
        list = list.slice(0, limit);
        return json({ total, entries: list });
      }
      if (url.pathname === "/v1/entries" && method === "PUT") {
        window.mockFeed.writes.push({ path: url.pathname, body: payload.body });
        return { status: 204, headers: {}, body: "" };
      }
      if (/^\/v1\/feeds\/\d+\/entries$/.test(url.pathname)) return json({ total: 0, entries: [] });
      if (method === "GET" && /\/icon$/.test(url.pathname)) return { status: 404, headers: {}, body: "" };
      if (method === "PUT" || method === "POST" || method === "DELETE") return { status: 204, headers: {}, body: "" };
      return json({});
    };
  });

  // Wait for the failed initial auto sync, then trigger a manual sync from the sidebar.
  await page.waitForTimeout(600);
  await page.getByRole("button", { name: "订阅侧栏" }).click();
  const syncBtn = page.getByRole("button", { name: "立即同步" });
  await expect(syncBtn).toBeEnabled({ timeout: 15000 });
  await syncBtn.click();
  await expect(page.locator(".articleRow")).toHaveCount(6, { timeout: 30000 });
  await page.getByRole("button", { name: "收起订阅栏" }).click();
  await expect(page.getByRole("dialog", { name: "订阅侧栏" })).toHaveCount(0);
  await page.screenshot({ path: "/tmp/newui-shots/06-synced-list.png" });

  await page.locator(".articleRow").first().click();
  await expect(page).toHaveURL(/#\/today\/article\/9101$/);
  await expect(page.locator("h1.articleTitle")).toContainText("海岸线城际");
  await expect(page.locator(".articleScroll h2").first()).toContainText("赶末班车");
  await expect.poll(() => page.evaluate(() => window.mockFeed.writes.length)).toBeGreaterThan(0);
  await page.screenshot({ path: "/tmp/newui-shots/07-synced-reader.png" });

  expect(errors).toEqual([]);
  console.log(await page.evaluate(() => JSON.stringify({ calls: window.mockFeed.calls.slice(0, 12), writes: window.mockFeed.writes })));
});
