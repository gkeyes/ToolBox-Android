import { test, expect } from "@playwright/test";
import { expectAction } from "./inline-action.js";
import { PRODUCTION_URL, STORED_SETTINGS, installNativeBoundary } from "./fixtures/startup-native.js";

// Real router, catalog, worker, provider client and account operation queue.
// Never talk to a provider or Miniflux; allow only the local origin.
const auth = { serverUrl: "https://miniflux.xiaochen.win", username: "reader", password: "", userId: 7,
  token: "fixed-synthetic-test-token", authType: "token" };
test.use({ timezoneId: "Asia/Shanghai", deviceScaleFactor: process.env.NEXTFLUX_SCREEN_DIR ? 2.4025 : 1 });
const afternoon = "2026-06-13T16:48:00+08:00";
const settings = { ...STORED_SETTINGS, syncInterval: "0", autoBoardEnabled: false, articleListStyle: "cards",
  cardImageSize: "small", textPreviewLines: 0, showReadingTime: false, reduceMotion: true, showIndicator: false,
  fontSize: 17, titleFontSize: 1.4, listWidthScale: 1 };
const sample = [
  "海岸线城际本周六起加开两班夜车，末班车延至 23:30",
  "海岸线城际延时运营，周六起每晚增开两班",
  "我坐了趟海岸线末班车，实测三处换乘要走多久",
  "Coast Line adds two late trains starting Saturday",
  "海岸线更新票价表，周末往返票降至 48 元",
  "城南美术馆新展：用三十张底片拼出老街的夏天",
  "换上电子纸一个月，我还会随身带纸质书吗？",
  "把最后一班车往后挪，真的能留住夜归人吗？",
  "雨后骑行笔记：绕湖绿道的三个新入口",
  "港口书店的灯，终于亮到了午夜",
  "本月活动回顾",
];
const folder = sample[1];
const counts = page => page.locator(".nf-today-counts");
const toolbar = page => page.locator(".nf-today-toolbar");
const group = page => page.locator(".nf-today-toggle");
const readGroup = page => page.locator(".nf-today-read");
const readAll = page => page.locator('.article-list-actions [aria-label^="今日全部"]');
const tab = (page, name) => page.locator(`.article-list-scoped-tabs [data-key="${name}"]`);
const dialog = page => page.getByRole("alertdialog");
const requests = page => page.evaluate(() => window.mockDay.calls);
const writes = page => page.evaluate(() => window.mockDay.writes);
const todayJobs = page => page.evaluate(async () => (await import("/src/toolbox/ai-jobs.js")).aiJobs.get().filter(job => job.kind === "today"));
const capture = async (page, name) => {
  if (!process.env.NEXTFLUX_SCREEN_DIR) return;
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await page.screenshot({ path: `${process.env.NEXTFLUX_SCREEN_DIR}/${name}.png`, animations: "disabled" });
};

async function mockNetwork(page, articles = sample) {
  await page.evaluate(({ sample }) => {
    const mock = window.mockDay = { calls: [], limits: [], writes: [], streams: new Map(), cancelled: [] };
    const network = window.ToolBox.network;
    const original = network.request;
    network.request = async payload => {
      if (payload.method !== "PUT") return original(payload);
      const path = new URL(payload.url).pathname;
      mock.writes.push([path, JSON.parse(payload.body)]);
      if (mock.holdWrite) await new Promise(resolve => { mock.resumeWrite = resolve; });
      if (mock.failWrite === mock.writes.length) throw Object.assign(new Error("offline"), { code: "NETWORK_UNAVAILABLE" });
      return { status: 204, headers: {}, body: "" };
    };
    network.openStream = async payload => {
      const { messages, max_tokens, max_completion_tokens, max_output_tokens } = JSON.parse(payload.body);
      mock.limits.push(max_tokens ?? max_completion_tokens ?? max_output_tokens ?? null);
      const { articles } = JSON.parse(messages[1].content);
      mock.calls.push(articles);
      if (mock.status) {
        const streamId = `mock-${mock.calls.length}`;
        mock.streams.set(streamId, JSON.stringify({ error: { message: "secret provider text" } }));
        return { streamId, status: mock.status };
      }
      const members = [sample[1], sample[0], sample[3]].map(title => articles.find(a => a.title === title)?.n).filter(Boolean);
      const content = mock.invalid ? "not-json" : mock.replies?.shift() ?? JSON.stringify(!mock.none && members.length > 1 ? [members] : []);
      const streamId = `mock-${mock.calls.length}`;
      mock.streams.set(streamId, `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: "stop" }], usage: mock.usage })}\n\ndata: [DONE]\n\n`);
      return { streamId, status: 200 };
    };
    network.readStream = async streamId => {
      if (mock.reason) {
        mock.reason = false;
        const data = { choices: [{ delta: { reasoning_content: "synthetic hidden trace" } }] };
        return { data: new TextEncoder().encode(`data: ${JSON.stringify(data)}\n\n`), done: false };
      }
      if (mock.hold || mock.holdRequest === mock.calls.length) await new Promise(resolve => { mock.resume = resolve; });
      if (mock.prefix) {
        mock.prefix = false;
        const data = { choices: [{ delta: { content: "[[2,1," } }] };
        const end = { choices: [{ delta: { content: "4]]" }, finish_reason: "stop" }] };
        mock.streams.set(streamId, `data: ${JSON.stringify(end)}\n\ndata: [DONE]\n\n`);
        return { data: new TextEncoder().encode(`data: ${JSON.stringify(data)}\n\n`), done: false };
      }
      return { data: new TextEncoder().encode(mock.streams.get(streamId)), done: true };
    };
    network.cancelStream = async streamId => { mock.cancelled.push(streamId); mock.resume?.(); };
  }, { sample: articles });
}

async function prepare(page, { width = 696, extra = 0, show = true, longTitle = false } = {}) {
  const articles = longTitle ? sample.map(t => t === folder ? folder.repeat(6) : t) : sample;
  await page.setViewportSize({ width, height: 984 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.clock.setFixedTime(new Date(afternoon));
  await installNativeBoundary(page, { auth, settings, persistStorage: true, cacheRoot: {
    version: 3, revision: 1, account: { serverUrl: auth.serverUrl, userId: "7" },
    lastSyncTime: null, transaction: null, tables: { articles: null, feeds: null, categories: null, feedIcons: null },
  } });
  await page.goto(PRODUCTION_URL);
  await expect(page.locator(".article-list-inline-tabs")).toBeVisible();
  await expect.poll(() => page.evaluate(async () => !(await import("/src/stores/syncStore.js")).isSyncing.get())).toBe(true);
  await page.evaluate(async ({ sample, extra }) => {
    const db = await import("/src/db/storage.js");
    const { loadFeeds } = await import("/src/stores/feedsStore.js");
    const sources = ["城市交通报", "海湾新闻", "慢行日记", "Coast Daily", "城事周刊", "展览手册", "纸上生活", "夜读", "骑行地图", "书店来信", "隐藏订阅"];
    await db.addFeeds(sources.map((title, i) => ({ id: i + 1, title, categoryId: 7, hide_globally: i === 10 })));
    // Synthetic local favicons exercise the same thumbnail path as a subscription.
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 60;
    const ctx = canvas.getContext("2d");
    const colors = ["#1156bf", "#d34436", "#01826a", "#152432", "#955226", "#8a3980", "#226568", "#526396", "#1860a8", "#c44c38"];
    for (let i = 0; i < colors.length; i++) {
      ctx.fillStyle = colors[i]; ctx.fillRect(0, 0, 60, 60);
      ctx.font = "bold 44px sans-serif"; ctx.fillStyle = "white"; ctx.textAlign = "center";
      ctx.fillText("城湾慢C事展纸夜骑书"[i], 30, 47);
      await db.setFeedIcon({ feedId: i + 1, mime_type: "image/png", data: canvas.toDataURL().slice(5) });
    }
    const time = minutes => new Date(Date.now() - minutes * 60000).toISOString();
    const content = `<p>周六开始，海岸线城际列车将在晚间增加两个班次，分别在 22:40 和 23:30 从南站发车。沿途各站的停靠次序不变。</p>
      <h2>赶末班车，多了些余地</h2><p>以往从剧场散场，沿着海滨大道走到车站，往往只剩几分钟。调整以后，即使错过第一班夜车，也还有另一班可以选择。</p>
      <p>夜班列车仍从南站的二号站台发车。乘客可以在进站大厅查看列车时刻，也可以从站内的电子屏确认检票口。</p>
      <h2>出发前先看换乘时间</h2><p>沿线的公交末班时间并没有同步延后。如果还要转车，最好提前查好车次，给步行和换乘留足时间。</p>`;
    const titles = [...sample, "昨日旧闻", "不显示的稿件", sample[0], ...Array.from({ length: extra }, (_, i) => `短讯 ${i}`)];
    await db.addArticles(titles.map((title, i) => ({
      title, id: 9101 + i, feedId: i === 12 ? 11 : i % 10 + 1, author: "编辑部", reading_time: 2,
      content: i === 0 ? content + "<p>具体车次以站内公告为准。</p>" : `<p>${title}。</p>`, url: `https://example.test/reader/${i}`,
      status: i === 10 ? "read" : "unread", starred: i < 2 ? 1 : 0,
      published_at: time([9, 14, 18, 27, 42, 56, 76, 101, 144, 1100, 160, 1480][i] ?? 180),
      created_at: time(i === 11 ? 1480 : i * 2 + 1),
    })));
    await loadFeeds();
    (await import("/src/stores/syncStore.js")).error.set(null);
  }, { sample: articles, extra });
  await mockNetwork(page, articles);
  if (!show) return;
  await page.locator('.article-list-header > [data-sidebar="trigger"]').evaluate(el => el.click());
  const today = page.locator('a[href="#/today"]:visible').first();
  await expect(today).toBeVisible();
  await expect(today.locator("..").locator('[data-sidebar="menu-badge"]')).toHaveText(String(10 + extra));
  if (width === 393 && !extra) await capture(page, "04-sidebar");
  await today.click();
  await expect(counts(page)).toHaveText(`${10 + extra} 篇未读`);
  await expect(toolbar(page).getByText("AI 合并")).toBeEnabled();
}

async function merge(page) {
  await toolbar(page).getByText("AI 合并").click();
  await expect(dialog(page).getByText(/当前 AI 服务会收到标题、临时编号和必要的缓存摘录，可能额外计费/)).toBeVisible();
  const info = dialog(page).locator("details");
  await expect(info.locator("p")).toBeHidden();
  await info.getByText("发送范围与费用").click();
  await expect(info.locator("p")).toBeVisible();
  await expect(dialog(page)).toContainText(/先只发送标题和临时编号.*80 字.*300 字.*不发送链接.*额外计费/);
  expect(await requests(page)).toEqual([]);
  await dialog(page).getByRole("button", { name: "AI 合并" }).click();
  await expect(group(page)).toContainText(folder);
}

test("Today uses only visible unread arrivals, keeps isolated articles, and opens one real original", async ({ page }) => {
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await prepare(page);
  await capture(page, "01-today");
  await merge(page);
  const inputs = await requests(page);
  expect(inputs).toHaveLength(1);
  expect(await page.evaluate(() => window.mockDay.limits)).toEqual([null]);
  expect(inputs[0].map(a => a.title).sort()).toEqual(sample.slice(0, 10).sort());
  expect(Object.keys(inputs[0][0])).toEqual(["n", "title"]);
  expect(JSON.stringify(inputs)).not.toMatch(/具体车次以站内公告为准|9101|example\.test|https?:/);
  await expect(group(page)).toHaveAttribute("aria-expanded", "false");
  await expect(toolbar(page).getByText("已合并")).toBeVisible();
  await expect(group(page)).toContainText("3 篇");
  await expect(page.locator('[data-article-id="9101"]')).toHaveCount(0);
  await expect(page.locator('[data-article-id="9103"]')).toBeVisible();
  await expect(page.locator('[data-article-id="9105"]')).toBeVisible();
  await capture(page, "02-grouped");
  await toolbar(page).getByText("原列表").click();
  await expect(toolbar(page).getByText("已合并")).toHaveCount(0);
  await expect(page.locator('[data-article-id="9101"]')).toBeVisible();
  await toolbar(page).getByText("恢复分组").click();
  await group(page).click();
  await expect(page.locator('[data-today-child="true"]')).toHaveCount(3);
  expect(await writes(page)).toEqual([]);
  await page.locator('[data-article-id="9101"]').click();
  await expect(page).toHaveURL(/#\/today\/article\/9101$/);
  await expect(counts(page)).toHaveText("9 篇未读");
  await expect(group(page)).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByText("赶末班车，多了些余地", { exact: true }).first()).toBeVisible();
  await capture(page, "03-reading");
  expect(await writes(page)).toEqual([["/v1/entries", { entry_ids: [9101], status: "read" }]]);
  await page.keyboard.press("j");
  await expect(page).toHaveURL(/#\/today\/article\/9102$/);
  await expect(counts(page)).toHaveText("8 篇未读");
  await group(page).click();
  await page.keyboard.press("j");
  await expect(page).toHaveURL(/#\/today\/article\/9103$/);
  await expect(counts(page)).toHaveText("7 篇未读");
  expect((await writes(page)).flatMap(([, body]) => body.entry_ids)).toEqual([9101, 9102, 9103]);
  expect(await requests(page)).toHaveLength(1);
  expect(errors).toEqual([]);
});

test("Group and whole-day writes wait for acknowledgement, exclude hidden copies and never mark the account", async ({ page }) => {
  await prepare(page, { width: 393 });
  await merge(page);
  await page.evaluate(() => { window.mockDay.holdWrite = true; window.mockDay.failWrite = 1; });
  await readGroup(page).click();
  await expect.poll(() => writes(page)).toHaveLength(1);
  await expect(counts(page)).toHaveText("10 篇未读");
  await expect(readGroup(page)).toBeDisabled();
  await page.evaluate(() => { window.mockDay.holdWrite = false; window.mockDay.resumeWrite(); });
  await expect(readGroup(page)).toBeEnabled();
  await expect(counts(page)).toHaveText("10 篇未读");
  await readGroup(page).click();
  await expect(counts(page)).toHaveText("7 篇未读");
  await expect(readGroup(page)).toBeDisabled();
  await expect(group(page)).toHaveAttribute("aria-expanded", "false");
  await readAll(page).click();
  await expect(dialog(page)).toContainText("7 篇");
  await dialog(page).getByText("取消", { exact: true }).click();
  expect(await writes(page)).toHaveLength(2);
  // The synthetic failure toast can cover the footer under a fixed clock;
  // keyboard activation also exercises the accessible bottom action.
  await page.locator(".vlist-footer button").press("Enter");
  await dialog(page).getByText("确定", { exact: true }).click();
  await expect(counts(page)).toHaveText("0 篇未读");
  const sent = await writes(page);
  expect(sent.map(([path]) => path)).toEqual(Array(3).fill("/v1/entries"));
  expect(sent.map(([, body]) => body.entry_ids)).toEqual([[9101, 9102, 9104], [9101, 9102, 9104], [9103, 9105, 9106, 9107, 9108, 9109, 9110]]);
});

test("A confirmed Today job survives reading, Starred, another page, foreground and sync, including later frozen evidence", async ({ page }) => {
  await prepare(page);
  await page.evaluate(() => {
    window.mockDay.holdRequest = 1;
    window.mockDay.replies = ["[[0,2,1,4]]", "[[0,1,2,3]]", "[[1,2,3]]"];
  });
  await toolbar(page).getByText("AI 合并").click();
  await expect(dialog(page)).toContainText("中途读过的仍会参与比对");
  expect(await todayJobs(page)).toEqual([]);
  await dialog(page).getByRole("button", { name: "AI 合并" }).click();
  await page.waitForFunction(() => window.mockDay.resume);
  const jobs = await todayJobs(page);
  expect(jobs).toHaveLength(1);
  await page.locator('[data-article-id="9101"]').click();
  await expect(counts(page)).toHaveText("9 篇未读");
  await tab(page, "starred").click();
  await expect(counts(page)).toHaveText("1 篇未读");
  await expect(toolbar(page).getByRole("progressbar")).toBeVisible();
  await expect(toolbar(page).getByText("取消合并")).toBeEnabled();
  await expect(readAll(page)).toBeDisabled();
  await tab(page, "all").click();
  await expect(counts(page)).toHaveText("9 篇未读");
  await page.evaluate(() => { location.hash = "#/"; });
  await expect(page.locator(".article-list-inline-tabs")).toBeVisible();
  await page.evaluate(async () => {
    const db = await import("/src/db/storage.js");
    const { runtimeForeground } = await import("/src/toolbox/foreground.js");
    const { lastSync, syncCommitted } = await import("/src/stores/syncStore.js");
    await (await import("/src/stores/settingsStore.js")).updateSettings({ autoTodayMerge: true });
    runtimeForeground.set(false);
    const now = new Date().toISOString();
    const old = await db.getArticleById(9102);
    await db.addFeeds([{ id: 12, title: "刚加入的订阅", categoryId: 7 }]);
    await db.addArticles([{ ...old, title: "修订后的稿件", content: "<p>不属于本次合并的新内容</p>" },
      { id: 10003, feedId: 12, title: "刚到的稿件", status: "unread", starred: 0,
        url: "https://example.test/arrival", content: "<p>全新报道</p>", published_at: now, created_at: now }]);
    await (await import("/src/stores/feedsStore.js")).loadFeeds();
    lastSync.set(new Date());
    syncCommitted.set({ outcome: "committed", newEntryIds: [10003], newEntryCount: 1 });
    runtimeForeground.set(true);
  });
  expect(await todayJobs(page)).toEqual(jobs);
  // Normal stream cleanup also calls cancelStream, but only after release.
  expect(await page.evaluate(() => window.mockDay.cancelled)).not.toContain("mock-1");
  await page.evaluate(() => window.mockDay.resume());
  await expect.poll(() => todayJobs(page)).toEqual([]);
  await page.evaluate(() => { location.hash = "#/today"; });
  await expect(group(page)).toContainText(sample[0]);
  await expect(group(page)).toContainText("2 篇");
  await expect(group(page)).toContainText("1 未读");
  await expect(counts(page)).toContainText("新增 2 篇");
  await expect(page.locator('[data-article-id="9102"]')).toContainText("修订后的稿件");
  await expect(page.locator('[data-article-id="10003"]')).toBeVisible();
  await group(page).click();
  await expect(page.locator('[data-article-id="9101"]')).toHaveAttribute("data-read", "true");
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 500)));
  const sent = await requests(page);
  expect(sent).toHaveLength(3);
  expect(sent[0].map(article => article.title).sort()).toEqual(sample.slice(0, 10).sort());
  for (const batch of sent.slice(1)) expect(batch.map(article => article.title)).toEqual([sample[1], sample[0], sample[3]]);
  expect(sent[1][1].preview).toHaveLength(80);
  expect(sent[2][1].preview.length).toBeGreaterThan(80);
  expect(JSON.stringify(sent)).not.toMatch(/修订后的稿件|刚到的稿件|不属于本次合并的新内容/);
  expect(await writes(page)).toEqual([["/v1/entries", { entry_ids: [9101], status: "read" }]]);
});

test("Group and whole-day controls acknowledge reads without stopping an active remerge", async ({ page }) => {
  await prepare(page);
  await merge(page);
  await page.evaluate(() => { window.mockDay.holdRequest = 2; });
  await toolbar(page).getByText("重新合并").click();
  await page.waitForFunction(() => window.mockDay.resume);
  await expect(readGroup(page)).toBeEnabled();
  await readGroup(page).click();
  await expect(counts(page)).toHaveText("7 篇未读");
  await expect(readGroup(page)).toBeDisabled();
  await expect(readAll(page)).toBeEnabled();
  await readAll(page).click();
  await expect(dialog(page)).toContainText("7 篇");
  await dialog(page).getByText("确定", { exact: true }).click();
  await expect(counts(page)).toHaveText("0 篇未读");
  await expect(toolbar(page).getByRole("progressbar")).toBeVisible();
  expect(await todayJobs(page)).toHaveLength(1);
  await page.evaluate(() => window.mockDay.resume());
  await expect(toolbar(page).getByText("重新合并")).toBeDisabled();
  await expect(group(page)).toContainText("0 未读");
  await expect(toolbar(page).locator(".nf-merge-stats")).toContainText("请求 1 次");
  expect((await writes(page)).map(([, body]) => body.entry_ids)).toEqual([[9101, 9102, 9104], [9103, 9105, 9106, 9107, 9108, 9109, 9110]]);
  expect(await requests(page)).toHaveLength(2);
  expect(await todayJobs(page)).toEqual([]);
});

test("Reload never repays a Today request automatically and explicit recovery rechecks only still-unread evidence", async ({ page }) => {
  await prepare(page);
  await page.evaluate(async () => {
    await (await import("/src/stores/settingsStore.js")).updateSettings({ autoTodayMerge: true });
    window.mockDay.holdRequest = 2;
    window.mockDay.replies = ["[[0,2,1,4]]"];
  });
  await toolbar(page).getByText("AI 合并").click();
  await page.waitForFunction(() => window.mockDay.resume);
  expect(await requests(page)).toHaveLength(2);
  const recorded = await page.evaluate(async () => {
    const storage = window.ToolBox.storage;
    const key = (await storage.keys()).find(key => key.startsWith("nextflux.today.v1."));
    return storage.get(key);
  });
  expect(recorded.pending.stage.width).toBe(80);
  expect(recorded.pending.stage.pending).toEqual([[9102, 9101, 9104]]);
  expect(JSON.stringify(recorded)).not.toMatch(/海岸线|末班车|https?:|secret|startup-regression/);
  await page.reload();
  await mockNetwork(page);
  const resume = toolbar(page).getByText("继续合并", { exact: true });
  await expect(resume).toBeEnabled();
  await page.evaluate(async () => {
    const sync = await import("/src/stores/syncStore.js");
    sync.syncCommitted.set({ outcome: "committed", newEntryIds: [9101], newEntryCount: 1 });
    await new Promise(resolve => setTimeout(resolve, 650));
  });
  expect(await todayJobs(page)).toEqual([]);
  expect(await requests(page)).toEqual([]);
  await page.locator('[data-article-id="9104"]').click();
  await expect(counts(page)).toHaveText("9 篇未读");
  await resume.click();
  await expect(dialog(page).getByText(/进度已保存.*9 篇.*缓存摘录.*可能额外计费/)).toBeVisible();
  await dialog(page).getByText("发送范围与费用").click();
  await expect(dialog(page).locator("details p")).toHaveText(/仍未读.*80 字.*300 字.*不发链接.*额外计费/);
  expect(await requests(page)).toEqual([]);
  await dialog(page).getByRole("button", { name: "继续合并" }).click();
  await expect(group(page)).toContainText("2 篇");
  await expect(resume).toHaveCount(0);
  const sent = await requests(page);
  expect(sent).toHaveLength(1);
  expect(sent[0].map(item => item.title)).toEqual([sample[1], sample[0]]);
  expect(sent[0].every(item => item.preview && item.preview.length <= 80)).toBeTruthy();
  expect(await writes(page)).toEqual([["/v1/entries", { entry_ids: [9104], status: "read" }]]);
});

test("Starred is view only; restore, cancel, invalid response and manual split do not lose articles", async ({ page }) => {
  await prepare(page);
  await merge(page);
  await tab(page, "starred").click();
  await expect(group(page)).toContainText("2 篇");
  await expect(toolbar(page).getByText(/重新合并|AI 合并/)).toHaveCount(0);
  await expect(readAll(page)).toBeDisabled();
  await expect(readGroup(page)).toBeDisabled();
  await tab(page, "unread").click();
  await expect(group(page)).toContainText("3 篇");
  await page.evaluate(() => { window.mockDay.hold = true; });
  await toolbar(page).getByText("重新合并").click();
  await expect.poll(() => requests(page)).toHaveLength(2);
  await toolbar(page).getByText("取消合并").click();
  await expect(toolbar(page).getByRole("progressbar")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.mockDay.cancelled)).toContain("mock-2");
  await page.evaluate(() => { window.mockDay.hold = false; window.mockDay.invalid = true; });
  await toolbar(page).getByText("重新合并").click();
  await expect(toolbar(page).getByRole("alert")).toContainText("不是有效 JSON");
  await expect(group(page)).toContainText(folder);
  await page.evaluate(() => { location.hash = "#/"; });
  await expect(page.locator(".article-list-inline-tabs")).toBeVisible();
  await page.evaluate(() => { location.hash = "#/today"; });
  await expect(group(page)).toContainText(folder);
  expect(await requests(page)).toHaveLength(3);
  await group(page).click({ button: "right" });
  await page.getByText("拆开此组", { exact: true }).click();
  await expect(group(page)).toHaveCount(0);
  await expect(page.locator('[data-article-id="9101"]')).toBeVisible();
  await page.evaluate(() => { window.mockDay.invalid = false; });
  await toolbar(page).getByText("AI 合并").click();
  await expect(dialog(page)).toContainText("7 篇");
  await dialog(page).getByRole("button", { name: "AI 合并" }).click();
  await expect.poll(() => requests(page)).toHaveLength(4);
  expect((await requests(page))[3].map(row => row.title)).not.toContain(sample[0]);
  expect(await writes(page)).toEqual([]);
});

test("143 Today titles use one provider-default request and show only reported usage", async ({ page }) => {
  await prepare(page, { extra: 133 });
  await page.evaluate(async () => {
    await (await import("/src/stores/settingsStore.js")).updateSettings({ aiModel: "deepseek-v4-pro", aiContextWindow: "auto" });
    window.mockDay.usage = { prompt_tokens: 1100, completion_tokens: 134, total_tokens: 1234 };
  });
  await merge(page);
  const calls = await requests(page);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toHaveLength(143);
  expect(calls[0].every(a => Object.keys(a).join() === "n,title")).toBeTruthy();
  expect(await page.evaluate(() => window.mockDay.limits)).toEqual([null]);
  await expect(toolbar(page).locator(".nf-merge-stats")).toContainText(/请求 1 次.*1,?234 tokens/);
  expect(await writes(page)).toEqual([]);
});

test("1M merges all 261 rows at once; failed read writes only retry the remainder", async ({ page }) => {
  test.setTimeout(75000);
  await prepare(page, { extra: 251 });
  await page.evaluate(async () => (await import("/src/stores/settingsStore.js")).updateSettings({ aiContextWindow: "1000000" }));
  await merge(page);
  const sent = await requests(page);
  expect(sent).toHaveLength(1);
  expect(await page.evaluate(() => window.mockDay.limits)).toEqual([null]);
  expect(new Set(sent.flat().map(article => article.title)).size).toBe(261);
  await page.evaluate(() => { window.mockDay.failWrite = 2; });
  await readAll(page).click();
  await expect(dialog(page)).toContainText("261 篇");
  await dialog(page).getByText("确定", { exact: true }).click();
  await expect(counts(page)).toHaveText("5 篇未读");
  await readAll(page).click();
  await expect(dialog(page)).toContainText("5 篇");
  await dialog(page).getByText("确定", { exact: true }).click();
  await expect(counts(page)).toHaveText("0 篇未读");
  const operations = await writes(page);
  expect(operations.map(([path]) => path)).toEqual(Array(3).fill("/v1/entries"));
  const batches = operations.map(([, body]) => body.entry_ids);
  expect(batches.map(ids => ids.length)).toEqual([256, 5, 5]);
  expect(batches[2]).toEqual(batches[1]);
  expect(new Set(batches.flat()).size).toBe(261);
  for (const id of [9111, 9112, 9113, 9114]) expect(batches.flat()).not.toContain(id);
});

test("An arrival is not silently merged; a new day invalidates the list, never the active reader", async ({ page }) => {
  await prepare(page);
  await merge(page);
  await page.locator('[data-article-id="9103"]').click({ button: "right" });
  await page.getByText("标记上方为已读", { exact: true }).click();
  await expect(counts(page)).toHaveText("9 篇未读");
  expect(await writes(page)).toEqual([["/v1/entries", { entry_ids: [9103], status: "read" }]]);
  await page.evaluate(async () => {
    const { addArticles } = await import("/src/db/storage.js");
    const now = new Date().toISOString();
    await addArticles([{ id: 10000, feedId: 1, title: "新开通海边接驳巴士", status: "unread", starred: 0,
      url: "https://example.test/new", content: "<p>新增换乘线路。</p>", published_at: now, created_at: now }]);
    (await import("/src/stores/syncStore.js")).lastSync.set(new Date());
  });
  await expect(counts(page)).toContainText("新增 1 篇");
  await expect(page.locator('.article-list-item').first().locator('[data-article-id="10000"]')).toBeVisible();
  await expect(group(page)).toContainText(folder);
  expect(await requests(page)).toHaveLength(1);
  await toolbar(page).getByText("重新合并").click();
  await expect.poll(() => requests(page)).toHaveLength(2);
  expect((await requests(page))[1].map(a => a.title)).not.toContain(sample[2]);
  await expect(counts(page)).toHaveText("10 篇未读");
  await group(page).click();
  await page.locator('[data-article-id="9101"]').click();
  await expect(counts(page)).toHaveText("9 篇未读");
  await page.clock.setFixedTime(new Date("2026-06-14T00:02:00+08:00"));
  await page.evaluate(async () => {
    const { runtimeForeground } = await import("/src/toolbox/foreground.js");
    runtimeForeground.set(false); runtimeForeground.set(true);
  });
  await expect(counts(page)).toHaveText("0 篇未读");
  await expect(group(page)).toHaveCount(0);
  await expect(readAll(page)).toBeDisabled();
  await expect(page.getByText("赶末班车，多了些余地", { exact: true }).first()).toBeVisible();
  await page.keyboard.press("j");
  await expect(page).toHaveURL(/#\/today\/article\/9101$/);
  expect(await writes(page)).toHaveLength(2);
});

test("A failed local commit replays the patch, never the server write; logout removes the account cache", async ({ page }) => {
  await prepare(page);
  await merge(page);
  await page.evaluate(async () => {
    await (await import("/src/stores/todayStore.js")).flushToday();
    const storage = window.ToolBox.storage;
    const apply = storage.apply;
    storage.apply = async change => {
      if (change.set?.some(item => item.key.startsWith("nextflux.cache.v3."))) {
        storage.apply = apply;
        throw Object.assign(new Error("write rejected"), { code: "QUOTA_EXCEEDED" });
      }
      return apply(change);
    };
  });
  await readGroup(page).click();
  await expect(page.getByText(/服务器已保存，写入本地缓存失败。下次操作前会重试写入缓存/)).toBeVisible();
  await readGroup(page).click();
  await expect(counts(page)).toHaveText("7 篇未读");
  expect(await writes(page)).toHaveLength(1);
  const keys = () => page.evaluate(async () => (await window.ToolBox.storage.keys()).filter(k => k.startsWith("nextflux.today.")));
  expect(await keys()).toHaveLength(1);
  await page.evaluate(async () => (await import("/src/stores/authStore.js")).logout());
  expect(await keys()).toHaveLength(0);
});

test("Single-pane return preserves expanded rows and offset, and unconfigured AI opens settings without sending", async ({ page }) => {
  await prepare(page, { width: 393, extra: 15 });
  await merge(page);
  await group(page).click();
  const scroller = page.locator(".v-list");
  await scroller.evaluate(el => { el.scrollTop = 135; });
  await expect.poll(() => scroller.evaluate(el => el.scrollTop)).toBe(135);
  await page.locator('[data-article-id="9102"]').click();
  await expect(page).toHaveURL(/#\/today\/article\/9102$/);
  await expect(counts(page)).toHaveText("24 篇未读");
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/#\/today$/);
  await expect(group(page)).toHaveAttribute("aria-expanded", "true");
  expect(await scroller.evaluate(el => el.scrollTop)).toBeCloseTo(135, 0);
  await scroller.evaluate(el => { el.scrollTop = 0; });
  await page.evaluate(async () => {
    const { settingsState } = await import("/src/stores/settingsStore.js");
    settingsState.set({ ...settingsState.get(), aiApiKey: "" });
  });
  await expect(toolbar(page).getByText("重新合并")).toBeDisabled();
  await expect(page.getByText("请先在设置中配置 AI 服务。", { exact: true })).toBeVisible();
  await toolbar(page).getByText("AI 设置").click();
  await expect(page.getByRole("dialog").first()).toBeVisible();
  await expect(page.locator('[data-settings-page="ai"]').getByText("同步后自动合并")).toBeVisible();
  expect(await requests(page)).toHaveLength(1);
  expect(await writes(page)).toEqual([["/v1/entries", { entry_ids: [9102], status: "read" }]]);
});

test("Only an actual scroll reads singles, never a collapsed folder or a list rearrangement", async ({ page }) => {
  await prepare(page, { width: 393, extra: 20 });
  await page.evaluate(async () => (await import("/src/stores/settingsStore.js")).updateSettings({ markAsReadOnScroll: true }));
  await merge(page);
  await group(page).click();
  await group(page).click();
  const scroller = page.locator(".v-list");
  const distance = id => page.locator(`[data-article-id="${id}"]`).evaluate(el =>
    el.getBoundingClientRect().bottom - el.closest(".v-list").getBoundingClientRect().top + 8);
  await page.mouse.move(150, 504);
  await page.mouse.wheel(0, await distance(9103));
  await expect.poll(() => writes(page)).toHaveLength(1);
  await expect(counts(page)).toHaveText("29 篇未读");
  await page.mouse.wheel(0, await distance(9105));
  await expect.poll(() => writes(page)).toHaveLength(2);
  const ids = (await writes(page)).flatMap(([, body]) => body.entry_ids);
  expect(ids).toEqual([9103, 9105]);
  const before = await scroller.evaluate(el => el.scrollTop);
  await page.evaluate(async () => {
    const { loadFeeds } = await import("/src/stores/feedsStore.js");
    const { lastSync } = await import("/src/stores/syncStore.js");
    lastSync.set(new Date());
    await loadFeeds();
  });
  await expect(readAll(page)).toBeEnabled();
  expect(await scroller.evaluate(el => el.scrollTop)).toBeCloseTo(before, 0);
  expect(await writes(page)).toHaveLength(2);
});

test("Resuming on the same day refreshes arrivals without sending, and a stalled provider keeps the previous group", async ({ page }) => {
  await prepare(page);
  await merge(page);
  await page.evaluate(async () => {
    const at = new Date(Date.now() + 60000).toISOString();
    await (await import("/src/db/storage.js")).addArticles([{ id: 10001, feedId: 1, title: "傍晚加班车时刻表", status: "unread", starred: 0,
      url: "https://example.test/later", content: "<p>傍晚加班车时刻表</p>", published_at: at, created_at: at }]);
    (await import("/src/toolbox/foreground.js")).runtimeForeground.set(false);
  });
  await page.clock.setFixedTime(new Date("2026-06-13T16:51:00+08:00"));
  await page.evaluate(async () => (await import("/src/toolbox/foreground.js")).runtimeForeground.set(true));
  await expect(counts(page)).toContainText("新增 1 篇");
  expect(await requests(page)).toHaveLength(1);
  await page.evaluate(() => {
    const schedule = window.setTimeout;
    window.mockDay.hold = true;
    window.setTimeout = (fn, ms, ...args) => {
      if (ms !== 90000) return schedule(fn, ms, ...args);
      window.mockDay.expire = fn;
      window.setTimeout = schedule;
      return 0;
    };
  });
  await toolbar(page).getByText("重新合并").click();
  await page.waitForFunction(() => window.mockDay.resume && window.mockDay.expire);
  await page.evaluate(() => window.mockDay.expire());
  await expect(toolbar(page).getByRole("alert")).toContainText("90 秒");
  await expect(toolbar(page).getByText("重新合并")).toBeEnabled();
  await expect(group(page)).toContainText(folder);
  await expect(counts(page)).toContainText("新增 1 篇");
  expect(await requests(page)).toHaveLength(2);
  expect(await writes(page)).toHaveLength(0);
});

test("Unread keeps scrolled cards and expanded members until a filter change", async ({ page }) => {
  await prepare(page, { width: 393, extra: 20 });
  await page.evaluate(async () => (await import("/src/stores/settingsStore.js")).updateSettings({ markAsReadOnScroll: true }));
  await tab(page, "unread").click();
  await merge(page);
  await group(page).click();
  const scroller = page.locator(".v-list");
  const bottom = await page.locator('[data-article-id="9102"]').evaluate(el =>
    el.getBoundingClientRect().bottom - el.closest(".v-list").getBoundingClientRect().top);
  await page.mouse.move(150, 504);
  await page.mouse.wheel(0, Math.ceil(bottom) + 12);
  await expect(counts(page)).toHaveText("28 篇未读");
  await expect.poll(() => scroller.evaluate(el => el.scrollTop)).toBeCloseTo(Math.ceil(bottom) + 12, 0);
  await page.mouse.wheel(0, -1000);
  await expect(group(page)).toContainText("3 篇");
  await expect(group(page)).toContainText("1 未读");
  await expect(page.locator('[data-article-id="9101"]')).toHaveAttribute("data-read", "true");
  await expect(page.locator('[data-article-id="9102"]')).toHaveAttribute("data-read", "true");
  await tab(page, "all").click();
  await expect(tab(page, "all")).toHaveAttribute("aria-selected", "true");
  // The filter pill moves a frame before the list. Earlier taps deliberately
  // coalesce, so wait for the actual new session before switching back.
  await expect.poll(() => page.evaluate(async () => (await import("/src/stores/articlesStore.js")).filter.get())).toBe("all");
  await tab(page, "unread").click();
  await expect(tab(page, "unread")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator('[data-article-id="9102"]')).toHaveCount(0);
  await expect(group(page)).toHaveCount(0);
});

test("Opt-in after sync groups off-route, streams in Today, skips unchanged input and preserves prior groups on failure", async ({ page }) => {
  await prepare(page, { show: false });
  const commit = () => page.evaluate(async () => {
    const sync = await import("/src/stores/syncStore.js");
    sync.lastSync.set(new Date());
    sync.syncCommitted.set({ outcome: "committed", newEntryIds: [9101], newEntryCount: 1 });
  });
  await commit();
  await page.evaluate(async () => {
    const store = await import("/src/stores/settingsStore.js");
    if (store.settingsState.get().autoTodayMerge) throw Error("upgrade must not opt in");
    await store.updateSettings({ autoTodayMerge: true, reduceMotion: false });
    window.mockDay.hold = true; window.mockDay.reason = true;
  });
  await commit(); await commit();
  await page.waitForFunction(() => window.mockDay.resume);
  expect(await requests(page)).toHaveLength(1);
  expect((await requests(page))[0]).toHaveLength(10);
  await page.evaluate(() => { location.hash = "#/today"; });
  await expect(toolbar(page).getByRole("progressbar")).toContainText("思考");
  await expect(toolbar(page)).not.toContainText("synthetic hidden trace");
  await expect(counts(page)).toContainText("10 篇未读");
  const wave = toolbar(page).locator(".nf-merge-wave i").first();
  await expect(wave).toHaveCSS("animation-name", "nf-wave");
  const size = await toolbar(page).getByRole("progressbar").evaluate(el => parseFloat(getComputedStyle(el).fontSize) / parseFloat(getComputedStyle(document.documentElement).fontSize));
  expect(size).toBeCloseTo(.6875 * 2 / 3, 2);
  await capture(page, "05-progress");
  await page.evaluate(() => { window.mockDay.prefix = true; window.mockDay.resume(); });
  await expect(toolbar(page).getByRole("progressbar")).toContainText(folder);
  await expect(group(page)).toHaveCount(0);
  await page.evaluate(() => { window.mockDay.hold = false; window.mockDay.resume(); });
  await expect(group(page)).toContainText(folder);
  await expect(toolbar(page).getByText("已合并")).toBeVisible();
  await expect(toolbar(page).getByText("重新合并")).toHaveCSS("animation-name", "none");
  await expect(wave).toHaveCount(0);
  await commit();
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 650)));
  expect(await requests(page)).toHaveLength(1);
  await page.evaluate(async () => {
    window.mockDay.status = 401;
    const now = new Date().toISOString();
    await (await import("/src/db/storage.js")).addArticles([{ id: 15000, feedId: 1, title: "新开通海边接驳巴士", status: "unread", starred: 0,
      url: "https://example.test/new", content: "<p>新增换乘线路。</p>", published_at: now, created_at: now }]);
  });
  await commit();
  await expect(toolbar(page).getByRole("alert")).toContainText("401");
  await expect(toolbar(page).getByText("上次分组")).toBeVisible();
  await expect(wave).toHaveCount(0);
  await expect(toolbar(page).getByRole("alert")).not.toContainText("secret provider text");
  await expect(toolbar(page).getByText("重新合并")).toBeDisabled();
  await expect(toolbar(page).getByText("重新合并")).toHaveCSS("animation-name", "none");
  await expect(group(page)).toContainText(folder);
  await capture(page, "06-error");
  expect(await writes(page)).toEqual([]);
  expect(await requests(page)).toHaveLength(2);
});

test("No duplicates is not an error, offline controls recover and reduced motion stays still", async ({ page }) => {
  await prepare(page);
  await page.evaluate(async () => { (await import("/src/stores/syncStore.js")).isOnline.set(false); });
  await expect(toolbar(page).getByText("AI 合并")).toBeDisabled();
  await expect(toolbar(page).getByRole("alert")).toContainText("离线");
  await page.evaluate(async () => {
    (await import("/src/stores/syncStore.js")).isOnline.set(true);
    window.mockDay.hold = true; window.mockDay.none = true;
  });
  await toolbar(page).getByText("AI 合并").click();
  await dialog(page).getByRole("button", { name: "AI 合并" }).click();
  await page.waitForFunction(() => window.mockDay.resume);
  await expect(toolbar(page).locator(".nf-merge-wave i").first()).toHaveCSS("animation-name", "none");
  await page.evaluate(() => { window.mockDay.hold = false; window.mockDay.resume(); });
  await expect(toolbar(page).getByText("无重复")).toBeVisible();
  await expect(toolbar(page).getByRole("alert")).toHaveCount(0);
  expect(await requests(page)).toHaveLength(1);
  expect(await writes(page)).toEqual([]);
});

test("Today commands stay distinct from counts and progress in either theme", async ({ page }) => {
  await prepare(page, { width: 393 });
  await expectAction(toolbar(page).getByText("AI 合并"));
  await merge(page);
  const again = toolbar(page).getByText("重新合并");
  const original = toolbar(page).getByText("原列表");
  const face = button => button.evaluate(el => getComputedStyle(el, "::before").backgroundColor);
  for (const colorScheme of ["dark", "light"]) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
    await expectAction(again);
    await expectAction(original);
    await expectAction(readGroup(page));
    expect(await face(original)).not.toBe(await face(again));
    await expect(toolbar(page).locator(".nf-merge-badge button, .nf-today-counts button")).toHaveCount(0);
  }
  await page.evaluate(() => { window.mockDay.hold = true; });
  await again.click();
  await expect(toolbar(page).getByRole("progressbar")).toBeVisible();
  const cancel = toolbar(page).getByText("取消合并");
  await expectAction(cancel);
  await cancel.click();
  await expect(group(page)).toContainText(folder);
  await expect(again).toBeEnabled();
});

test("Large text with long group titles and translated controls fits the smallest split column", async ({ page }) => {
  await prepare(page, { width: 600, longTitle: true });
  await page.evaluate(async () => {
    (await import("/src/stores/settingsStore.js")).updateSettings({ listWidthScale: .8, listFontScale: 1.3, interfaceFontSize: "20" });
  });
  await merge(page);
  await expect(group(page)).toContainText(folder.repeat(6));
  for (const language of ["zh-CN", "fr-FR", "en-US", "tr-TR"]) {
    await page.evaluate(async lang => { await (await import("/src/i18n/index.js")).default.changeLanguage(lang); }, language);
    for (const button of await toolbar(page).getByRole("button").all()) await expectAction(button);
    await expect.poll(() => page.locator(".nf-today-group, .nf-today-toolbar, .nf-today-toggle, .nf-today-meta, .nf-today-read, .vlist-footer button")
      .evaluateAll(els => els.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className))).toEqual([]);
  }
  // The long Turkish label becomes visible on a wide pane. It must not cover
  // the title, which expands the group rather than marking it as read.
  await page.setViewportSize({ width: 500, height: 900 });
  await expect(readGroup(page).locator("span")).toBeVisible();
  await expectAction(readGroup(page));
  expect(await readGroup(page).evaluate(button => {
    const label = button.querySelector("span").getBoundingClientRect();
    return label.bottom <= button.parentElement.querySelector(".card-title").getBoundingClientRect().top;
  })).toBe(true);
  expect(await requests(page)).toHaveLength(1);
  expect(await writes(page)).toHaveLength(0);
});

test("Production bundle restores originals and groups, keeps reader layout and wide and narrow hit targets", async ({ page, context }) => {
  await prepare(page);
  await merge(page);
  const cacheEntries = await page.evaluate(async () => {
    await (await import("/src/stores/todayStore.js")).flushToday();
    return JSON.parse(sessionStorage.getItem("nextflux-test-native-storage"));
  });
  const pkg = await context.newPage();
  const url = "http://127.0.0.1:4177/";
  const errors = [];
  pkg.on("pageerror", error => errors.push(error.message));
  await pkg.clock.setFixedTime(new Date(afternoon));
  await installNativeBoundary(pkg, { auth, url, cacheEntries, settings: { ...settings, listWidthScale: .8,
    articleListStyle: "lines", listFontScale: 1.3, interfaceFontSize: "20", markAsReadOnScroll: true } });
  await pkg.setViewportSize({ width: 600, height: 900 });
  await pkg.goto(`${url}#/today`);
  await expect(group(pkg)).toContainText(folder);
  await mockNetwork(pkg);
  await group(pkg).click();
  await expect(pkg.locator('[data-today-child="true"]')).toHaveCount(3);
  await group(pkg).click();
  await toolbar(pkg).getByText("原列表").click();
  await toolbar(pkg).getByText("恢复分组").click();
  for (const width of [600, 599, 393, 696, 767, 1180]) {
    await pkg.setViewportSize({ width, height: 900 });
    const pane = pkg.locator(".nextflux-reader-list-pane");
    await expect.poll(() => pane.evaluate(el => el.offsetWidth === innerWidth)).toBe(width < 600);
    if (width === 600) expect(await pane.evaluate(el => el.offsetWidth)).toBe(224);
    await expect(group(pkg)).toBeVisible();
    const box = await readGroup(pkg).boundingBox();
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    const overflow = await pkg.locator(".nf-today-group, .nf-today-toolbar, .nf-today-toggle, .nf-today-meta, .article-list-header").evaluateAll(els =>
      els.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
    expect(overflow, String(width)).toEqual([]);
    if (width === 600 || width === 1180) await capture(pkg, `check-${width}`);
  }
  await expect(pkg.locator('a[href="#/today"]:visible').first()).toHaveAttribute("data-active", "true");
  expect(await writes(pkg)).toEqual([]);
  expect(await requests(pkg)).toEqual([]);
  expect(errors).toEqual([]);
  await pkg.close();
});
