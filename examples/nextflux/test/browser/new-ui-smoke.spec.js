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
const sample = [
  "海岸线城际本周六起加开两班夜车，末班车延至 23:30",
  "城南美术馆新展：用三十张底片拼出老街的夏天",
  "换上电子纸一个月，我还会随身带纸质书吗？",
  "把最后一班车往后挪，真的能留住夜归人吗？",
  "雨后骑行笔记：绕湖绿道的三个新入口",
  "港口书店的灯，终于亮到了午夜",
];

async function fixTodayTestClock(page) {
  const noon = await page.evaluate(() => new Date(2027, 0, 2, 12, 0, 0, 0).getTime());
  await page.clock.setFixedTime(noon);
}

async function prepare(page) {
  await fixTodayTestClock(page);
  await page.setViewportSize({ width: 393, height: 852 });
  await page.emulateMedia({ colorScheme: "light" });
  await installNativeBoundary(page, { auth, settings, persistStorage: true, enableRecords: true, cacheRoot });
  await page.goto(`${PRODUCTION_URL}#/today`);
  await expect(page.getByRole("button", { name: "订阅侧栏" })).toBeVisible({ timeout: 20000 });
  await expect.poll(() => page.evaluate(async () => !(await import("/src/stores/syncStore.js")).isSyncing.get())).toBe(true);
  await page.evaluate(async ({ sample }) => {
    const db = await import("/src/db/storage.js");
    const { loadFeeds } = await import("/src/stores/feedsStore.js");
    const sources = ["城市交通报", "海湾新闻", "慢行日记", "城事周刊", "展览手册", "夜读"];
    await db.addFeeds(sources.map((title, i) => ({ id: i + 1, title, categoryId: 7, hide_globally: false })));
    await db.addCategory({ id: 7, title: "日常" });
    const time = (seconds) => new Date(Date.now() - seconds * 1000).toISOString();
    const content = `<p>周六开始，海岸线城际列车将在晚间增加两个班次，分别在 22:40 和 23:30 从南站发车。</p>
      <h2>赶末班车，多了些余地</h2><p>以往从剧场散场，沿着海滨大道走到车站，往往只剩几分钟。调整以后，即使错过第一班夜车，也还有另一班可以选择。</p>
      <p>夜班列车仍从南站的二号站台发车。乘客可以在进站大厅查看列车时刻，也可以从站内的电子屏确认检票口。</p>`;
    await db.addArticles(sample.map((title, i) => ({
      id: 9101 + i, title, feedId: i + 1, author: "编辑部", reading_time: 3,
      content: i === 0 ? content + "<p>具体车次以站内公告为准。</p>" : `<p>${title}。</p>`,
      url: `https://example.test/reader/${i}`, status: "unread", starred: i < 2 ? 1 : 0,
      published_at: time(i + 1), created_at: time(i + 1),
    })));
    await loadFeeds();
  }, { sample });
}

// A visible drawer can still be sliding. Its rows start later, once
// IntersectionObserver sees them, so wait for consecutive settled frames.
async function captureSettled(page, filename) {
  await page.evaluate(async () => {
    let settledFrames = 0;
    while (settledFrames < 3) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const moving = document.getAnimations().some((a) =>
        (a.pending || a.playState === "running") && Number.isFinite(a.effect?.getComputedTiming().endTime));
      settledFrames = moving ? 0 : settledFrames + 1;
    }
  });
  await page.screenshot({ path: `/tmp/newui-shots/${filename}` });
}

test("new v2.3 UI: list, reader, sidebar, settings render from old cache", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await prepare(page);
  await expect(page.locator(".articleRow")).toHaveCount(6, { timeout: 15000 });
  await captureSettled(page, "01-list.png");

  await page.locator(".articleRow").first().click();
  await expect(page).toHaveURL(/#\/today\/article\/9101$/);
  await expect(page.locator("h1.articleTitle")).toContainText("海岸线城际");
  await expect(page.locator(".copy .articleScroll, .articleScroll")).toBeVisible();
  await expect(page.locator(".articleScroll h2").first()).toContainText("赶末班车");
  await captureSettled(page, "02-reader.png");

  await page.getByRole("button", { name: "阅读外观" }).click();
  await expect(page.getByRole("heading", { name: "阅读外观" })).toBeVisible();
  await captureSettled(page, "03-appearance.png");
  await page.getByRole("button", { name: "关闭" }).click();

  await page.getByRole("button", { name: "返回" }).click();
  await expect(page).toHaveURL(/#\/today$/);
  await page.getByRole("button", { name: "订阅侧栏" }).click();
  await expect(page.getByRole("dialog", { name: "订阅侧栏" })).toBeVisible();
  await captureSettled(page, "04-sidebar.png");
  await expect(page.getByRole("dialog", { name: "订阅侧栏" }).getByText("城市交通报")).toBeVisible();

  await page.getByRole("button", { name: "设置" }).click();
  await expect(page.locator(".sheetBox")).toBeVisible();
  await expect(page.getByText("外观")).toBeVisible();
  await captureSettled(page, "05-settings.png");

  expect(errors).toEqual([]);
});

test("reader drag interruption, back and sheet dismissal keep their own navigation scope", async ({ page }) => {
  await prepare(page);
  const reader = page.locator(".nf-pane-reader");
  const list = page.locator(".nf-pane-list");
  const sheet = page.locator(".sheetBox");
  const position = async (el) => (await el.boundingBox())?.x;
  await page.locator(".articleRow").first().click();
  await page.getByRole("button", { name: "阅读外观" }).click();
  await expect(sheet).toBeVisible();
  const clipped = await page.locator(".sheetBody > .v2Group").evaluateAll((groups) =>
    groups.filter((group) => group.scrollHeight > group.clientHeight + 1).length);
  expect(clipped).toBe(0);
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(reader).toBeVisible();

  const cdp = await page.context().newCDPSession(page);
  const send = (type, ...touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
  const finger = (x) => ({ x, y: 383, id: 1 });
  await send("touchStart", finger(55));
  await send("touchMove", finger(172));
  await expect.poll(() => position(reader)).toBeGreaterThan(100);
  await send("touchStart", finger(172), { x: 140, y: 520, id: 2 });
  await send("touchEnd");
  await expect.poll(() => position(reader)).toBe(0);
  await expect.poll(() => position(list)).toBe(0);

  await send("touchStart", finger(55));
  await send("touchMove", finger(289));
  await send("touchEnd");
  await expect(reader).toHaveCount(0);
  await expect(page).toHaveURL(/#\/today$/);
  await expect.poll(() => position(list)).toBe(0);
  await cdp.detach();
});

test("the reader starts a fresh pull or right swipe after a missed touch end", async ({ page }) => {
  await prepare(page);
  await page.locator(".articleRow").first().click();
  const reader = page.locator(".nf-pane-reader");
  await expect(reader.locator('[data-reading-complete="true"]')).toBeAttached();
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", {
    type, touchPoints: type === "touchEnd" ? [] : [{ id: 0, x, y }],
  });
  const skipEnd = () => page.evaluate(() => window.addEventListener(
    "touchend", (event) => event.stopImmediatePropagation(), { capture: true, once: true },
  ));
  const next = reader.locator(".nextRow");
  await next.scrollIntoViewIfNeeded();
  const box = await next.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const progress = () => next.evaluate(node => Number(node.style.getPropertyValue("--pull-p")));
  await touch("touchStart", x, y);
  await touch("touchMove", x, y - 54);
  await expect.poll(progress).toBeGreaterThan(0);
  await skipEnd();
  await touch("touchEnd");
  await touch("touchStart", x, y);
  await expect.poll(progress).toBe(0);
  for (const distance of [20, 55, 95, 145]) await touch("touchMove", x, y - distance);
  await touch("touchEnd");
  await expect(page).toHaveURL(/#\/today\/article\/9102$/);
  await expect(reader.locator('[data-reading-complete="true"]')).toBeAttached();

  await touch("touchStart", 225, 440);
  await touch("touchMove", 255, 440);
  await expect(page.locator("html")).toHaveAttribute("data-nf-moving", "true");
  await skipEnd();
  await touch("touchEnd");
  await touch("touchStart", 35, 325);
  for (const distance of [16, 55, 100, 190]) await touch("touchMove", 35 + distance, 325);
  await touch("touchEnd");
  await expect(page).toHaveURL(/#\/today$/);
  await expect(page.locator("html")).not.toHaveAttribute("data-nf-moving");
  await cdp.detach();
});

test("a committed reader exit settles on background even if the animation never finishes", async ({ page }) => {
  await prepare(page);
  await page.locator(".articleRow").first().click();
  const reader = page.locator(".nf-pane-reader");
  await expect(reader.locator('[data-reading-complete="true"]')).toBeAttached();
  // A hung WebView animation must not undo a back action already accepted.
  await reader.evaluate(pane => {
    pane.animate = () => ({ finished: new Promise(() => {}), cancel() {} });
    pane.querySelector('button[aria-label="返回"]').click();
    if (!pane.inert) throw new Error("Expected a pending reader exit");
    window.dispatchEvent(new Event("blur"));
  });
  await expect(page).toHaveURL(/#\/today$/);
  await expect(reader).toHaveCount(0);
  await expect(page.locator("html")).not.toHaveAttribute("data-nf-moving");
  await page.locator(".articleRow").first().tap();
  await expect(reader).toBeVisible();
  await expect(reader).not.toHaveAttribute("inert");
});

test("a sheet accepts the first drag after a missed touch end reuses the same touch ID", async ({ page }) => {
  await prepare(page);
  await page.locator(".articleRow").first().click();
  await page.getByRole("button", { name: "阅读外观" }).click();
  const sheet = page.locator(".sheetBox");
  const handle = sheet.locator(".sheetHandle");
  await expect(sheet).toBeVisible();
  // Let the 290ms sheet entrance finish before measuring the drag origin.
  await page.waitForTimeout(350);
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", {
    type, touchPoints: type === "touchEnd" ? [] : [{ id: 0, x, y }],
  });
  const center = async () => {
    await expect(handle).toBeVisible();
    const box = await handle.boundingBox();
    return [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)];
  };
  const [x, y] = await center();
  await touch("touchStart", x, y);
  await touch("touchMove", x, y + 35);
  await expect.poll(() => sheet.evaluate(el => el.style.transform)).toContain("35px");
  await page.evaluate(() => window.addEventListener(
    "touchend", (event) => event.stopImmediatePropagation(), { capture: true, once: true },
  ));
  await touch("touchEnd");
  const [nextX, nextY] = await center();
  await touch("touchStart", nextX, nextY);
  await touch("touchMove", nextX, nextY + 22);
  await expect.poll(() => sheet.evaluate(el => el.style.transform)).toContain("22px");
  await touch("touchEnd");
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(page.locator(".nf-pane-reader")).toBeVisible();
  await cdp.detach();
});

test("starred view never exposes unscoped mark-all", async ({ page }) => {
  await prepare(page);
  await page.getByRole("button", { name: "订阅侧栏" }).click();
  await page.locator(".navline").filter({ hasText: "收藏" }).click();
  await page.getByRole("button", { name: "列表更多" }).click();
  await expect(page.locator(".sheetBox")).toBeVisible();
  await expect(page.locator(".sheetBox")).not.toContainText("全部标为已读");
});

test("list filter stays globally unified across feed/category/Today navigation", async ({ page }) => {
  await prepare(page);
  const scopeFilter = async () => {
    await page.locator(".scopeTitle").click();
    const sheet = page.locator('.sheetBox[aria-label="显示与视图"]');
    await expect(sheet).toBeVisible();
    const selectedTab = sheet.locator('[aria-label="文章筛选"] [role="tab"][aria-selected="true"]');
    const selected = await selectedTab.innerText();
    await selectedTab.click();
    await expect(sheet).toHaveCount(0);
    return selected.trim();
  };
  const openSidebar = async () => {
    await page.getByRole("button", { name: "订阅侧栏" }).click();
    await expect(page.locator(".sidebar")).toBeVisible();
    await page.waitForTimeout(250);
  };
  const clickSidebar = async (text) => {
    await openSidebar();
    await page.locator(".sidebar .navline", { hasText: text }).first().click();
    await page.waitForTimeout(450);
  };

  expect(await scopeFilter()).toBe("未读");
  await clickSidebar("城市交通报");
  await expect(page.locator(".scopeTitle")).toContainText("城市交通报");
  expect(await scopeFilter()).toBe("未读");

  // Explicitly switch to all in a feed; another feed and a category keep it.
  await page.locator(".scopeTitle").click();
  await page.locator('.sheetBox[aria-label="显示与视图"]').getByRole("tab", { name: "全部" }).click();
  await clickSidebar("海湾新闻");
  await expect(page.locator(".scopeTitle")).toContainText("海湾新闻");
  expect(await scopeFilter()).toBe("全部");
  await clickSidebar("日常");
  await expect(page.locator(".scopeTitle")).toContainText("日常");
  expect(await scopeFilter()).toBe("全部");

  // Switching back to Today preserves the globally chosen filter instead of resetting.
  await clickSidebar("今日");
  await expect(page.locator(".scopeTitle")).toContainText("今日全部");
  expect(await scopeFilter()).toBe("全部");

  // Unread also remains global across Today -> category -> feed.
  await page.locator(".scopeTitle").click();
  await page.locator('.sheetBox[aria-label="显示与视图"]').getByRole("tab", { name: "未读" }).click();
  await expect(page.locator(".scopeTitle")).toContainText("今日未读");
  await clickSidebar("日常");
  expect(await scopeFilter()).toBe("未读");
  await clickSidebar("城市交通报");
  expect(await scopeFilter()).toBe("未读");

  // Opening the dedicated Starred view is a temporary scope, not a global filter switch.
  await clickSidebar("收藏");
  await expect(page.locator(".scopeTitle")).toContainText("我的收藏");
  await page.locator('button[aria-label="搜索"]').click();
  await expect(page.locator('input[aria-label="搜索"]')).toBeVisible();
  await page.locator('button[aria-label="返回今日"]').click();
  await expect(page.locator(".scopeTitle")).toContainText("今日未读");
  expect(await scopeFilter()).toBe("未读");

  // The same round trip under All keeps Today on All; the sidebar label follows the filter.
  await page.locator(".scopeTitle").click();
  await page.locator('.sheetBox[aria-label="显示与视图"]').getByRole("tab", { name: "全部" }).click();
  await expect(page.locator(".scopeTitle")).toContainText("今日全部");
  await openSidebar();
  await expect(page.locator(".sidebar .navline", { hasText: "全部文章" }).first()).toBeVisible();
  await page.locator(".sidebar .navline", { hasText: "收藏" }).first().click();
  await page.waitForTimeout(450);
  await page.locator('button[aria-label="搜索"]').click();
  await expect(page.locator('input[aria-label="搜索"]')).toBeVisible();
  await page.locator('button[aria-label="返回今日"]').click();
  await expect(page.locator(".scopeTitle")).toContainText("今日全部");
  expect(await scopeFilter()).toBe("全部");
});

test("sidebar accordion keeps one group open until defaultExpandCategory enables multi-open", async ({ page }) => {
  await prepare(page);
  await page.evaluate(async () => {
    const db = await import("/src/db/storage.js");
    const fs = await import("/src/stores/feedsStore.js");
    await db.addCategory({ id: 8, title: "科技" });
    // Move two existing feed rows into the new category so both groups have unread entries.
    await db.addFeeds([
      { id: 5, title: "展览手册", categoryId: 8, hide_globally: false },
      { id: 6, title: "夜读", categoryId: 8, hide_globally: false },
    ]);
    await fs.loadFeeds();
    // Simulate historical persisted state with multiple groups expanded.
    fs.categoryExpandedState.set({ 7: true, 8: true });
  });
  await page.getByRole("button", { name: "订阅侧栏" }).click();
  await expect(page.locator(".sidebar")).toBeVisible();
  await page.waitForTimeout(350);

  // Only the first historically expanded group renders open when accordion is on.
  await expect(page.locator(".sidebar .navline.sub", { hasText: "城市交通报" })).toBeVisible();
  await expect(page.locator(".sidebar .navline.sub", { hasText: "展览手册" })).toHaveCount(0);

  // Expanding 科技 collapses 日常.
  await page.locator('.sidebar button[aria-label="展开科技"]').click();
  await expect(page.locator(".sidebar .navline.sub", { hasText: "展览手册" })).toBeVisible();
  await expect(page.locator(".sidebar .navline.sub", { hasText: "城市交通报" })).toHaveCount(0);

  // Clicking the open group closes it completely.
  await page.locator('.sidebar button[aria-label="收起科技"]').click();
  await expect(page.locator(".sidebar .navline.sub")).toHaveCount(0);

  // Enabling “默认展开全部分组” clears per-group state and expands every group.
  await page.locator('.sbFoot button[aria-label="设置"]').click();
  await expect(page.locator(".sheetBox")).toBeVisible();
  await page.locator(".sheetBody .v2Row", { hasText: "外观" }).first().click();
  const multiSwitch = page.getByRole("switch", { name: "默认展开全部分组" });
  await expect(multiSwitch).toHaveAttribute("aria-checked", "false");
  await multiSwitch.click();
  await expect(multiSwitch).toHaveAttribute("aria-checked", "true");
  await expect.poll(() => page.evaluate(async () => (await import("/src/stores/feedsStore.js")).categoryExpandedState.get())).toEqual({});
  await page.locator('.sheetBox button[aria-label="关闭"]').click();

  await page.getByRole("button", { name: "订阅侧栏" }).click();
  await expect(page.locator(".sidebar")).toBeVisible();
  await page.waitForTimeout(350);
  await expect(page.locator(".sidebar .navline.sub", { hasText: "城市交通报" })).toBeVisible();
  await expect(page.locator(".sidebar .navline.sub", { hasText: "展览手册" })).toBeVisible();

  // In multi-open mode one group can collapse without closing the other.
  await page.locator('.sidebar button[aria-label="收起日常"]').click();
  await expect(page.locator(".sidebar .navline.sub", { hasText: "城市交通报" })).toHaveCount(0);
  await expect(page.locator(".sidebar .navline.sub", { hasText: "展览手册" })).toBeVisible();
});

test("sidebar restores its scroll position after navigating to a feed and reopening", async ({ page }) => {
  await prepare(page);
  await page.evaluate(async () => {
    const db = await import("/src/db/storage.js");
    const fs = await import("/src/stores/feedsStore.js");
    await db.addFeeds(Array.from({ length: 28 }, (_, i) => ({
      id: 30 + i,
      title: `滚动订阅 ${String(i + 1).padStart(2, "0")}`,
      categoryId: 7,
      hide_globally: false,
    })));
    await fs.loadFeeds();
    const { filter } = await import("/src/stores/articleFilter.js");
    filter.set("all");
  });
  await page.waitForTimeout(250);
  await page.getByRole("button", { name: "订阅侧栏" }).click();
  await expect(page.locator(".sidebar")).toBeVisible();
  await page.waitForTimeout(350);

  const savedTop = await page.locator(".sbScroll").evaluate((node) => {
    node.scrollTop = node.scrollHeight - node.clientHeight;
    node.dispatchEvent(new Event("scroll"));
    return node.scrollTop;
  });
  expect(savedTop).toBeGreaterThan(120);
  await page.waitForTimeout(100);
  await page.locator(".sidebar .navline.sub").last().evaluate((el) => el.click());
  await expect(page).toHaveURL(/#\/feed\//);
  await page.waitForTimeout(450);
  await page.getByRole("button", { name: "订阅侧栏" }).click();
  await expect(page.locator(".sidebar")).toBeVisible();
  await page.waitForTimeout(100);
  const restoredTop = await page.locator(".sbScroll").evaluate((node) => node.scrollTop);
  expect(Math.abs(restoredTop - savedTop)).toBeLessThanOrEqual(1);
});

test("manual starred filter survives external hash updates and dedicated Starred still restores it", async ({ page }) => {
  await prepare(page);
  const pickFilter = async (name) => {
    await page.locator(".scopeTitle").click();
    const sheet = page.locator('.sheetBox[aria-label="显示与视图"]');
    await expect(sheet).toBeVisible();
    await sheet.getByRole("tab", { name }).click();
    await expect(sheet).toHaveCount(0);
  };
  await pickFilter("收藏");
  await expect(page.locator(".scopeTitle")).toContainText("今日收藏");
  await expect(page.locator(".articleRow")).toHaveCount(2);

  // An external hash change must not mistake the user's explicit 收藏 filter
  // for the temporary override used by the dedicated #/starred route.
  await page.evaluate(() => { location.hash = "#/today/article/9101"; });
  await expect(page.locator("h1.articleTitle")).toContainText("海岸线城际");
  await page.getByRole("button", { name: "返回" }).click();
  await expect(page).toHaveURL(/#\/today$/);
  await expect(page.locator(".scopeTitle")).toContainText("今日收藏");
  await expect(page.locator(".articleRow")).toHaveCount(2);

  // Choosing 未读 again and visiting the dedicated Starred view temporarily
  // swaps the list, then leaving it restores the user's own 未读 choice.
  await pickFilter("未读");
  await expect(page.locator(".scopeTitle")).toContainText("今日未读");
  await page.getByRole("button", { name: "订阅侧栏" }).click();
  await expect(page.locator(".sidebar")).toBeVisible();
  await page.locator(".sidebar .navline", { hasText: "收藏" }).first().click();
  await expect(page.locator(".scopeTitle")).toContainText("我的收藏");
  await page.locator('button[aria-label="搜索"]').click();
  await expect(page.locator('input[aria-label="搜索"]')).toBeVisible();
  await page.locator('button[aria-label="返回今日"]').click();
  await expect(page.locator(".scopeTitle")).toContainText("今日未读");
});

test("sidebar accordion prefers the active feed's category when persisted state has multiple groups", async ({ page }) => {
  await prepare(page);
  await page.evaluate(async () => {
    const db = await import("/src/db/storage.js");
    const fs = await import("/src/stores/feedsStore.js");
    await db.addCategory({ id: 8, title: "科技" });
    await db.addFeeds([
      { id: 5, title: "展览手册", categoryId: 8, hide_globally: false },
      { id: 6, title: "夜读", categoryId: 8, hide_globally: false },
    ]);
    await fs.loadFeeds();
    fs.categoryExpandedState.set({ 7: true, 8: true });
    location.hash = "#/feed/5";
  });
  await expect(page.locator(".scopeTitle")).toContainText("展览手册");
  await page.waitForTimeout(250);
  await page.getByRole("button", { name: "订阅侧栏" }).click();
  await expect(page.locator(".sidebar")).toBeVisible();
  await page.waitForTimeout(350);
  await expect(page.locator(".sidebar .navline.sub", { hasText: "夜读" })).toBeVisible();
  await expect(page.locator(".sidebar .navline.sub", { hasText: "城市交通报" })).toHaveCount(0);
});

test("sidebar scroll restore corrects to the visible feed anchor after layout growth", async ({ page }) => {
  await prepare(page);
  await page.evaluate(async () => {
    const db = await import("/src/db/storage.js");
    const fs = await import("/src/stores/feedsStore.js");
    await db.addFeeds(Array.from({ length: 28 }, (_, i) => ({
      id: 30 + i,
      title: `锚点订阅 ${String(i + 1).padStart(2, "0")}`,
      categoryId: 7,
      hide_globally: false,
    })));
    await fs.loadFeeds();
    const { filter } = await import("/src/stores/articleFilter.js");
    filter.set("all");
  });
  await page.waitForTimeout(250);
  await page.getByRole("button", { name: "订阅侧栏" }).click();
  await expect(page.locator(".sidebar")).toBeVisible();
  await page.waitForTimeout(350);

  const saved = await page.evaluate(() => {
    const node = document.querySelector(".sbScroll");
    node.scrollTop = node.scrollHeight - node.clientHeight;
    node.dispatchEvent(new Event("scroll"));
    const rect = node.getBoundingClientRect();
    const anchor = [...node.querySelectorAll('[data-row-key^="feed-"]')]
      .find((el) => el.getBoundingClientRect().bottom > rect.top + 1);
    return {
      top: node.scrollTop,
      key: anchor?.dataset.rowKey || "",
      offset: anchor ? anchor.getBoundingClientRect().top - rect.top : null,
    };
  });
  expect(saved.key).not.toBe("");
  await page.waitForTimeout(100);

  // Close the drawer without scrolling it, then add vertical space above the
  // anchor so the same anchor would otherwise shift by ~120px on reopen.
  await page.locator('.sidebar button[aria-label="收起订阅栏"]').click();
  await expect(page.locator(".sidebar")).toHaveCount(0);
  await page.waitForTimeout(200);
  await page.addStyleTag({ content: ".sbScroll { padding-top: 120px !important; }" });
  await page.getByRole("button", { name: "订阅侧栏" }).click();
  await expect(page.locator(".sidebar")).toBeVisible();
  await page.waitForTimeout(350);

  const restored = await page.evaluate(({ key }) => {
    const node = document.querySelector(".sbScroll");
    const rect = node.getBoundingClientRect();
    const anchor = node.querySelector(`[data-row-key="${key}"]`);
    return {
      top: node.scrollTop,
      offset: anchor ? anchor.getBoundingClientRect().top - rect.top : null,
    };
  }, { key: saved.key });
  // Re-anchoring stops once the visible row is within its 8px convergence
  // deadband (Sidebar.jsx applyAnchor), and CI font metrics add a few pixels.
  expect(Math.abs(restored.offset - saved.offset)).toBeLessThanOrEqual(8);
  expect(restored.top).toBeGreaterThan(saved.top + 90);
});

test("pull-to-next commits immediately from the bottom scroller and protects same-gesture flings", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await prepare(page);
  await page.setViewportSize({ width: 393, height: 420 });
  const openFirst = async () => {
    await page.locator(".articleRow").first().click();
    await expect(page.locator("h1.articleTitle")).toContainText("海岸线城际");
    await expect(page.locator(".articleScroll")).toBeVisible();
    await expect(page.locator('.articleScroll [data-reading-complete="true"]').first()).toBeAttached();
    await page.evaluate(() => {
      const sc = document.querySelector(".articleScroll");
      const host = sc.querySelector(".copy") || sc;
      const filler = document.createElement("div");
      filler.id = "pull-test-filler";
      filler.style.height = "1400px";
      filler.textContent = "拉到底部继续阅读";
      host.append(filler);
    });
    await page.waitForTimeout(150);
  };
  await openFirst();
  const scrollEl = page.locator(".articleScroll");
  const row = page.locator(".nextRow");
  await expect(row).toHaveCount(1);
  await scrollEl.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await page.waitForTimeout(120);

  const box = await scrollEl.boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const send = (type, ...points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });
  const x = Math.round(box.x + box.width * 0.5);
  const startY = Math.round(box.y + box.height * 0.45);
  const fingerAt = (dy) => ({ x, y: startY - dy, id: 1 });

  // Pulling up 130px in one gesture arms the row without any 220ms hold.
  await send("touchStart", fingerAt(0));
  await send("touchMove", fingerAt(60));
  await expect(row).toContainText("继续上拉");
  await send("touchMove", fingerAt(130));
  await expect(row).toContainText("松手进入下一篇");
  await send("touchEnd");
  await expect(page).toHaveURL(/#\/today\/article\/9102$/, { timeout: 5000 });

  // Returning to the first article: a drag that merely reaches the bottom
  // mid-gesture must not switch (no accidental fling-to-next).
  await page.getByRole("button", { name: "返回" }).click();
  await expect(page).toHaveURL(/#\/today$/);
  await expect.poll(() => page.locator(".articleRow").count()).toBeGreaterThan(0);
  await page.locator(".articleRow").first().click();
  await expect(page.locator(".articleScroll")).toBeVisible();
  await expect(page.locator('.articleScroll [data-reading-complete="true"]').first()).toBeAttached();
  const guardHash = page.url();
  await page.evaluate(() => {
    const sc = document.querySelector(".articleScroll");
    const host = sc.querySelector(".copy") || sc;
    const filler = document.createElement("div");
    filler.id = "pull-test-filler";
    filler.style.height = "1400px";
    filler.textContent = "拉到底部继续阅读";
    host.append(filler);
  });
  await page.waitForTimeout(150);
  await expect(page.locator(".nextRow")).toHaveCount(1);
  await scrollEl.evaluate((el) => { el.scrollTop = 0; });
  await page.waitForTimeout(120);
  const box2 = await scrollEl.boundingBox();
  const x2 = Math.round(box2.x + box2.width * 0.5);
  const y2 = Math.round(box2.y + box2.height * 0.5);
  await send("touchStart", { x: x2, y: y2, id: 1 });
  await page.evaluate(() => {
    const el = document.querySelector(".articleScroll");
    el.scrollTop = el.scrollHeight;
    el.dispatchEvent(new Event("scroll"));
  });
  await send("touchMove", { x: x2, y: y2 - 90, id: 1 });
  await send("touchMove", { x: x2, y: y2 - 150, id: 1 });
  await send("touchEnd");
  await page.waitForTimeout(350);
  await expect(page).toHaveURL(guardHash);
  await expect(page.locator(".nextRow")).toHaveCount(1);

  // At the bottom, pulling past the threshold and then pulling back cancels.
  await scrollEl.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await page.waitForTimeout(120);
  const box3 = await scrollEl.boundingBox();
  const x3 = Math.round(box3.x + box3.width * 0.5);
  const y3 = Math.round(box3.y + box3.height * 0.45);
  const at3 = (dy) => ({ x: x3, y: y3 - dy, id: 1 });
  await send("touchStart", at3(0));
  await send("touchMove", at3(140));
  await expect(page.locator(".nextRow")).toContainText("松手进入下一篇");
  await send("touchMove", at3(60));
  await expect(page.locator(".nextRow")).not.toContainText("松手进入下一篇");
  await send("touchEnd");
  await page.waitForTimeout(350);
  await expect(page).toHaveURL(guardHash);
  await expect(page.locator(".nextRow")).not.toHaveClass(/pull/);
  await cdp.detach();
  expect(errors).toEqual([]);
});

test("pull-to-next keeps the last drag frame and reveals one ready page, even with a delayed read", async ({ page }) => {
  await prepare(page);
  await page.locator(".articleRow").first().click();
  await page.locator('[data-reading-complete="true"]').first().waitFor();
  const row = page.locator(".nextRow");
  await row.scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
  await page.evaluate(() => {
    const records = window.ToolBox.storage.records;
    const read = records.get.bind(records);
    records.get = async (request) => {
      if (request.ids.some(id => String(id).includes("9102"))) {
        await new Promise(resolve => setTimeout(resolve, 60));
      }
      return read(request);
    };
    const start = document.startViewTransition.bind(document);
    document.startViewTransition = (update) => {
      const transition = start(update);
      transition.ready.then(() => {
        window.turnResult = {
          ready: Boolean(document.querySelector('[data-font-article-id="9102"][data-reading-ready="true"]')),
          animated: document.getAnimations().some(animation => animation.animationName === "nfEnter"),
          readers: document.querySelectorAll(".articleScroll").length,
        };
      }, () => { window.turnResult = "skipped"; });
      return transition;
    };
  });
  const cdp = await page.context().newCDPSession(page);
  const box = await row.boundingBox();
  const send = (type, dy) => cdp.send("Input.dispatchTouchEvent", {
    type, touchPoints: dy == null ? [] : [{ x: box.x + 50, y: box.y + 40 - dy, id: 1 }],
  });
  await send("touchStart", 0);
  await send("touchMove", 60);
  await send("touchMove", 130);
  await expect(row).toHaveClass(/pull/);
  const before = await page.evaluate(() => {
    const positions = () => [".copy", ".nextRow"].map(selector => document.querySelector(selector).getBoundingClientRect().top);
    window.addEventListener("touchend", () => { window.releaseFrame = positions(); }, { once: true });
    return positions();
  });
  await send("touchEnd");
  expect(await page.evaluate(() => window.releaseFrame)).toEqual(before);
  await expect.poll(() => page.evaluate(() => window.turnResult)).toEqual({ ready: true, animated: true, readers: 1 });
  await expect(page.locator("html")).not.toHaveAttribute("data-nf-turn", "true");
  await expect(page).toHaveURL(/#\/today\/article\/9102$/);
  await expect(page.locator(".articleScroll")).toHaveJSProperty("scrollTop", 0);
  await cdp.detach();
});

test("AI model refresh ignores a late catalog after its endpoint changes", async ({ page }) => {
  await prepare(page);
  await page.getByRole("button", { name: "订阅侧栏" }).click();
  await expect(page.locator(".sidebar")).toBeVisible();
  await page.locator('.sbFoot button[aria-label="设置"]').click();
  await expect(page.locator(".sheetBox")).toBeVisible();
  await page.locator(".sheetBody .v2Row", { hasText: "AI 配置" }).first().click();
  const box = page.locator('.sheetBox[aria-label="AI 配置"]');
  await expect(box).toBeVisible();
  await page.evaluate(() => {
    const calls = [];
    const payloads = new Map();
    const encoder = new TextEncoder();
    let seq = 0;
    window.__aiCalls = calls;
    window.__resolveAi = (index, models) => {
      const call = calls[index];
      const id = `ai-test-stream-${++seq}`;
      payloads.set(id, JSON.stringify({ data: models }));
      call.resolve({ streamId: id, status: 200 });
    };
    window.ToolBox.network = {
      openStream(request) {
        return new Promise((resolve, reject) => { calls.push({ request, resolve, reject }); });
      },
      async readStream(streamId) {
        return { data: encoder.encode(payloads.get(streamId) || "{}"), done: true };
      },
      async cancelStream() {},
    };
  });
  await box.locator(".v2Field", { hasText: "API Key" }).locator("input").fill("sk-binding-test");
  await box.locator(".v2Field", { hasText: "模型名称" }).locator("input").fill("shared-model");
  const refresh = box.getByRole("button", { name: "刷新模型列表" });
  await refresh.click();
  await expect.poll(() => page.evaluate(() => window.__aiCalls.length)).toBe(1);
  expect(await page.evaluate(() => window.__aiCalls[0].request.url)).toBe("https://api.openai.com/v1/models");

  // Switch the endpoint while the first catalog request is still pending.
  await box.locator(".v2Field", { hasText: "Base URL" }).locator("input").fill("https://api.example.test/v1");
  await expect(box.getByRole("button", { name: "刷新模型列表" })).toBeEnabled();
  await page.evaluate(() => window.__resolveAi(0, [{ id: "shared-model", context_length: 1000000 }]));
  await page.waitForTimeout(250);
  await expect(box.getByRole("button", { name: /^选择模型/ })).toHaveCount(0);
  await expect(page.locator('.sheetBox[aria-label^="选择模型"]')).toHaveCount(0);

  // A fresh request for the new endpoint applies normally and opens the picker.
  await box.getByRole("button", { name: "刷新模型列表" }).click();
  await expect.poll(() => page.evaluate(() => window.__aiCalls.length)).toBe(2);
  expect(await page.evaluate(() => window.__aiCalls[1].request.url)).toBe("https://api.example.test/v1/models");
  await page.evaluate(() => window.__resolveAi(1, [{ id: "shared-model", context_length: 200000 }]));
  const picker = page.locator('.sheetBox[aria-label^="选择模型"]');
  await expect(picker).toBeVisible();
  await expect(picker).toContainText("shared-model");
  await picker.locator('button[aria-label="关闭"]').click();
  await expect(picker).toHaveCount(0);
  const chooseModel = box.getByRole("button", { name: /^选择模型/ });
  await expect(chooseModel).toBeVisible();
  await chooseModel.click();
  await expect(picker).toBeVisible();
  await expect(picker).toContainText("shared-model");
});

test("AI settings expose context window/output max so large merges stay in one batch", async ({ page }) => {
  await prepare(page);
  await page.getByRole("button", { name: "订阅侧栏" }).click();
  await expect(page.locator(".sidebar")).toBeVisible();
  await page.locator('.sbFoot button[aria-label="设置"]').click();
  await expect(page.locator(".sheetBox")).toBeVisible();
  await page.locator(".sheetBody .v2Row", { hasText: "AI 配置" }).first().click();
  const box = page.locator('.sheetBox[aria-label="AI 配置"]');
  await expect(box).toBeVisible();

  // Advanced parameters are collapsed by default; open them before pinning limits.
  const advanced = box.getByRole("button", { name: /高级参数/ });
  const contextPicker = box.locator(".fontPickerRow", { hasText: "上下文预设" });
  await expect(advanced).toHaveAttribute("aria-expanded", "false");
  await expect(contextPicker).toHaveCount(0);
  await advanced.click();
  await expect(advanced).toHaveAttribute("aria-expanded", "true");

  // Type a model, then pin 1M context and maximum output.
  await box.locator(".v2Field", { hasText: "模型名称" }).locator("input").fill("gpt-4.1");
  await contextPicker.click();
  await page.getByRole("option", { name: "1M", exact: true }).click();
  await box.locator(".fontPickerRow", { hasText: "输出上限" }).click();
  await page.getByRole("option", { name: /^最大值/ }).click();
  await box.getByRole("button", { name: "保存并启用此配置" }).click();

  await expect.poll(() => page.evaluate(async () => {
    const { settingsState } = await import("/src/stores/settingsStore.js");
    const s = settingsState.get();
    return { context: s.aiContextWindow, output: s.aiOutputLimit, model: s.aiModel };
  })).toEqual({ context: "1000000", output: "max", model: "gpt-4.1" });

  const policy = await page.evaluate(async () => {
    const { settingsState } = await import("/src/stores/settingsStore.js");
    const { boardInputPolicy } = await import("/src/toolbox/ai-context.mjs");
    return boardInputPolicy(settingsState.get());
  });
  expect(policy.unit).toBe("utf8");
  expect(policy.budget).toBeGreaterThan(900000);
});

test("category expanded state resets when the signed-in account changes", async ({ page }) => {
  await prepare(page);
  const result = await page.evaluate(async () => {
    const { authState } = await import("/src/stores/authStore.js");
    const fs = await import("/src/stores/feedsStore.js");
    const before = authState.get();
    fs.categoryExpandedState.set({ 7: true, 8: true });
    authState.set({ ...before, userId: "8" });
    const swapped = fs.categoryExpandedState.get();
    authState.set({ ...before, userId: "7" });
    return { swapped, restored: fs.categoryExpandedState.get() };
  });
  expect(result.swapped).toEqual({});
  expect(result.restored).toEqual({});
});
