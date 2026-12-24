import { test, expect } from "@playwright/test";
import { installNativeBoundary, PRODUCTION_URL, STORED_SETTINGS } from "./fixtures/startup-native.js";

const action = (p, name) => p.locator(`[data-backlog-action="${name}"]`);
const status = p => p.locator("[data-backlog-phase]");
const folder = p => p.locator("[data-backlog-folder] .nf-today-toggle").first();
const confirm = page => page.getByRole("alertdialog").getByRole("button", { name: "确定" }).click();
const state = page => page.evaluate(async () => (await import("/src/stores/backlog.js")).backlogState.get());
const requests = page => page.evaluate(() => window.bulk.calls);
const writes = page => page.evaluate(() => window.bulk.writes);
const bulkJobs = page => page.evaluate(async () => (await import("/src/toolbox/ai-jobs.js")).aiJobs.get().filter(job => job.kind === "bulk"));
async function open(page) {
  await page.evaluate(async () => (await import("/src/stores/modalStore.js")).settingsModalOpen.set(true));
  await page.getByRole("button", { name: "实验性功能" }).click();
  await expect(status(page)).toBeVisible();
}
async function close(page) {
  await page.evaluate(async () => (await import("/src/stores/modalStore.js")).settingsModalOpen.set(false));
  await expect(status(page)).toBeHidden();
}
async function mock(page) {
  await expect(page.locator(".article-list-inline-tabs")).toBeVisible();
  await expect.poll(() => page.evaluate(async () => !(await import("/src/stores/syncStore.js")).isSyncing.get())).toBe(true);
  await page.evaluate(() => {
    const b = window.bulk = { calls: [], writes: [], pending: new Map(), caps: [] };
    const network = window.ToolBox.network;
    const original = network.request;
    network.request = async payload => {
      if (payload.method !== "PUT") return original(payload);
      b.writes.push(JSON.parse(payload.body));
      return { status: 204, headers: {}, body: "" };
    };
    network.openStream = async payload => {
      const { messages, max_completion_tokens, max_tokens } = JSON.parse(payload.body);
      b.caps.push(max_completion_tokens ?? max_tokens ?? null);
      const { articles } = JSON.parse(messages[1].content);
      b.calls.push(articles);
      const group = articles.filter(a => a.title.includes("海岸线城际")).map(a => a.n);
      const content = b.invalid ? "[[999999,1]]" : b.replies?.shift() ?? JSON.stringify(group.length >= 2 ? [group] : []);
      const streamId = String(b.calls.length);
      const truncated = b.truncate?.includes(b.calls.length);
      const choice = { delta: { content: truncated ? "[[1,2]" : content }, finish_reason: truncated ? "length" : "stop" };
      b.pending.set(streamId, `data: ${JSON.stringify({ choices: [choice] })}\n\ndata: [DONE]\n\n`);
      return { streamId, status: 200 };
    };
    network.readStream = async id => {
      if (b.stepping === Number(id)) {
        const choice = await new Promise(resolve => { b.push = resolve; });
        return { data: new TextEncoder().encode(`data: ${JSON.stringify({ choices: [choice] })}\n\n`), done: !!choice?.finish_reason };
      }
      if (b.hold === Number(id)) await new Promise(resolve => { b.resume = resolve; });
      return { data: new TextEncoder().encode(b.pending.get(id)), done: true };
    };
    network.cancelStream = async id => { b.cancelled = id; b.resume?.(); b.push?.(); };
  });
}
async function setup(page, many = false, smallWindow = many) {
  await page.setViewportSize({ width: 393, height: 840 });
  const auth = { serverUrl: "https://miniflux.xiaochen.win", username: "reader", userId: 7, password: "", token: "fake", authType: "token" };
  await installNativeBoundary(page, { auth, persistStorage: true,
    settings: { ...STORED_SETTINGS, ...(smallWindow && { aiContextWindow: "13500" }),
      showUnreadByDefault: true, autoBoardEnabled: false, syncInterval: "0", reduceMotion: true },
    cacheRoot: { version: 3, revision: 1, account: { serverUrl: auth.serverUrl, userId: "7" },
      lastSyncTime: null, transaction: null, tables: { articles: null, feeds: null, categories: null, feedIcons: null } } });
  await page.goto(PRODUCTION_URL);
  await mock(page);
  await page.evaluate(async many => {
    const db = await import("/src/db/storage.js");
    const store = await import("/src/stores/articlesStore.js");
    const feeds = await import("/src/stores/feedsStore.js");
    await db.addFeeds([{ id: 1, title: "城市日报", categoryId: 7 }, { id: 2, title: "晚报", categoryId: 7 },
      { id: 3, title: "隐藏来源", categoryId: 7, hide_globally: true }]);
    const articles = Array.from({ length: many ? 150 : 48 }, (_, i) => {
      const fixture = ["海岸线城际周六加开夜间列车", "海岸线城际周六加开夜间列车（转载）", "独立采访", "隐藏消息", "已读报道"];
      const title = fixture[i] || (many ? `Rocket${i >> 1} Station${i >> 1} side ${i}` : `短讯 ${i}`);
      const time = new Date(Date.now() - (i === 1 ? 300 : i) * 86400000).toISOString();
      return { title, id: 91000 + i * 500, feedId: i === 3 ? 3 : i % 2 + 1, status: i === 4 ? "read" : "unread",
        content: `<p>${title} https://private.test/abc ${i < 2 ? "合成正文".repeat(110) : ""}</p>`, url: `https://article.test/${i}`, published_at: time, created_at: time };
    });
    await db.addArticles(articles);
    await feeds.loadFeeds();
    const sync = await import("/src/stores/syncStore.js");
    sync.error.set(null);
    store.filter.set("unread");
    sync.lastSync.set(new Date());
  }, many);
  await expect(page.locator('[data-article-id="91000"]').first()).toBeVisible();
  await open(page);
  await action(page, "scan").click();
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "ready");
  expect(await requests(page)).toEqual([]);
}
async function start(page) {
  await action(page, "run").click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByText(/AI 会收到标题、临时编号和必要的缓存摘录，可能额外计费/)).toBeVisible();
  await expect(dialog.locator("details p")).toBeHidden();
  await dialog.getByText("发送范围与费用").click();
  await expect(dialog.locator("details p")).toBeVisible();
  await expect(page.getByRole("alertdialog")).toContainText(/先只发送标题和临时编号.*80 字.*300 字.*额外计费/);
  await confirm(page);
}
async function capture(page, name) {
  if (process.env.NEXTFLUX_SCREEN_DIR) await page.screenshot({ path: `${process.env.NEXTFLUX_SCREEN_DIR}/${name}.png`, animations: "disabled" });
}

async function push(page, delta, finish_reason) {
  await page.waitForFunction(() => !!window.bulk.push);
  await page.evaluate(choice => {
    const send = window.bulk.push;
    window.bulk.push = null;
    send(choice);
  }, { delta, finish_reason });
}

test("live comparison shows safe streamed ordinals and local titles before committing, across screens", async ({ page }) => {
  await setup(page);
  const widget = status(page).getByRole("progressbar");
  const list = page.locator('.nf-backlog-live[data-in-list]');
  await expect(widget).toHaveCount(0);
  await page.evaluate(() => { window.bulk.stepping = 1; });
  await start(page);
  await expect(widget).toContainText("等待模型回复");
  await expect(widget).toContainText("比对标题");
  await expect(widget).toContainText("第 1 / 1 批");
  await push(page, { reasoning_content: "synthetic private trace" });
  await expect(widget).toContainText("思考");
  await expect(widget).not.toContainText("synthetic");
  await expect(widget).toContainText(/· [1-9]\d*s/);
  await push(page, { content: "[[1," });
  await expect(widget).toContainText("输出 4 字");
  await expect(widget.locator("code")).toHaveText("[[1,");
  await push(page, { content: "2]" });
  await expect(widget).toContainText("海岸线城际");
  await expect(widget.locator("code")).toHaveText("[[1,2]");
  await expect(folder(page)).toHaveCount(0);
  expect((await state(page)).completed).toBe(0);
  await capture(page, "output");
  await close(page);
  await expect(list).toContainText("海岸线城际");
  await capture(page, "output-unread");
  await page.evaluate(async () => (await import("/src/stores/articlesStore.js")).filter.set("all"));
  await expect(list).toHaveCount(0);
  await page.evaluate(async () => (await import("/src/stores/articlesStore.js")).filter.set("unread"));
  await expect(list).toContainText("输出 6 字");
  await open(page);
  await expect(widget).toContainText("输出 6 字");
  await push(page, { content: "]" }, "stop");
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "done");
  await expect(page.locator(".nf-backlog-live")).toHaveCount(0);
  expect((await state(page)).groups).toBe(1);
  expect(await requests(page)).toHaveLength(1);
  expect(await writes(page)).toEqual([]);
  expect(await page.evaluate(() => sessionStorage.getItem("nextflux-test-native-storage"))).not.toContain("synthetic private trace");
});

test("uncertain titles resume at the saved excerpt stage without resending titles or storing text", async ({ page }) => {
  await setup(page);
  await page.evaluate(() => { window.bulk.replies = ["[[0,1,2]]", "[[0,1,2]]"]; window.bulk.hold = 2; });
  await start(page);
  const widget = status(page).getByRole("progressbar");
  await expect(widget).toContainText("核对短摘录");
  const [first, second] = await requests(page);
  expect(first.every(a => Object.keys(a).sort().join() === "n,title")).toBe(true);
  expect(second.map(a => a.preview.length)).toEqual([80, 80]);
  expect(JSON.stringify(second)).not.toMatch(/https?:|private.test/);
  expect(await state(page)).toMatchObject({ pendingWidth: 80, completed: 0, groups: 0 });
  await page.evaluate(() => { window.bulk.hold = 3; window.bulk.resume(); });
  await expect(widget).toContainText("核对长摘录");
  const third = (await requests(page))[2];
  expect(third.every(a => a.preview.length > 160 && a.preview.length <= 300)).toBe(true);
  await capture(page, "detail");
  await action(page, "pause").click();
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "paused");
  await expect(status(page)).toContainText("已保存上一步");
  await page.evaluate(async () => window.__startupNative.flush());
  const disk = await page.evaluate(async () => {
    const s = window.ToolBox.storage;
    return JSON.stringify(await s.getMany((await s.keys()).filter(k => k.startsWith("nextflux.backlog."))));
  });
  expect(disk).not.toMatch(/海岸线|合成正文|private.test/);
  await page.reload(); await mock(page); await open(page);
  await expect(status(page)).toContainText("已保存上一步");
  expect(await requests(page)).toEqual([]);
  await start(page);
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "done");
  expect(await requests(page)).toEqual([third]);
  expect((await state(page)).groups).toBe(1);
  expect(await writes(page)).toEqual([]);
});

test("a truncated pair preserves progress without a duplicate billable retry or a partial result", async ({ page }) => {
  await setup(page);
  await page.evaluate(() => { window.bulk.truncate = [1]; });
  await start(page);
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "failed");
  expect(await page.evaluate(() => window.bulk.caps)).toEqual([null]);
  expect(await state(page)).toMatchObject({ completed: 0, groups: 0 });
  await start(page);
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "done");
  expect(await page.evaluate(() => window.bulk.caps)).toEqual([null, null]);
  expect((await state(page)).groups).toBe(1);
  await expect(status(page).locator("code")).toHaveText("[[1,2]]");
  await page.reload(); await mock(page); await open(page);
  await expect(status(page).locator("code")).toHaveCount(0);
  expect((await state(page)).groups).toBe(1);
});

test("persistent truncation in batch two leaves the first saved, and smaller resume starts at batch two", async ({ page }) => {
  await setup(page, true);
  await page.evaluate(() => { window.bulk.truncate = Array.from({length: 15}, (_, i) => i + 2); });
  await start(page);
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "failed");
  await expect(status(page)).toContainText("第 1 批已保存");
  await expect(status(page)).toContainText("第 2 批回复仍被截断");
  await expect(page.locator(".nf-backlog-live")).toHaveCount(0);
  await expect(status(page)).toContainText("将从第 2 批继续");
  const calls = await requests(page);
  expect(calls.length).toBeLessThanOrEqual(2 + Math.ceil(Math.log2(calls[1].length)));
  expect(calls[2].length).toBeLessThan(calls[1].length);
  expect(calls[3].length).toBeLessThan(calls[2].length);
  await capture(page, "cut-off");
  await page.reload(); await mock(page); await open(page);
  await expect(status(page)).toContainText("将从第 2 批继续");
  await action(page, "smaller").click();
  await expect(page.getByRole("alertdialog")).toContainText("32 篇");
  expect(await requests(page)).toEqual([]);
  await confirm(page);
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "done");
  const retry = await requests(page);
  expect(retry[0]).toEqual(calls[1].slice(0, 32));
  expect(retry).not.toContainEqual(calls[0]);
  expect(await state(page)).toMatchObject({ groups: 1, collapsed: 1 });
  expect(await writes(page)).toEqual([]);
});

test("pausing a partial stream drops queued previews without disclosing invalid provider output", async ({ page }) => {
  await setup(page);
  await page.evaluate(() => { window.bulk.stepping = 1; });
  await start(page);
  await push(page, { content: "[[1,2]] provider-private-body" });
  const widget = status(page).getByRole("progressbar");
  await expect(widget).toContainText("输出");
  await expect(widget).not.toContainText("provider-private");
  await expect(widget).not.toContainText("海岸线城际");
  await push(page, { content: "[]" });
  await action(page, "pause").click();
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "paused");
  await expect(page.locator(".nf-backlog-live")).toHaveCount(0);
  expect(await state(page)).toMatchObject({ completed: 0, groups: 0 });
  expect(await requests(page)).toHaveLength(1);
});
test("unread scan needs consent, folds across pages, single open never reads siblings", async ({ page }) => {
  await setup(page);
  expect(await state(page)).toMatchObject({ total: 46, batches: 1, auto: false });
  await action(page, "run").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "取消" }).click();
  expect(await requests(page)).toEqual([]);
  await start(page);
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "done");
  await capture(page, "settings");
  expect(await state(page)).toMatchObject({ groups: 1, collapsed: 1, enabled: true, auto: false });
  expect(JSON.stringify(await requests(page))).not.toMatch(/https?:|91000|91500|已读报道|隐藏消息/);
  await close(page);
  await expect(folder(page)).toHaveText(/2 篇.*2 未读/);
  await capture(page, "closed");
  const toggle = page.locator("[data-backlog-toolbar] button");
  await toggle.click();
  await expect(folder(page)).toHaveCount(0);
  await toggle.click();
  await folder(page).click();
  const children = page.locator("[data-backlog-child] [data-article-id]");
  await expect(children).toHaveCount(2);
  await capture(page, "expanded");
  expect(await writes(page)).toEqual([]);
  await children.first().click();
  await expect.poll(() => writes(page)).toEqual([{ entry_ids: [91000], status: "read" }]);
});
test("persisted checkpoint resumes only unfinished batches after a restart", async ({ page }) => {
  await setup(page, true);
  const { batches } = await state(page);
  expect(batches).toBeGreaterThan(1);
  await page.evaluate(() => { window.bulk.hold = 2; });
  await start(page);
  await expect.poll(async () => (await requests(page)).length).toBe(2);
  const first = (await requests(page))[0];
  await action(page, "pause").click();
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "paused");
  expect(await state(page)).toMatchObject({ completed: 1, hasResult: false });
  await page.reload();
  await mock(page);
  await open(page);
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "paused");
  expect(await requests(page)).toEqual([]);
  await start(page);
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "done");
  const calls = await requests(page);
  expect(calls).toHaveLength(batches - 1);
  expect(calls).not.toContainEqual(first);
  expect((await state(page)).groups).toBe(1);
});
test("failure or discarded plan preserves old result, split and clear are reversible locally", async ({ page }) => {
  await setup(page);
  await start(page);
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "done");
  await page.evaluate(() => { window.bulk.invalid = true; });
  await action(page, "full").click();
  await start(page);
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "failed");
  expect((await state(page)).groups).toBe(1);
  await action(page, "discard").click();
  await confirm(page);
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "done");
  await close(page);
  await folder(page).click({ button: "right" });
  await page.getByText("拆开此组", { exact: true }).click();
  await expect(folder(page)).toHaveCount(0);
  await open(page);
  await action(page, "full").click();
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "ready");
  expect(await state(page)).toMatchObject({ groups: 0, batches: 0 });
  await action(page, "clear").click();
  await confirm(page);
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "idle");
  expect(await writes(page)).toEqual([]);
  expect(await page.evaluate(async () => (await window.ToolBox.storage.keys()).filter(k => k.startsWith("nextflux.backlog.")))).toEqual([]);
});

test("display switch affects only unread; explicit group read targets exactly its two members", async ({ page }) => {
  await setup(page);
  await start(page);
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "done");
  await action(page, "show").click();
  await expect.poll(async () => (await state(page)).enabled).toBe(false);
  await close(page);
  await expect(folder(page)).toHaveCount(0);
  await open(page);
  await action(page, "show").click();
  await expect.poll(async () => (await state(page)).enabled).toBe(true);
  await close(page);
  await expect(folder(page)).toBeVisible();
  await page.evaluate(async () => (await import("/src/stores/articlesStore.js")).filter.set("all"));
  await expect(folder(page)).toHaveCount(0);
  await page.evaluate(async () => (await import("/src/stores/articlesStore.js")).filter.set("unread"));
  await expect(folder(page)).toBeVisible();
  expect(await writes(page)).toEqual([]);
  await page.locator("[data-backlog-folder] .nf-today-read").click();
  await expect.poll(() => writes(page)).toEqual([{ entry_ids: [91000, 91500], status: "read" }]);
});

test("opted-in sync compares a smaller new ID with only one old representative; service change revokes consent", async ({ page }) => {
  await setup(page);
  await start(page);
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "done");
  await action(page, "auto").click();
  await expect(page.getByRole("alertdialog")).toContainText("8 批");
  await confirm(page);
  await expect.poll(async () => (await state(page)).auto).toBe(true);
  await page.evaluate(async () => {
    const db = await import("/src/db/storage.js");
    const sync = await import("/src/stores/syncStore.js");
    const time = new Date().toISOString();
    await db.addArticles([{ id: 7, title: "海岸线城际周六加开夜间列车：时间表", feedId: 1, status: "unread", content: "简讯",
      url: "https://example.test/7", published_at: time, created_at: time }]);
    sync.lastSync.set(new Date());
    sync.syncCommitted.set({ outcome: "committed", newEntryIds: [7] });
  });
  await expect.poll(async () => (await state(page)).collapsed).toBe(2);
  const calls = await requests(page);
  expect(calls).toHaveLength(2);
  expect(calls[1]).toHaveLength(2);
  expect(calls[1].some(a => a.title.includes("时间表"))).toBe(true);
  await page.evaluate(async () => (await import("/src/stores/settingsStore.js")).updateSettings({ aiModel: "another-test-model" }));
  await expect.poll(async () => (await state(page)).auto).toBe(false);
  await action(page, "scan").click();
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "ready");
  expect(await state(page)).toMatchObject({ changed: 0, batches: 0 });
  await action(page, "run").click();
  await confirm(page);
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "done");
  expect(await requests(page)).toHaveLength(2);
  expect(await writes(page)).toEqual([]);
});

test("consent never sends entries removed from the visible unread scope after scan", async ({ page }) => {
  await setup(page);
  await page.evaluate(async () => {
    const db = await import("/src/db/storage.js");
    await db.patchArticleState([{ id: 91500, status: "read" }]);
  });
  await start(page);
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "done");
  expect(await state(page)).toMatchObject({ groups: 0, total: 45 });
  expect(await requests(page)).toEqual([]);
  expect(await writes(page)).toEqual([]);
});

test("active bulk work survives reads, stars, route switches and sync; new arrivals wait for the next scan", async ({ page }) => {
  await setup(page, true);
  const { batches } = await state(page);
  expect(batches).toBeGreaterThan(1);
  expect(await bulkJobs(page)).toEqual([]);
  await page.evaluate(() => { window.bulk.hold = 1; window.bulk.replies = ["[[0,1,2]]"]; });
  await start(page);
  await page.waitForFunction(() => !!window.bulk.resume);
  const [job] = await bulkJobs(page);
  expect(job.kind).toBe("bulk");
  const [titles] = await requests(page);
  expect(titles.slice(0, 2).every(a => a.title.includes("海岸线城际"))).toBe(true);
  await close(page);
  await page.evaluate(async () => {
    const db = await import("/src/db/storage.js");
    const store = await import("/src/stores/articlesStore.js");
    const sync = await import("/src/stores/syncStore.js");
    const feeds = await import("/src/stores/feedsStore.js");
    store.filter.set("all");
    // A real acknowledged user read in the pending pair, plus a sync that
    // marks every remaining title batch read, must not trim this run.
    await store.updateArticleStatus({ id: 91000 }, "read");
    await db.patchArticleState([{ id: 91500, starred: 1 }, ...Array.from({ length: 145 }, (_, i) =>
      ({ id: 91000 + (i + 5) * 500, status: "read" }))]);
    await db.addFeeds([{ id: 4, title: "新订阅", categoryId: 7 }]);
    // The fresh copy even displaces 91000 under URL deduplication, but
    // must not cancel or substitute itself into the pending excerpt pair.
    const time = new Date(Date.now() + 60000).toISOString();
    await db.addArticles([{ id: 7, feedId: 4, title: "海岸线城际周六加开夜间列车：新到稿", status: "unread",
      content: "新到正文", url: "https://article.test/0", published_at: time, created_at: time }]);
    await feeds.loadFeeds();
    sync.lastSync.set(new Date());
    sync.syncCommitted.set({ outcome: "committed", newEntryIds: [7] });
    store.filter.set("unread");
  });
  expect(await bulkJobs(page)).toEqual([job]);
  expect(await state(page)).toMatchObject({ phase: "running", completed: 0 });
  await page.evaluate(() => window.bulk.resume());
  await open(page);
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "done");
  expect(await bulkJobs(page)).toEqual([]);
  const calls = await requests(page);
  expect(calls.length).toBeGreaterThanOrEqual(batches + 1);
  expect(calls[1].map(a => a.preview.length)).toEqual([80, 80]);
  expect(calls[1].map(a => a.title)).toEqual(titles.slice(0, 2).map(a => a.title));
  expect(calls.slice(2).flat().some(a => a.title.includes("Rocket"))).toBe(true);
  expect(JSON.stringify(calls)).not.toMatch(/已读报道|隐藏消息|新到稿/);
  expect(await state(page)).toMatchObject({ groups: 0, total: 2 });
  expect(await writes(page)).toEqual([{ entry_ids: [91000], status: "read" }]);
  expect(await page.evaluate(async () => {
    const db = await import("/src/db/storage.js");
    return [(await db.getArticleMetadata(91000)).status, (await db.getArticleMetadata(91500)).starred];
  })).toEqual(["read", 1]);
  await action(page, "scan").click();
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "ready");
  expect(await state(page)).toMatchObject({ changed: 1, total: 3 });
  expect(await bulkJobs(page)).toEqual([]);
});

test("a changed article cannot leak its old excerpt after a sync; resume skips the replacement", async ({ page }) => {
  await setup(page);
  await page.evaluate(() => { window.bulk.hold = 1; window.bulk.replies = ["[[0,1,2]]"]; });
  await start(page);
  await page.waitForFunction(() => !!window.bulk.resume);
  await page.evaluate(async () => {
    const db = await import("/src/db/storage.js");
    const sync = await import("/src/stores/syncStore.js");
    const row = await db.getArticleMetadata(91500);
    await db.addArticles([{ id: row.id, feedId: row.feedId, title: row.title, status: "unread",
      content: "更新后的不同正文", url: row.url, published_at: row.published_at, created_at: row.created_at }]);
    sync.lastSync.set(new Date());
    sync.syncCommitted.set({ outcome: "committed", newEntryIds: [] });
    window.bulk.resume();
  });
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "paused");
  expect(await state(page)).toMatchObject({ hasPlan: true, completed: 0, pendingWidth: 80 });
  expect(await bulkJobs(page)).toEqual([]);
  expect(await requests(page)).toHaveLength(1);
  await start(page);
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "done");
  expect(await state(page)).toMatchObject({ groups: 0, total: 45 });
  expect(await requests(page)).toHaveLength(1);
  expect(await writes(page)).toEqual([]);
});

test("stopping a global bulk job aborts the stream and preserves its durable cursor", async ({ page }) => {
  await setup(page, true);
  await page.evaluate(() => { window.bulk.hold = 2; });
  await start(page);
  await page.waitForFunction(() => !!window.bulk.resume);
  const [job] = await bulkJobs(page);
  await close(page);
  await page.evaluate(async id => (await import("/src/toolbox/ai-jobs.js")).stopAiJob(id), job.id);
  await expect.poll(async () => (await state(page)).phase).toBe("paused");
  expect(await page.evaluate(() => window.bulk.cancelled)).toBe("2");
  expect(await bulkJobs(page)).toEqual([]);
  expect(await state(page)).toMatchObject({ completed: 1, hasPlan: true, hasResult: false });
  const first = (await requests(page))[0];
  await open(page);
  await start(page);
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "done");
  expect((await requests(page)).slice(2)).not.toContainEqual(first);
  expect(await writes(page)).toEqual([]);
});

test("automatic bursts over eight batches wait for manual approval without sending any new prompts", async ({ page }) => {
  await setup(page, false, true);
  await start(page);
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "done");
  await action(page, "auto").click();
  await confirm(page);
  await expect.poll(async () => (await state(page)).auto).toBe(true);
  await page.evaluate(async () => {
    const db = await import("/src/db/storage.js");
    const sync = await import("/src/stores/syncStore.js");
    const time = new Date().toISOString();
    await db.addArticles(Array.from({ length: 1050 }, (_, i) => ({ id: i + 1, title: `Planet${i >> 1} Voyage${i >> 1} ${i}`,
      feedId: 1, status: "unread", content: "", url: `https://example.test/${i}`, published_at: time, created_at: time })));
    sync.lastSync.set(new Date());
    sync.syncCommitted.set({ outcome: "committed", newEntryCount: 1050 });
  });
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "ready", { timeout: 20000 });
  expect(await state(page)).toMatchObject({ completed: 0, changed: 1050, groups: 1 });
  expect((await state(page)).batches).toBeGreaterThan(8);
  expect(await requests(page)).toHaveLength(1);
});

test("automatic retry and split calls count toward the eight-request ceiling", async ({ page }) => {
  await setup(page);
  await start(page);
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "done");
  await action(page, "auto").click(); await confirm(page);
  await expect.poll(async () => (await state(page)).auto).toBe(true);
  await page.evaluate(async () => {
    // Force more than eight actual title calls even when no cross-page pair
    // warrants review. Earlier releases always reviewed every split page.
    window.bulk.truncate = [2, 3, 4];
    const db = await import("/src/db/storage.js");
    const sync = await import("/src/stores/syncStore.js");
    const time = new Date().toISOString();
    await db.addArticles(Array.from({ length: 128 }, (_, i) => ({ id: i + 1, title: `Planet${i >> 1} Voyage${i >> 1} ${i}`,
      feedId: 1, status: "unread", content: "", url: `https://example.test/${i}`, published_at: time, created_at: time })));
    sync.lastSync.set(new Date());
    sync.syncCommitted.set({ outcome: "committed", newEntryCount: 128 });
  });
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "paused", { timeout: 20000 });
  expect(await state(page)).toMatchObject({ completed: 0, hasPlan: true, groups: 1 });
  expect(await requests(page)).toHaveLength(1 + 8);
  await expect(page.locator(".nf-backlog-live")).toHaveCount(0);
});

test("a page of hidden siblings cannot strand later independent stories or mark them read", async ({ page }) => {
  await setup(page);
  await action(page, "discard").click();
  await confirm(page);
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "idle");
  await page.evaluate(async () => {
    const db = await import("/src/db/storage.js");
    const sync = await import("/src/stores/syncStore.js");
    const time = new Date(Date.now() + 86400000).toISOString();
    await db.addArticles(Array.from({ length: 63 }, (_, i) => ({ id: i + 1, title: `【来源${i}】海岸线城际周六加开夜间列车`,
      feedId: 1, status: "unread", content: "", url: `https://example.test/${i}`, published_at: time, created_at: time })));
    sync.lastSync.set(new Date());
  });
  await action(page, "scan").click();
  await start(page);
  await expect(status(page)).toHaveAttribute("data-backlog-phase", "done");
  await close(page);
  await expect(folder(page)).toBeVisible();
  await expect(page.locator('[data-article-id="92000"]').first()).toBeVisible();
  expect(await writes(page)).toEqual([]);
});
