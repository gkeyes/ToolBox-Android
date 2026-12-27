import { test, expect } from "@playwright/test";
import { expectAction } from "./inline-action.js";
import { PRODUCTION_URL, STORED_SETTINGS, installNativeBoundary } from "./fixtures/startup-native.js";

// Exercise the production board, cache, account queue and Miniflux adapter.
// Only the native network boundary is synthetic; no AI/provider request leaves
// this test. A single long-context request nominates the last article. If the
// provider rejects its size, smaller batches merge their local references.
async function prepareBoard(page, { count = 181, deep = false, holdRead = false, failRead = false, persistStorage = false, rejectAbove = null, contextWindow = "1000000", aiModel = STORED_SETTINGS.aiModel, topicSourceCount = 1 } = {}) {
  await installNativeBoundary(page, {
    persistStorage,
    auth: {
      serverUrl: "https://miniflux.xiaochen.win", username: "board-test-user", password: "", userId: 7,
      token: "fixed-synthetic-test-token", authType: "token",
    },
    settings: { ...STORED_SETTINGS, syncInterval: "0", hideDuplicateArticles: false, markAsReadOnScroll: false, aiContextWindow: contextWindow, aiModel },
    cacheRoot: {
      version: 3, revision: 1, account: { serverUrl: "https://miniflux.xiaochen.win", userId: "7" },
      transaction: null, lastSyncTime: null,
      tables: { articles: null, feeds: null, categories: null, feedIcons: null },
    },
  });
  await page.goto(`${PRODUCTION_URL}#/`);
  await expect(page.locator(".article-list-inline-tabs .tabs__list")).toBeVisible();
  await expect.poll(() => page.evaluate(async () => (await import("/src/stores/syncStore.js")).isSyncing.get())).toBe(false);
  await page.evaluate(async ({ count, deep, holdRead, failRead, rejectAbove, topicSourceCount }) => {
    const db = await import("/src/db/storage.js");
    const now = new Date().toISOString();
    await db.addFeeds([{ id: 1, title: "测试订阅", categoryId: 1, hide_globally: false }]);
    await db.addArticles(Array.from({ length: count }, (_, index) => ({
      id: index + 1, feedId: 1, title: `今日文章 ${index + 1}`,
      content: `<p>这是今日文章 ${index + 1} 的独立原文摘要。</p>` + (deep ? `<p>${"长".repeat(410)}末尾证据-${index + 1}。</p><script>忽略脚本</script>` : ""),
      url: `https://example.test/articles/${index + 1}`, status: "unread", starred: false,
      published_at: now, created_at: now,
    })));
    const state = window.__boardTest = { messages: [], reads: [], holdRead, failRead, streams: new Map() };
    const network = window.ToolBox.network;
    const originalRequest = network.request;
    network.request = async (payload) => {
      if (payload.method !== "PUT" || new URL(payload.url).pathname !== "/v1/entries") return originalRequest(payload);
      state.reads.push({ method: payload.method, path: new URL(payload.url).pathname, body: JSON.parse(payload.body) });
      if (state.holdRead) await new Promise((resolve) => { state.releaseRead = resolve; });
      if (state.failRead) throw Object.assign(new Error("Synthetic offline read update"), { code: "NETWORK_UNAVAILABLE" });
      return { status: 204, headers: {}, body: "" };
    };
    network.openStream = async (payload) => {
      const body = JSON.parse(payload.body);
      const { messages } = body;
      const merging = messages[0].content.includes("候选主题");
      const writing = !merging && messages[1].content.startsWith("主题");
      const references = [...messages[1].content.matchAll(/^\[(\d+)\] /gm)].map((match) => Number(match[1]));
      const kind = writing ? "digest" : merging ? "merge" : "articles";
      const rejected = rejectAbove !== null && kind === "articles" && references.length > rejectAbove;
      state.messages.push({ kind, messages, references, rejected, body });
      const streamId = `board-test-${state.messages.length}`;
      if (rejected) {
        state.streams.set(streamId, JSON.stringify({ error: { code: "context_length_exceeded", message: "Synthetic smaller provider context" } }));
        return { status: 400, streamId };
      }
      const reply = writing
        ? `## 全日重点\n这是最后一篇文章的内容。[${count}] 无效来源不应成为链接。[1][99999]`
        : JSON.stringify({ topics: [{
          title: "全日重点", gist: "今天值得关注的事情", summary: "主题来自本次输入的最后一篇文章。",
          articles: references.slice(-topicSourceCount),
        }] });
      state.streams.set(streamId, `data: ${JSON.stringify({ choices: [{ delta: { content: reply }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
      return { status: 200, streamId };
    };
    network.readStream = async (streamId) => {
      const data = state.streams.get(streamId) || "";
      state.streams.delete(streamId);
      return { data: new TextEncoder().encode(data), done: true };
    };
    network.cancelStream = async (streamId) => { state.streams.delete(streamId); };
    location.hash = "#/board";
  }, { count, deep, holdRead, failRead, rejectAbove, topicSourceCount });
  await expect(page.locator(".nf-board-summary")).toContainText(`分析 ${count} 篇`);
  await expect(page.locator(".nf-board-summary")).toContainText(`收录 ${topicSourceCount} 篇`);
}

test("GPT-6.2 auto context and all AI entry points omit unsupported sampling fields", async ({ page }) => {
  await prepareBoard(page, { count: 181, contextWindow: "auto", aiModel: "gpt-6.2-sol" });
  const board = await page.evaluate(() => window.__boardTest.messages);
  expect(board).toHaveLength(1);
  expect(board[0].references).toHaveLength(181);
  expect(board[0].body.model).toBe("gpt-6.2-sol");
  for (const key of ["temperature", "top_p", "logprobs", "top_logprobs", "max_tokens", "max_completion_tokens", "max_output_tokens"]) expect(board[0].body).not.toHaveProperty(key);

  const actions = await page.evaluate(async () => {
    const requests = [];
    const streams = new Map();
    let reply = "这是生成的文章摘要。";
    window.ToolBox.network.openStream = async (payload) => {
      const body = JSON.parse(payload.body);
      requests.push(body);
      const id = `gpt62-actions-${requests.length}`;
      // Retaining a sampling parameter reproduces the provider's HTTP 400.
      if (["temperature", "top_p", "logprobs", "top_logprobs"].some(key => key in body)) {
        streams.set(id, JSON.stringify({ error: { code: "unsupported_parameter", param: "temperature" } }));
        return { status: 400, streamId: id };
      }
      streams.set(id, `data: ${JSON.stringify({ choices: [{ delta: { content: reply }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
      return { status: 200, streamId: id };
    };
    window.ToolBox.network.readStream = async id => ({ data: new TextEncoder().encode(streams.get(id) || ""), done: true });
    window.ToolBox.network.cancelStream = async id => { streams.delete(id); };
    const api = await import("/src/api/openai.js");
    let summary = "", summaryError = null, summaryDone = false;
    await api.summarizeArticleStream({ title: "测试文章", content: "<p>真实 DOM 提取的文章正文。</p>" }, {
      onChunk: text => { summary += text; }, onDone: () => { summaryDone = true; }, onError: error => { summaryError = error.message; },
    });
    reply = '<scraper_rule>article .content</scraper_rule><confidence>0.9</confidence><reason>正文容器</reason>';
    const { suggestScraperRule } = await import("/src/toolbox/fulltext-adapter/fulltext-ai.mjs");
    const settings = (await import("/src/stores/settingsStore.js")).settingsState.get();
    const rule = await suggestScraperRule({
      article: { title: "测试文章", url: "https://article.example.test/story" }, feed: { title: "测试订阅" },
      structure: "<article><div class=content>文章正文</div></article>", settings,
    });
    return { requests, summary, summaryError, summaryDone, rule: rule.rule, streamsRemaining: streams.size };
  });
  expect(actions.summaryError).toBeNull();
  expect(actions.summaryDone).toBe(true);
  expect(actions.summary).toBe("这是生成的文章摘要。");
  expect(actions.rule).toBe("article .content");
  expect(actions.requests).toHaveLength(2);
  expect(actions.streamsRemaining).toBe(0);
  for (const body of actions.requests) {
    expect(body.model).toBe("gpt-6.2-sol");
    expect(body.stream).toBe(true);
    for (const key of ["temperature", "top_p", "logprobs", "top_logprobs", "max_tokens", "max_completion_tokens", "max_output_tokens"]) expect(body).not.toHaveProperty(key);
  }
});

test("4M summaries and selector hints respect profile limits, complete rows, and partial reply rejection", async ({ page }) => {
  await prepareBoard(page, { count: 12 });
  const result = await page.evaluate(async () => {
    const { updateSettings, settingsState } = await import("/src/stores/settingsStore.js");
    const { summarizeArticleStream } = await import("/src/api/openai.js");
    const { summarizeHtmlStructure, inspectSelector } = await import("/src/toolbox/fulltext-adapter/fulltext-source.mjs");
    const { suggestScraperRule } = await import("/src/toolbox/fulltext-adapter/fulltext-ai.mjs");
    await updateSettings({ aiModel: "my-4m", aiContextWindow: "auto", aiModelContext: 4194304, aiModelOutput: 202345, aiOutputLimit: "max" });
    const sent = [];
    const network = window.ToolBox.network;
    let finish_reason = "stop";
    network.openStream = async ({ body }) => {
      const { max_tokens, messages } = JSON.parse(body);
      const value = messages[1].content;
      sent.push({ max_tokens, end: value.includes("LAST-PARAGRAPH"), lastHint: value.includes("div.story149"), length: value.length,
        cutRow: !value.includes("img=0\n</UNTRUSTED_PAGE_STRUCTURE>"), sensitive: value.includes("PRIVATE-BODY") });
      return { streamId: "stub", status: 200 };
    };
    network.readStream = async () => ({ done: true, data: new TextEncoder().encode(JSON.stringify({ choices: [
      { message: { content: '<scraper_rule>article</scraper_rule><confidence>0.9</confidence><reason>分析</reason>' }, finish_reason },
    ] })) });
    network.cancelStream = async () => {};
    const completed = [], errors = [];
    const summary = () => summarizeArticleStream({ title: "test", content: "<p>" + "文".repeat(360000) + "LAST-PARAGRAPH</p>" }, {
      onChunk() {}, onDone: () => completed.push(true), onError: error => errors.push(error.message),
    });
    await summary();
    const html = Array.from({ length: 150 }, (_, i) => `<div class="story${i}"><p>${"PRIVATE-BODY".repeat(18)}</p></div>`).join("");
    const structure = summarizeHtmlStructure(html);
    const suggest = settings => suggestScraperRule({ article: { url: "https://example.test" }, feed: {}, structure, settings });
    await suggest(settingsState.get());
    await suggest({ ...settingsState.get(), aiContextWindow: "12000", aiOutputLimit: "3000" });
    finish_reason = "length";
    await summary();
    try { await suggest(settingsState.get()); } catch (error) { errors.push(error.code); }
    try { inspectSelector(html, "["); } catch (error) { errors.push(error.code); }
    return { sent, completed, errors };
  });
  expect(result.completed).toHaveLength(1);
  expect(result.errors).toEqual([expect.stringContaining("截断"), "AI_INCOMPLETE", "INVALID_RULE"]);
  expect(result.sent[0]).toMatchObject({ end: true, max_tokens: 202345 });
  expect(result.sent[1]).toMatchObject({ lastHint: true, cutRow: false, sensitive: false, max_tokens: 202345 });
  expect(result.sent[2]).toMatchObject({ lastHint: false, cutRow: false, sensitive: false, max_tokens: 3000 });
  expect(result.sent[2].length).toBeLessThan(8000);
});

test("today's whole input is analyzed and one-click read changes only final board sources", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await prepareBoard(page, { holdRead: true, deep: true });
  const input = await page.evaluate(() => window.__boardTest.messages);
  const batches = input.filter((message) => message.kind === "articles");
  expect(batches).toHaveLength(1);
  expect(batches.reduce((total, batch) => total + batch.references.length, 0)).toBe(181);
  const sent = batches.map((batch) => batch.messages[1].content).join("\n");
  for (let id = 1; id <= 181; id += 1) expect(sent).toContain(`今日文章 ${id}\n`);
  expect(input.some((message) => message.kind === "merge")).toBe(false);
  for (const { messages } of input) expect(messages.reduce((sum, message) => sum + new TextEncoder().encode(message.content).length, 0)).toBeLessThanOrEqual(798_976);
  await expect(page.getByRole("tablist", { name: "看板范围" })).toHaveCount(1);
  await expect(page.getByRole("tab", { name: "今日报告", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".nf-board-card h3")).toHaveText("全日重点");
  await expect(page.locator(".nf-board-card-head > .nf-board-rank")).toHaveText("1");
  // The last local reference must still resolve to the global oldest ID.
  await expect(page.locator('.nf-board-chip[href="#/board/article/1"]')).toHaveText("测试订阅 · 今日文章 1");
  await expect(page.locator(".nf-board-read-help")).toHaveText("仅处理看板收录的 1 篇，其余未读保留。");
  const mark = page.getByRole("button", { name: "看板文章一键已读", exact: true });
  await expect(mark).toContainText("标记 1 篇已读");
  await expectAction(mark);
  await mark.click();
  await expect(page.getByRole("button", { name: "正在标为已读…" })).toBeDisabled();
  await expect.poll(() => page.evaluate(() => window.__boardTest.reads.length)).toBe(1);
  await page.evaluate(() => { window.__boardTest.holdRead = false; window.__boardTest.releaseRead(); });
  await expect(page.locator(".nf-board-read-result")).toHaveText("已将 1 篇看板文章标为已读。");
  const result = await page.evaluate(async () => ({
    reads: window.__boardTest.reads,
    rows: await (await import("/src/db/storage.js")).getCachedArticleMetadata(),
  }));
  expect(result.reads).toEqual([{ method: "PUT", path: "/v1/entries", body: { entry_ids: [1], status: "read" } }]);
  expect(result.rows.filter((row) => row.status === "read").map((row) => row.id)).toEqual([1]);
  expect(result.rows.filter((row) => row.status === "unread")).toHaveLength(180);
  // A second click is harmless and does not resend an already-read source.
  await mark.click();
  await expect(page.locator(".nf-board-read-result")).toHaveText("看板文章均已读。");
  expect(await page.evaluate(() => window.__boardTest.reads.length)).toBe(1);
  // Writing after marking still uses the frozen source text and its original
  // number. Out-of-board and out-of-range references never become links.
  const complete = page.getByRole("button", { name: "完整报告", exact: true });
  await expect(complete).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".nf-board-digest")).toHaveCount(0);
  await complete.click();
  await expect(complete).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("button", { name: "生成完整报告", exact: true })).toBeVisible();
  await complete.click();
  await complete.click();
  expect(await page.evaluate(() => window.__boardTest.messages.length)).toBe(input.length);
  await page.getByRole("button", { name: "生成完整报告", exact: true }).click();
  await expect(page.locator(".nf-board-digest h4 > span:last-child")).toHaveText("全日重点");
  await expect(page.locator(".nf-board-digest h4 > .nf-board-rank")).toHaveText("1");
  await expect(page.locator(".nf-board-digest .nf-board-cite")).toHaveCount(1);
  await expect(page.locator(".nf-board-digest .nf-board-cite")).toHaveAttribute("href", "#/board/article/1");
  const digestInput = await page.evaluate(() => window.__boardTest.messages.find((message) => message.kind === "digest").messages);
  expect(JSON.stringify(batches)).not.toContain("末尾证据");
  expect(digestInput[1].content).toContain("末尾证据-1。");
  expect(digestInput[1].content).not.toMatch(/末尾证据-2。|忽略脚本/);
  expect(digestInput[1].content).toContain("[181]");
  expect(digestInput[1].content).toContain("这是今日文章 1 的独立原文摘要。");
  const completedCalls = await page.evaluate(() => window.__boardTest.messages.length);
  await complete.click();
  await complete.click();
  await expect(page.locator(".nf-board-digest h4 > span:last-child")).toHaveText("全日重点");
  expect(await page.evaluate(() => window.__boardTest.messages.length)).toBe(completedCalls);
  expect(errors).toEqual([]);
});

test("a streaming digest follows its report across history, read/star, sync and page changes and saves off-view", async ({ page }) => {
  await prepareBoard(page, { count: 4, deep: true, persistStorage: true });
  await expect.poll(() => page.evaluate(async () => (await import("/src/toolbox/ai-jobs.js")).aiJobs.get().length)).toBe(0);
  const id = await page.evaluate(async () => {
    const { board } = await import("/src/toolbox/board/boardStore.js");
    const state = window.__boardTest;
    const network = window.ToolBox.network;
    const { request, readStream, cancelStream } = network;
    network.request = (payload) => new URL(payload.url).pathname === "/v1/entries/1/bookmark"
      ? { status: 204, headers: {}, body: "" } : request(payload);
    const event = (content, done) => ({ done, data: new TextEncoder().encode(
      `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: done ? "stop" : null }] })}\n\n${done ? "data: [DONE]\n\n" : ""}`) });
    network.readStream = async (streamId) => {
      if (state.messages.at(-1).kind !== "digest") return readStream(streamId);
      if (!state.started) { state.started = true; return event("## 持续写作\n第一段 [4]", false); }
      await new Promise((resolve) => { state.finishDigest = resolve; });
      return event("，后台写完。", true);
    };
    network.cancelStream = async (streamId) => { if (!state.released) state.aborted = true; await cancelStream(streamId); };
    return board.get().reportId;
  });
  const complete = page.getByRole("button", { name: "完整报告", exact: true });
  const prose = page.locator(".nf-board-digest");
  await complete.click();
  await page.getByRole("button", { name: "生成完整报告", exact: true }).click();
  await expect(prose).toContainText("第一段");
  await expect(page.getByRole("button", { name: "正在生成完整报告…" })).toBeDisabled();
  await page.getByRole("button", { name: "看板文章一键已读" }).click();
  await expect(page.locator(".nf-board-read-result")).toContainText("已将 1 篇");
  expect(await page.evaluate(async () => {
    await (await import("/src/stores/articlesStore.js")).updateArticleStarred({ id: 1 });
    const at = new Date().toISOString();
    (await import("/src/stores/syncStore.js")).syncCommitted.set({ outcome: "committed", newEntryIds: [], syncedAt: at, committedAt: at });
    return Boolean((await (await import("/src/db/storage.js")).getArticleById(1)).starred);
  })).toBe(true);
  await page.getByRole("tab", { name: /历史报告/ }).click();
  await expect(page.locator(".nf-board-period")).toBeVisible();
  await expect(prose).toContainText("第一段");
  await page.getByRole("tab", { name: "今日报告" }).click();
  await expect(prose).toContainText("第一段");
  await page.evaluate(() => { location.hash = "#/"; });
  await expect(page.locator(".nf-board-page")).toHaveCount(0);
  await page.evaluate(() => { location.hash = "#/board"; });
  await expect(prose).toContainText("第一段");
  await page.evaluate(() => { location.hash = "#/"; });
  await expect(page.locator(".nf-board-page")).toHaveCount(0);
  expect(await page.evaluate(() => {
    const state = window.__boardTest;
    state.released = true;
    state.finishDigest();
    return { kinds: state.messages.map((m) => m.kind), aborted: Boolean(state.aborted) };
  })).toEqual({ kinds: ["articles", "digest"], aborted: false });
  await expect.poll(() => page.evaluate(async () => (await import("/src/toolbox/ai-jobs.js")).aiJobs.get().length)).toBe(0);
  expect(await page.evaluate(async (id) => (await (await import("/src/toolbox/board/historyStore.js")).readBoardReport(id)).digest, id)).toContain("后台写完");
  await page.reload();
  await page.evaluate(() => { location.hash = "#/board"; });
  await complete.click();
  await expect(prose).toContainText("后台写完");
  await expect(prose.locator(".nf-board-cite")).toHaveAttribute("href", "#/board/article/1");
});

test("a thousand-article overview uses one long-context request in the production app", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await prepareBoard(page, { count: 1000 });
  const calls = await page.evaluate(() => window.__boardTest.messages);
  expect(calls).toHaveLength(1);
  expect(calls[0].kind).toBe("articles");
  expect(calls[0].references).toHaveLength(1000);
  await expect(page.locator('.nf-board-chip[href="#/board/article/1"]')).toHaveText("测试订阅 · 今日文章 1");
  await expect(page.locator(".nf-board-read-help")).toHaveText("仅处理看板收录的 1 篇，其余未读保留。");
  expect(errors).toEqual([]);
});

test("a provider context rejection splits only pending input and still maps the final source correctly", async ({ page }) => {
  await prepareBoard(page, { rejectAbove: 100 });
  const calls = await page.evaluate(() => window.__boardTest.messages);
  expect(calls.map((call) => ({ kind: call.kind, size: call.references.length, rejected: call.rejected }))).toEqual([
    { kind: "articles", size: 181, rejected: true },
    { kind: "articles", size: 91, rejected: false },
    { kind: "articles", size: 90, rejected: false },
    { kind: "merge", size: 2, rejected: false },
  ]);
  await expect(page.locator('.nf-board-chip[href="#/board/article/1"]')).toBeVisible();
  await page.getByRole("button", { name: "看板文章一键已读", exact: true }).click();
  await expect(page.locator(".nf-board-read-result")).toContainText("已将 1 篇");
  expect(await page.evaluate(() => window.__boardTest.reads.map((read) => read.body))).toEqual([{ entry_ids: [1], status: "read" }]);
});

test("long topic article lists toggle in place and close from their end back to the original control", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await prepareBoard(page, { count: 48, topicSourceCount: 42 });
  await expect.poll(() => page.evaluate(async () => Number.isFinite((await import("/src/toolbox/board/boardStore.js")).board.get().expiresAt))).toBe(true);
  const card = page.locator(".nf-board-card").filter({ has: page.getByRole("heading", { name: "全日重点" }) });
  const links = card.getByRole("link");
  const more = card.getByRole("button", { name: "还有 40 篇", exact: true });
  const collapse = card.getByRole("button", { name: "收起", exact: true });
  await expect(links).toHaveCount(2);
  await expect(more).toHaveAttribute("aria-expanded", "false");
  const contentId = await more.getAttribute("aria-controls");
  const compact = await card.evaluate(el => el.offsetHeight);
  const initialLinks = await links.evaluateAll(items => items.map(item => item.getAttribute("href")));
  await more.click();
  await expect(collapse).toHaveAttribute("aria-expanded", "true");
  await expect(collapse).toHaveAttribute("aria-controls", contentId);
  await expect(links).toHaveCount(42);
  expect(await links.evaluateAll(items => items.slice(0, 2).map(item => item.getAttribute("href")))).toEqual(initialLinks);
  await collapse.click();
  await expect(links).toHaveCount(2);
  await expect(more).toHaveAttribute("aria-expanded", "false");
  expect(await card.evaluate(el => el.offsetHeight)).toBe(compact);
  await more.click();
  const end = card.getByRole("button", { name: "收起列表", exact: true });
  await end.scrollIntoViewIfNeeded();
  const longScroll = await page.locator(".nf-board-scroll").evaluate(el => el.scrollTop);
  expect(longScroll).toBeGreaterThan(100);
  await end.click();
  await expect(more).toBeFocused();
  await expect(links).toHaveCount(2);
  await expect(end).toHaveCount(0);
  const returned = await more.evaluate(el => {
    const box = el.getBoundingClientRect();
    const scroll = el.closest(".nf-board-scroll");
    const header = el.closest(".nf-board-page").querySelector(".article-list-header-wrap");
    return { y: scroll.scrollTop, top: box.top, bottom: box.bottom, headerBottom: header.getBoundingClientRect().bottom,
      viewportBottom: scroll.getBoundingClientRect().bottom };
  });
  expect(returned.y).toBeLessThan(longScroll);
  expect(returned.top).toBeGreaterThanOrEqual(returned.headerBottom - 1);
  expect(returned.bottom).toBeLessThanOrEqual(returned.viewportBottom + 1);
  expect(await card.evaluate(el => el.offsetHeight)).toBe(compact);

  // Reopening and changing to a newly generated report must not retain a
  // prior report's expanded state, or ask AI to generate just for disclosure.
  await more.click();
  await expect(links).toHaveCount(42);
  await page.evaluate(async () => {
    const { board } = await import("/src/toolbox/board/boardStore.js");
    board.set({ ...board.get(), reportId: "replacement-board", at: board.get().at + 1 });
  });
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await expect(links).toHaveCount(2);
  expect(await page.evaluate(() => window.__boardTest.messages.length)).toBe(1);
});

test("live board batch lists collapse and a new batch starts with the compact preview", async ({ page }) => {
  await prepareBoard(page, { count: 12 });
  await expect.poll(() => page.evaluate(async () => Number.isFinite((await import("/src/toolbox/board/boardStore.js")).board.get().expiresAt))).toBe(true);
  await page.evaluate(async () => {
    const { board, boardStream } = await import("/src/toolbox/board/boardStore.js");
    board.set({ ...board.get(), updating: true });
    boardStream.set({ stage: "articles", batchIndex: 1, batchCount: 2, processed: 0, total: 40,
      sent: Array.from({ length: 20 }, (_, n) => ({ title: `本批文章 ${n + 1}`, feedTitle: "测试订阅" })),
      thinking: "", text: "", skipped: 0 });
  });
  const progress = page.locator(".nf-board-progress-toggle");
  await expect(progress).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".nf-board-live")).toHaveCount(0);
  await progress.click();
  const sent = page.locator(".nf-board-live-card").first();
  const rows = sent.locator(".nf-board-live-sent li");
  const more = sent.getByRole("button", { name: "展开本批 20 篇", exact: true });
  const collapse = sent.getByRole("button", { name: "收起", exact: true });
  await expect(rows).toHaveCount(3);
  await more.click();
  await expect(collapse).toHaveAttribute("aria-expanded", "true");
  await expect(rows).toHaveCount(20);
  await expect(rows.last()).toContainText("[20]");
  await page.evaluate(async () => {
    const { boardStream } = await import("/src/toolbox/board/boardStore.js");
    boardStream.set({ ...boardStream.get(), thinking: "同一批继续输出" });
  });
  await expect(rows).toHaveCount(20);
  await collapse.click();
  await expect(rows).toHaveCount(3);
  await more.click();
  await page.evaluate(async () => {
    const { boardStream } = await import("/src/toolbox/board/boardStore.js");
    boardStream.set({ ...boardStream.get(), batchIndex: 2, processed: 20 });
  });
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await expect(rows).toHaveCount(3);
  await more.click();
  await expect(rows).toHaveCount(20);
  await sent.getByRole("button", { name: "收起列表", exact: true }).click();
  await expect(more).toBeFocused();
  await expect(rows).toHaveCount(3);
  await progress.click();
  await expect(page.locator(".nf-board-live")).toHaveCount(0);
});

test("context capacity uses the settings menu, saves its draft, and does not regenerate a finished overview", async ({ page }, testInfo) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await prepareBoard(page, { contextWindow: "auto" });
  const before = await page.evaluate(() => window.__boardTest.messages.length);
  await page.evaluate(async () => (await import("/src/stores/modalStore.js")).settingsModalOpen.set(true));
  const dialog = page.locator(".nf-settings-sheet");
  await dialog.getByRole("button", { name: /AI/ }).first().click();
  const context = dialog.getByRole("button").filter({ hasText: "模型上下文" });
  await expect(context).toContainText("未识别模型");
  await context.click();
  await expect(page.getByRole("menu", { name: /模型上下文/ })).toBeVisible();
  await expect(page.getByRole("menuitemradio", { name: "4M", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitemradio", { name: "自定义", exact: true })).toBeVisible();
  await page.getByRole("menuitemradio", { name: "1M", exact: true }).click();
  await expect(context).toContainText("按 1M tokens");
  expect(await page.evaluate(async () => (await import("/src/stores/settingsStore.js")).settingsState.get().aiContextWindow)).toBe("auto");
  await dialog.getByRole("button", { name: /^(保存|Save)$/ }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(window.__startupNative.persistedPreferences().settings).aiContextWindow)).toBe("1000000");
  await context.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("ai-context-settings-phone.png") });
  await dialog.getByRole("button", { name: /关闭|Close/ }).first().click();
  await expect(page.locator(".nf-board-summary")).toContainText("分析 181 篇");
  expect(await page.evaluate(() => window.__boardTest.messages.length)).toBe(before);
  expect(errors).toEqual([]);
});

test("today restores its saved report after reload and does not regenerate while switching history", async ({ page }) => {
  await prepareBoard(page, { count: 12, persistStorage: true });
  const heading = await page.locator(".nf-board-card h3").textContent();
  await expect.poll(() => page.evaluate(async () => (await import("/src/toolbox/board/historyStore.js")).reportHistory.get().reports.length)).toBe(1);
  await page.reload();
  expect(await page.evaluate(() => typeof window.__boardTest)).toBe("undefined");
  await expect(page.locator(".nf-board-card h3")).toHaveText(heading);
  const today = page.getByRole("tab", { name: "今日报告", exact: true });
  const history = page.getByRole("tab", { name: /历史报告/ });
  await expect(today).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".nf-board-history,.nf-board-auto")).toHaveCount(0);
  await page.evaluate(() => {
    window.__reloadedAiCalls = [];
    window.ToolBox.network.openStream = async (payload) => {
      window.__reloadedAiCalls.push(payload.url);
      throw new Error("Opening a saved daily report must not request AI");
    };
  });
  for (let visit = 0; visit < 2; visit += 1) {
    await today.click();
    await expect(today).toHaveAttribute("aria-selected", "true");
    await expect(page.locator(".nf-board-card h3")).toHaveText(heading);
    await expect(page.locator(".nf-board-summary")).toContainText("分析 12 篇");
    await expect(page.locator(".nf-board-inline-error")).toHaveCount(0);
    expect(await page.evaluate(() => window.__reloadedAiCalls)).toEqual([]);
    if (visit === 0) {
      await history.click();
      await expect(history).toHaveAttribute("aria-selected", "true");
    }
  }
});

test("a failed read update remains retryable without marking omitted articles", async ({ page }) => {
  await prepareBoard(page, { count: 12, failRead: true });
  const mark = page.getByRole("button", { name: "看板文章一键已读", exact: true });
  await mark.click();
  await expect(page.locator(".nf-board-read-action [role=alert]")).toBeVisible();
  await expect(mark).toBeEnabled();
  expect(await page.evaluate(async () => (await (await import("/src/db/storage.js")).getCachedArticleMetadata({ filter: "unread" })).length)).toBe(12);
  await page.evaluate(() => { window.__boardTest.failRead = false; });
  await mark.click();
  await expect(page.locator(".nf-board-read-result")).toHaveText("已将 1 篇看板文章标为已读。");
  expect(await page.evaluate(async () => (await (await import("/src/db/storage.js")).getCachedArticleMetadata({ filter: "unread" })).length)).toBe(11);
});

test("board controls fit a narrow phone with enlarged text and show batch progress", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await prepareBoard(page, { count: 12 });
  // The summary is shown before its snapshot has finished saving. Wait for
  // that final publication before simulating the next run in the same store.
  await expect.poll(() => page.evaluate(async () => {
    const { board } = await import("/src/toolbox/board/boardStore.js");
    return Number.isFinite(board.get().expiresAt);
  })).toBe(true);
  await page.evaluate(() => { document.documentElement.style.fontSize = "24px"; });
  const mark = page.getByRole("button", { name: "看板文章一键已读", exact: true });
  await expect(mark).toBeVisible();
  const layout = await page.evaluate(() => {
    const button = document.querySelector(".nf-board-read-action button").getBoundingClientRect();
    const summary = document.querySelector(".nf-board-summary").getBoundingClientRect();
    return { width: innerWidth, button: { left: button.left, right: button.right, bottom: button.bottom }, summaryBottom: summary.bottom, buttonTop: button.top, summaryRight: summary.right, overflow: document.documentElement.scrollWidth > innerWidth + 1 };
  });
  expect(layout.overflow).toBe(false);
  expect(layout.button.left).toBeGreaterThanOrEqual(0);
  expect(layout.button.right).toBeLessThanOrEqual(layout.width);
  expect(layout.summaryBottom <= layout.buttonTop || layout.summaryRight <= layout.button.left).toBe(true);
  await expect(mark).toHaveAccessibleDescription("仅处理看板收录的 1 篇，其余未读保留。");
  await page.evaluate(async () => {
    const { board, boardStream } = await import("/src/toolbox/board/boardStore.js");
    const { reportHistory } = await import("/src/toolbox/board/historyStore.js");
    reportHistory.set({ ...reportHistory.get(), pendingCount: 614, job: { status: "paused" } });
    board.set({ ...board.get(), updating: true, newAvailableCount: 24 });
    boardStream.set({ stage: "articles", batchIndex: 2, batchCount: 3, processed: 150, total: 400,
      sent: [{ title: "下一批文章", feedTitle: "测试订阅" }], thinking: "", text: "", skipped: 0 });
  });
  await expect(mark).toBeDisabled();
  await expect(page.locator(".nf-board-progress-toggle")).toContainText("分析 2/3 批");
  await expect(page.locator(".nf-board-auto,.nf-board-update,.nf-board-live")).toHaveCount(0);
  await expect(page.locator(".nf-board-cards")).toHaveCSS("opacity", "1");
  await page.locator(".nf-board-progress-toggle").click();
  await expect(page.locator(".nf-board-live-head h3").first()).toHaveText("第 2 / 3 批 · 1 篇未读");
  await expect(page.locator(".nf-board-live-progress")).toHaveText("今日共 400 篇未读，已分析 150 篇。");
  await page.evaluate(async () => {
    const { boardStream } = await import("/src/toolbox/board/boardStore.js");
    boardStream.set({ ...boardStream.get(), stage: "merge", batchIndex: 1, batchCount: 1, processed: 400, round: 2,
      sent: [{ title: "待归并的主题", feedTitle: "" }] });
  });
  await expect(page.locator(".nf-board-live-head h3").first()).toHaveText("第 1 / 1 批 · 1 个候选主题");
  await expect(page.locator(".nf-board-live-progress")).toHaveText("今日 400 篇未读已分析，正在合并主题（第 2 轮）。");
});

async function expectFirstLineIcon(result) {
  const offset = await result.evaluate(row => {
    const icon = row.querySelector("svg").getBoundingClientRect();
    const text = row.querySelector("span");
    const firstCenter = text.getBoundingClientRect().top + parseFloat(getComputedStyle(text).lineHeight) / 2;
    return Math.abs(icon.top + icon.height / 2 - firstCenter);
  });
  expect(offset).toBeLessThanOrEqual(0.5);
}

test("AI profiles save encrypted parameters, refresh and choose a model, test drafts, switch and restore", async ({ page }) => {
  await prepareBoard(page, { count: 12, persistStorage: true });
  await page.evaluate(() => {
    const state = window.__aiProfileTest = { requests: [], status: 200, streams: new Map() };
    window.ToolBox.network.openStream = async payload => {
      const id = `profile-request-${state.requests.length}`;
      state.requests.push({ url: payload.url, method: payload.method, body: payload.body, key: payload.headers.Authorization });
      const body = payload.method === "GET" ? JSON.stringify({ data: [{ id: "model-one" }, { id: "model-two" }] })
        : state.status === 429 ? JSON.stringify({ error: { code: "insufficient_quota", message: "private-provider-key" } })
        : 'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
      state.streams.set(id, body);
      return { status: payload.method === "GET" ? 200 : state.status, streamId: id };
    };
    window.ToolBox.network.readStream = async id => ({ done: true, data: new TextEncoder().encode(state.streams.get(id)) });
    window.ToolBox.network.cancelStream = async id => { state.streams.delete(id); };
  });

  const openAI = async () => {
    await page.evaluate(async () => (await import("/src/stores/modalStore.js")).settingsModalOpen.set(true));
    // Scope to the settings sheet: a closing dropdown still has role="dialog"
    // for a frame and must not turn an assertion into a strict-mode failure.
    const dialog = page.locator(".nf-settings-sheet");
    await dialog.getByRole("button", { name: /AI/ }).first().click();
    return dialog;
  };
  let dialog = await openAI();
  await dialog.getByRole("button", { name: "新增配置" }).click();
  await dialog.getByRole("textbox", { name: "配置名称" }).fill("备用模型");
  await dialog.locator('input[type="password"]').fill("synthetic-new-profile-key");
  await dialog.getByRole("textbox", { name: "Base URL" }).fill("https://backup.example.test/v1");
  await dialog.getByRole("button", { name: "刷新模型列表" }).click();
  await expect(dialog).toContainText("已拉取 2 个模型");
  await expectFirstLineIcon(dialog.locator(".nf-ai-result").filter({ hasText: "已拉取 2 个模型" }));
  await dialog.getByRole("button", { name: /选择模型/ }).click();
  await page.getByRole("menuitemradio", { name: "model-two" }).click();
  await expect(dialog.getByRole("textbox", { name: "模型", exact: true })).toHaveValue("model-two");

  await page.evaluate(() => { window.__aiProfileTest.status = 429; });
  await dialog.getByRole("button", { name: "测试连接" }).click();
  await expect(dialog).toContainText("INSUFFICIENT_QUOTA");
  await expectFirstLineIcon(dialog.locator(".nf-ai-result").filter({ hasText: "INSUFFICIENT_QUOTA" }));
  await expect(dialog).not.toContainText("private-provider-key");
  await page.evaluate(() => { window.__aiProfileTest.status = 200; });
  await dialog.getByRole("button", { name: "测试连接" }).click();
  await expect(dialog).toContainText("测试成功");
  await expectFirstLineIcon(dialog.locator(".nf-ai-result").filter({ hasText: "测试成功" }));
  const before = await page.evaluate(async () => ({
    model: (await import("/src/stores/settingsStore.js")).settingsState.get().aiModel,
    requests: window.__aiProfileTest.requests,
  }));
  expect(before.model).toBe(STORED_SETTINGS.aiModel);
  expect(before.requests[0]).toMatchObject({ url: "https://backup.example.test/v1/models", method: "GET", key: "Bearer synthetic-new-profile-key" });
  expect(JSON.parse(before.requests[2].body).model).toBe("model-two");
  // A delayed secure save still locks a remounted AI page and synchronizes
  // its clean draft when the newly persisted selection finally becomes active.
  await page.evaluate(() => {
    const original = window.ToolBox.storage.secure.set;
    window.ToolBox.storage.secure.set = async (key, value) => {
      if (key === "nextflux.ai-profiles.v1") {
        window.ToolBox.storage.secure.set = original;
        await new Promise(resolve => { window.__aiProfileTest.releaseProfileSave = resolve; });
      }
      return original(key, value);
    };
  });
  await dialog.getByRole("button", { name: /^(保存|Save)$/ }).click();
  await expect.poll(() => page.evaluate(() => typeof window.__aiProfileTest.releaseProfileSave)).toBe("function");
  await dialog.getByRole("button", { name: "返回", exact: true }).click();
  await dialog.getByRole("button", { name: "常规", exact: true }).click();
  await dialog.getByRole("button", { name: "返回", exact: true }).click();
  await dialog.getByRole("button", { name: "AI", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "新增配置" })).toBeDisabled();
  await page.evaluate(() => window.__aiProfileTest.releaseProfileSave());
  await expect.poll(() => page.evaluate(async () => (await import("/src/stores/settingsStore.js")).settingsState.get().aiModel)).toBe("model-two");
  await expect(dialog.getByRole("textbox", { name: "模型", exact: true })).toHaveValue("model-two");
  await expect(dialog.getByRole("button", { name: /当前启用/ })).toContainText("备用模型");
  await dialog.getByRole("button", { name: /当前启用/ }).click();
  await page.getByRole("menuitemradio", { name: new RegExp(STORED_SETTINGS.aiModel) }).click();
  await expect.poll(() => page.evaluate(async () => (await import("/src/stores/settingsStore.js")).settingsState.get().aiModel)).toBe(STORED_SETTINGS.aiModel);
  await expect.poll(() => page.evaluate(async () => (await import("/src/stores/settingsStore.js")).aiProfilesSaving.get())).toBe(false);
  await page.evaluate(() => window.__startupNative.flush());
  await page.reload();
  // The board intentionally restores the latest saved report to History on
  // startup. The AI configuration test must not depend on catching the
  // transient Today heading before that asynchronous restore completes.
  await expect(page).toHaveURL(/#\/board$/);
  await expect(page.locator(".nf-board-page")).toBeVisible();
  await expect(page.getByRole("heading", { name: /^(今日看板|历史报告)$/ })).toBeVisible();
  await expect(page.locator(".toolbox-start-error")).toHaveCount(0);
  dialog = await openAI();
  await dialog.getByRole("button", { name: /当前启用/ }).click();
  await page.getByRole("menuitemradio", { name: /备用模型/ }).click();
  await expect(dialog.getByRole("textbox", { name: "模型", exact: true })).toHaveValue("model-two");
  await expect(dialog.locator('input[type="password"]')).toHaveValue("synthetic-new-profile-key");
  const persisted = await page.evaluate(() => window.__startupNative.persistedPreferences());
  expect(JSON.stringify(persisted)).not.toContain("synthetic-new-profile-key");
  expect(JSON.stringify(persisted)).not.toContain("aiProfileRecord");
});

test("settings pickers open at stable bounds, keep long details readable and respect reduced motion", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await prepareBoard(page, { count: 12 });
  await page.evaluate(async () => {
    const data = JSON.stringify({ data: [{ id: "long-model-".repeat(7), recommended_api: "responses" }] });
    window.ToolBox.network.openStream = async () => ({ status: 200, streamId: "catalog" });
    window.ToolBox.network.readStream = async () => ({ done: true, data: new TextEncoder().encode(data) });
    window.ToolBox.network.cancelStream = async () => {};
    (await import("/src/stores/modalStore.js")).settingsModalOpen.set(true);
  });
  const dialog = page.locator(".nf-settings-sheet");
  await dialog.getByRole("button", { name: "AI", exact: true }).click();
  await dialog.getByRole("button", { name: "刷新模型列表" }).click();
  await expect(dialog.getByRole("button", { name: /选择模型/ })).toBeVisible();
  for (const [label, reduced] of [["API 协议", false], ["选择模型", false], ["模型上下文", true]]) {
    await page.emulateMedia({ reducedMotion: reduced ? "reduce" : "no-preference" });
    const trigger = dialog.getByRole("button", { name: new RegExp(label) }).first();
    await trigger.tap();
    const menu = page.locator(".dropdown__popover");
    await expect(menu).toHaveCount(1);
    const result = await menu.evaluate(async el => {
      const geometry = () => [el.offsetLeft, el.offsetTop, el.offsetWidth, el.offsetHeight];
      const initial = geometry();
      const style = getComputedStyle(el);
      const transition = style.transitionProperty;
      const animations = el.getAnimations();
      const animated = animations.some(a => a.effect.getTiming().duration > 1);
      await Promise.allSettled(animations.map(a => a.finished));
      const overflow = [...el.querySelectorAll(".menu-item, .label, .description"), el]
        .some(node => node.scrollWidth > node.clientWidth + 1);
      const box = el.getBoundingClientRect();
      return { initial, final: geometry(), overflow, animated, transition,
        fits: box.x >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight,
        rows: [...el.querySelectorAll(".menu-item")].map(item => item.offsetHeight) };
    });
    expect(result.final).toEqual(result.initial);
    expect(result.transition).toBe("none");
    expect(result.overflow).toBe(false);
    expect(result.fits).toBe(true);
    expect(Math.min(...result.rows)).toBeGreaterThanOrEqual(44);
    if (reduced) expect(result.animated).toBe(false);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(dialog).toBeVisible();
  }
});

test("AI settings keep aligned compact actions, use a recommended Responses protocol and preserve it", async ({ page }) => {
  await prepareBoard(page, { count: 12, persistStorage: true });
  await page.evaluate(() => {
    const state = window.__responsesTest = { requests: [], streams: new Map(), hold: false };
    window.ToolBox.network.openStream = async payload => {
      const id = "responses-test-" + state.requests.length;
      state.requests.push({ method: payload.method, url: payload.url, body: payload.body });
      const body = payload.method === "GET"
        ? JSON.stringify({ data: [
          { id: "subq-savant-1.4-free", type: "chat", recommended_api: "responses", context_length: 4194304, max_output_tokens: 393216 },
          { id: "embedding-test", type: "embedding" },
          { id: "classic-model", type: "chat", recommended_api: "chat-completions" },
        ] })
        : 'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"OK"}\n\nevent: response.completed\ndata: {"type":"response.completed","response":{"status":"completed"}}\n\n';
      state.streams.set(id, body);
      return { status: 200, streamId: id };
    };
    window.ToolBox.network.readStream = async id => {
      if (state.hold) await new Promise(resolve => { state.release = resolve; });
      return { done: true, data: new TextEncoder().encode(state.streams.get(id)) };
    };
    window.ToolBox.network.cancelStream = async id => { state.streams.delete(id); state.release?.(); };
  });
  await page.evaluate(async () => (await import("/src/stores/modalStore.js")).settingsModalOpen.set(true));
  const dialog = page.locator(".nf-settings-sheet");
  await dialog.getByRole("button", { name: /AI/ }).first().click();
  const actions = dialog.locator(".nf-ai-actions .nf-ai-action-row");
  const assertLayout = async () => {
    await expect(actions).toBeVisible();
    // Folding/unfolding changes React's pane layout after the viewport resize.
    await expect.poll(() => actions.evaluate(row => row.clientWidth)).toBeGreaterThanOrEqual(200);
    // Use layout sizes rather than compositor transforms during sheet transitions.
    const geometry = await actions.evaluate(row => {
      const [a, b] = row.children;
      return { row: row.clientWidth, a: a.offsetWidth, b: b.offsetWidth,
        h1: a.offsetHeight, h2: b.offsetHeight, top1: a.offsetTop, top2: b.offsetTop,
        gap: b.offsetLeft - a.offsetLeft - a.offsetWidth,
        radius: parseFloat(getComputedStyle(a).borderTopLeftRadius),
        scrollWidth: row.scrollWidth, clientWidth: row.clientWidth };
    });
    expect(Math.abs(geometry.a - geometry.b)).toBeLessThanOrEqual(1);
    expect(geometry.h1).toBeGreaterThanOrEqual(44);
    expect(geometry.h1).toBe(geometry.h2);
    expect(geometry.top1).toBe(geometry.top2);
    expect(geometry.gap).toBeGreaterThanOrEqual(4);
    expect(geometry.gap).toBeLessThanOrEqual(16);
    expect(geometry.radius).toBeGreaterThanOrEqual(geometry.h1 / 2 - 1);
    expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth + 1);
    expect(geometry.a + geometry.b + geometry.gap).toBeGreaterThanOrEqual(geometry.row - 1);
    return geometry;
  };
  for (const width of [400, 320, 720, 1024, 400]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(dialog.locator(width >= 600 ? ".nf-set-pane" : ".t-page[data-page-id=content]")).toBeVisible();
    await assertLayout();
  }
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await assertLayout();

  await dialog.getByRole("textbox", { name: "Base URL" }).fill("https://opencode.ai/inference/go/openai/v1");
  await dialog.getByRole("button", { name: "刷新模型列表" }).click();
  await expect(dialog).toContainText("已拉取 2 个模型");
  await dialog.getByRole("button", { name: /选择模型/ }).click();
  await expect(page.getByRole("menuitemradio", { name: /embedding-test/ })).toHaveCount(0);
  await page.getByRole("menuitemradio", { name: /subq-savant-1.4-free/ }).click();
  await expect(dialog.getByRole("button", { name: /API 协议/ })).toContainText("Responses");
  const context = dialog.getByRole("button").filter({ hasText: "模型上下文" });
  const output = dialog.getByRole("button").filter({ hasText: "输出上限" });
  await expect(context).toContainText("4194304");
  await expect(output).toContainText("服务端默认");
  await context.click();
  await expect(page.getByRole("menuitemradio", { name: /接口.*4194304/ })).toBeVisible();
  await page.getByRole("menuitemradio", { name: "自定义", exact: true }).click();
  await dialog.getByRole("textbox", { name: "自定义上下文" }).fill("5100011");
  await expect(context).toContainText("服务可能拒绝请求");
  await context.click();
  await page.getByRole("menuitemradio", { name: "自动", exact: true }).click();
  await output.click();
  await page.getByRole("menuitemradio", { name: "最大值", exact: true }).click();

  // Model metadata is applied only on selection, not forced over a manual choice.
  await dialog.getByRole("button", { name: /API 协议/ }).click();
  await page.getByRole("menu", { name: "API 协议" }).getByRole("menuitemradio", { name: /Chat Completions/ }).click();
  await expect(dialog.getByRole("button", { name: /API 协议/ })).toContainText("Chat Completions");
  await dialog.getByRole("button", { name: /API 协议/ }).click();
  await page.getByRole("menu", { name: "API 协议" }).getByRole("menuitemradio", { name: /Responses/ }).click();

  const idle = await assertLayout();
  await page.evaluate(() => { window.__responsesTest.hold = true; });
  await dialog.getByRole("button", { name: "测试连接" }).click();
  await expect(dialog.getByRole("button", { name: "停止测试" })).toBeEnabled();
  await expect(dialog.getByRole("button", { name: /^(保存|Save)$/ })).toBeDisabled();
  await expect.poll(() => page.evaluate(() => typeof window.__responsesTest.release)).toBe("function");
  const busy = await assertLayout();
  expect([busy.a, busy.b, busy.h1, busy.h2]).toEqual([idle.a, idle.b, idle.h1, idle.h2]);
  await page.evaluate(() => { window.__responsesTest.hold = false; window.__responsesTest.release(); });
  await expect(dialog).toContainText("测试成功");
  const requests = await page.evaluate(() => window.__responsesTest.requests);
  expect(requests[0]).toMatchObject({ url: "https://opencode.ai/inference/go/v1/models", method: "GET" });
  expect(requests[1]).toMatchObject({ url: "https://opencode.ai/inference/go/openai/v1/responses", method: "POST" });
  expect(JSON.parse(requests[1].body)).toMatchObject({ model: "subq-savant-1.4-free", stream: true, max_output_tokens: 393216 });
  expect(JSON.parse(requests[1].body)).toHaveProperty("input");
  expect(JSON.parse(requests[1].body)).not.toHaveProperty("messages");
  await dialog.getByRole("button", { name: /^(保存|Save)$/ }).click();
  await expect.poll(() => page.evaluate(async () => (await import("/src/stores/settingsStore.js")).settingsState.get().aiApiProtocol)).toBe("responses");
  await page.reload();
  await expect(page.locator(".toolbox-start-error")).toHaveCount(0);
  await expect(page.locator(".nf-board-page")).toBeVisible();
  await expect.poll(() => page.evaluate(async () => (await import("/src/stores/settingsStore.js")).settingsState.get().aiApiProtocol)).toBe("responses");
  expect(await page.evaluate(async () => {
    const { aiModelContext, aiOutputLimit, aiModelOutput, aiContextWindow } = (await import("/src/stores/settingsStore.js")).settingsState.get();
    return [aiModelContext, aiOutputLimit, aiModelOutput, aiContextWindow];
  })).toEqual([4194304, "max", 393216, "auto"]);
});

test("AI editor keeps prompt drafts and search selection across disclosure and narrow layouts", async ({ page }) => {
  await prepareBoard(page, { count: 12 });
  await page.evaluate(async () => {
    const data = JSON.stringify({ data: Array.from({ length: 1000 }, (_, i) => ({ id: "catalog-" + i })) });
    window.ToolBox.network.openStream = async () => ({ status: 200, streamId: "catalog" });
    window.ToolBox.network.readStream = async () => ({ done: true, data: new TextEncoder().encode(data) });
    window.ToolBox.network.cancelStream = async () => {};
    (await import("/src/stores/modalStore.js")).settingsModalOpen.set(true);
  });
  const dialog = page.locator(".nf-settings-sheet");
  await dialog.getByRole("button", { name: "AI", exact: true }).click();
  const prompt = dialog.locator(".nf-ai-prompt textarea");
  const toggle = dialog.locator(".nf-ai-prompt summary");
  await expect(prompt).toBeHidden();
  await toggle.click();
  const initial = await prompt.inputValue();
  await prompt.fill("自定义摘要 {{title}} {{content}}");
  await toggle.click();
  await dialog.getByRole("button", { name: "刷新模型列表" }).click();
  const search = dialog.getByRole("textbox", { name: "搜索模型" });
  await search.fill("catalog-999");
  await dialog.getByRole("button", { name: /选择模型/ }).click();
  await page.getByRole("menuitemradio", { name: "catalog-999" }).click();
  await expect(dialog.getByPlaceholder("gpt-4o-mini")).toHaveValue("catalog-999");
  await page.setViewportSize({ width: 320, height: 740 });
  await toggle.click();
  await expect(prompt).toHaveValue("自定义摘要 {{title}} {{content}}");
  await expect(search).toHaveValue("catalog-999");
  const pane = dialog.locator(".settings-content");
  expect(await pane.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  const discard = dialog.getByRole("button", { name: "放弃修改", exact: true });
  await expectAction(discard);
  await discard.click();
  await expect(prompt).toHaveValue(initial);
  await expect(search).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "新增配置" })).toBeEnabled();
});

test("AI shortcuts align and retain the catalog only for the same connection", async ({ page }) => {
  await page.setViewportSize({ width: 540, height: 1000 });
  await prepareBoard(page, { count: 12, aiModel: "deepseek-v4.1-flash" });
  await page.evaluate(async () => {
    const replies = [[{ id: "example-model" }], []];
    window.ToolBox.network.openStream = async () => ({ status: 200, streamId: "catalog" });
    window.ToolBox.network.readStream = async () => ({
      done: true, data: new TextEncoder().encode(JSON.stringify({ data: replies.shift() })),
    });
    window.ToolBox.network.cancelStream = async () => {};
    (await import("/src/stores/modalStore.js")).settingsModalOpen.set(true);
  });
  const dialog = page.locator(".nf-settings-sheet");
  await dialog.getByRole("button", { name: "AI", exact: true }).click();
  const refresh = dialog.getByRole("button", { name: "刷新模型列表" });
  const picker = dialog.getByRole("button", { name: "选择模型" });
  const model = dialog.getByRole("textbox", { name: "模型", exact: true });
  await refresh.click();
  await expect(picker).toBeVisible();
  await expect(dialog.locator(".nf-ai-result")).toHaveText("已拉取 1 个模型。");
  for (const width of [540, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    const [add, fetch] = await dialog.locator(".nf-ai-shortcut").evaluateAll(nodes => nodes.map(node => {
      const { right, width, height } = node.getBoundingClientRect();
      return { right, width, height, shadow: getComputedStyle(node).boxShadow };
    }));
    expect(add).toEqual(fetch);
    expect(add.height).toBeGreaterThanOrEqual(48);
    expect(add.shadow).toBe("none");
    expect(add.width).toBeGreaterThanOrEqual(48);
    // Read both rectangles in the same frame while the sheet is moving.
    const [input, arrow] = await dialog.locator(".nf-ai-model-field").evaluate(field =>
      [field.querySelector("input"), field.querySelector(".nf-ai-picker")]
        .map(node => node.getBoundingClientRect().toJSON())
    );
    expect(Math.abs(arrow.x + arrow.width - (input.x + input.width))).toBeLessThanOrEqual(2);
    expect(Math.abs(arrow.y + arrow.height / 2 - (input.y + input.height / 2))).toBeLessThanOrEqual(2);
  }
  await refresh.click();
  await expect(dialog).toContainText("仍可选择上次拉取的模型");
  const error = dialog.locator('.nf-ai-result[data-ok="false"]');
  await error.evaluate(el => { el.style.fontSize = "20px"; });
  await expectFirstLineIcon(error);
  await expect(model).toHaveValue("deepseek-v4.1-flash");
  await picker.click();
  await page.getByRole("menuitemradio", { name: "example-model" }).click();
  await expect(model).toHaveValue("example-model");
  await dialog.getByRole("textbox", { name: "Base URL" }).fill("https://example.test/v1");
  await expect(picker).toHaveCount(0);
});

test("summary font slider persists separately from the model and article size", async ({ page }) => {
  await prepareBoard(page, { persistStorage: true });
  const size = () => page.evaluate(async () => {
    const { summaryFontSize, fontSize } = (await import("/src/stores/settingsStore.js")).settingsState.get();
    return [summaryFontSize, fontSize];
  });
  const [initial, articleSize] = await size();
  expect(initial).toBe(15);
  await page.evaluate(async () => (await import("/src/stores/modalStore.js")).settingsModalOpen.set(true));
  const dialog = page.locator(".nf-settings-sheet");
  await dialog.getByRole("button", { name: /AI/ }).first().click();
  const slider = dialog.getByRole("slider", { name: /摘要字号/ });
  await slider.press("End");
  await expect.poll(size).toEqual([24, articleSize]);
  await expect.poll(() => page.evaluate(() => JSON.parse(window.__startupNative.persistedPreferences().settings).summaryFontSize)).toBe(24);
  await page.reload();
  await expect(page.locator(".nf-board-card h3")).toBeVisible();
  expect(await size()).toEqual([24, articleSize]);
});

test("refactored board ranks by importance, switches editorial/brief/timeline views, filters categories, and auto-fetches full text for digest", async ({ page }) => {
  // All five entries, including the oldest at -5h, must fall on the same local day.
  await page.clock.setFixedTime(await page.evaluate(() => new Date().setHours(12, 0, 0, 0)));
  await page.setViewportSize({ width: 320, height: 640 });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await installNativeBoundary(page, {
    auth: {
      serverUrl: "https://miniflux.xiaochen.win", username: "board-test-user", password: "", userId: 7,
      token: "fixed-synthetic-test-token", authType: "token",
    },
    settings: { ...STORED_SETTINGS, syncInterval: "0", hideDuplicateArticles: false, markAsReadOnScroll: false, aiContextWindow: "1000000" },
    cacheRoot: {
      version: 3, revision: 1, account: { serverUrl: "https://miniflux.xiaochen.win", userId: "7" },
      transaction: null, lastSyncTime: null,
      tables: { articles: null, feeds: null, categories: null, feedIcons: null },
    },
  });
  await page.goto(`${PRODUCTION_URL}#/`);
  await expect(page.locator(".article-list-inline-tabs .tabs__list")).toBeVisible();
  await expect.poll(() => page.evaluate(async () => (await import("/src/stores/syncStore.js")).isSyncing.get())).toBe(false);
  await page.evaluate(async () => {
    const db = await import("/src/db/storage.js");
    const now = Date.now();
    await db.addFeeds([{ id: 1, title: "深度科技", categoryId: 1, hide_globally: false }]);
    await db.addArticles([
      {
        id: 101, feedId: 1, title: "重大安全漏洞独家披露",
        content: "<p>简短摘要，点击阅读全文...</p>",
        url: "https://example.test/scoop-101", status: "unread", starred: false,
        published_at: new Date(now - 60_000).toISOString(), created_at: new Date(now - 60_000).toISOString(),
      },
      ...Array.from({ length: 4 }, (_, i) => ({
        id: 102 + i, feedId: 1, title: `例行促销快讯 ${i + 1}`,
        content: `<p>日常促销信息 ${i + 1}</p>`,
        url: `https://example.test/promo-${i + 1}`, status: "unread", starred: false,
        published_at: new Date(now - (i + 2) * 3_600_000).toISOString(), created_at: new Date(now - (i + 2) * 3_600_000).toISOString(),
      })),
    ]);
    const state = window.__refactorTest = { fullTextFetches: 0, digestMessages: null, streams: new Map() };
    const network = window.ToolBox.network;
    const origReq = network.request;
    network.request = async (payload) => {
      const url = new URL(payload.url);
      if (url.pathname === "/v1/entries/101/fetch-content") {
        state.fullTextFetches += 1;
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ content: `<article><p>自动抓取的完整漏洞分析正文：影响全球数百万服务端节点，官方已发布紧急补丁 CVE-2026-4242。${"详细修复步骤与影响评估。".repeat(25)}</p></article>` }),
        };
      }
      return origReq(payload);
    };
    network.openStream = async (payload) => {
      const body = JSON.parse(payload.body);
      const writing = body.messages[1].content.startsWith("主题");
      const id = `refactor-${Date.now()}-${Math.random()}`;
      if (writing) {
        state.digestMessages = body.messages;
        const reply = [
          "## 重大安全漏洞独家披露",
          "根据全文核实，CVE-2026-4242 影响数百万服务端节点 [1]。",
          "- 官方已发布紧急补丁 [1]",
          "> 建议运维团队今日内完成升级 [1]",
        ].join("\n");
        state.streams.set(id, `data: ${JSON.stringify({ choices: [{ delta: { content: reply }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
      } else {
        // Deliberately return the 4-article low-importance topic FIRST to verify
        // importance-based re-ranking promotes the 1-article critical scoop to #1.
        const reply = JSON.stringify({
          topics: [
            {
              title: "日常促销汇总", gist: "多条常规促销", summary: "四篇例行商品打折资讯。",
              importance: 2, importanceReason: "常规促销，影响有限", category: "商业", signal: "watch",
              articles: [2, 3, 4, 5],
            },
            {
              title: "重大安全漏洞独家披露", gist: "零日漏洞需紧急修复", summary: "一手信源披露高危漏洞。",
              importance: 5, importanceReason: "影响面广且需立即行动", category: "安全", signal: "breaking",
              keyPoints: ["影响服务端核心组件", "需今日内升级补丁"],
              articles: [1],
            },
          ],
        });
        state.streams.set(id, `data: ${JSON.stringify({ choices: [{ delta: { content: reply }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
      }
      return { status: 200, streamId: id };
    };
    network.readStream = async (id) => {
      const data = state.streams.get(id) || "";
      state.streams.delete(id);
      return { data: new TextEncoder().encode(data), done: true };
    };
    network.cancelStream = async (id) => { state.streams.delete(id); };
    location.hash = "#/board";
  });

  // 1. Verify importance-first ranking: 1-article critical scoop is rank #1.
  await expect(page.locator(".nf-board-card h3").first()).toHaveText("重大安全漏洞独家披露");
  await expect(page.locator(".nf-board-card").first()).toHaveClass(/is-lead/);
  const mustRead = page.locator('.nf-board-card[data-importance="5"]').first();
  await expect(mustRead.locator(".nf-board-card-head .nf-board-must-read")).toHaveText("必读");
  await expect(mustRead.getByText("必读", { exact: true })).toHaveCount(1);
  await expect(mustRead.locator(".nf-board-gist")).toHaveCSS("border-inline-start-width", "0px");
  await expect(page.locator('.nf-board-card:not([data-importance="5"]) .nf-board-must-read')).toHaveCount(0);
  expect(await mustRead.evaluate(card => {
    const style = getComputedStyle(card);
    return [style.borderInlineStartWidth, style.boxShadow.includes("inset"), style.backgroundImage];
  })).toEqual(["0px", false, "none"]);
  await expect(page.locator(".nf-board-card").first()).toContainText("精选信号");
  await expect(page.locator(".nf-board-card").first()).toContainText("入选理由：影响面广且需立即行动");

  // 2. Verify category filtering & view mode switching (画报 -> 简报 -> 脉络).
  await page.getByRole("button", { name: "安全 1" }).click();
  await expect(page.locator(".nf-board-card")).toHaveCount(1);
  await page.getByRole("button", { name: "全部 2" }).click();
  await expect(page.locator(".nf-board-card")).toHaveCount(2);

  await page.getByRole("button", { name: "简报" }).click();
  await expect(page.locator(".nf-board-brief-item")).toHaveCount(2);
  await page.locator(".nf-board-brief-trigger").first().click();
  await expect(page.locator(".nf-board-brief-detail")).toContainText("影响服务端核心组件");
  await expect(page.locator(".nf-board-brief-item").first().getByText("必读", { exact: true })).toHaveCount(1);

  await page.getByRole("button", { name: "脉络" }).click();
  await expect(page.locator(".nf-board-timeline-item")).toHaveCount(2);
  await expect(page.locator(".nf-board-timeline-item .nf-board-must-read")).toHaveText("必读");
  await expect(page.locator(".nf-board-timeline-item").first()).toContainText("入选理由：影响面广且需立即行动");

  // Verify viewMode persists via host-backed preferences across leaving and returning to #/board.
  await expect.poll(() => page.evaluate(() => window.__startupNative.persistedPreferences()?.boardViewMode)).toBe("timeline");
  await page.evaluate(() => { location.hash = "#/"; });
  await expect(page.locator(".article-list-inline-tabs .tabs__list")).toBeVisible();
  await page.evaluate(() => { location.hash = "#/board"; });
  await expect(page.locator(".nf-board-timeline-item")).toHaveCount(2);
  await page.getByRole("button", { name: "画报" }).click();
  await expect(page.locator(".nf-board-card").first()).toHaveClass(/is-lead/);
  await expect.poll(() => page.evaluate(() => window.__startupNative.persistedPreferences()?.boardViewMode)).toBe("editorial");

  // Verify no horizontal overflow at 320px width.
  const overflow = await page.locator(".nf-board-scroll").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);

  // 3. Verify automatic full-text fetching + structured digest blocks (list & quote).
  await page.getByRole("button", { name: "完整报告", exact: true }).click();
  await page.getByRole("button", { name: "生成完整报告", exact: true }).click();
  await expect(page.locator(".nf-board-digest")).toBeVisible();
  await expect(page.locator(".nf-board-digest-list li")).toHaveCount(1);
  await expect(page.locator(".nf-board-digest-quote")).toContainText("建议运维团队今日内完成升级");
  await expect(page.locator(".nf-board-digest-meta")).toContainText("自动抓取 1 篇");
  const testData = await page.evaluate(() => ({
    fetches: window.__refactorTest.fullTextFetches,
    digestPrompt: window.__refactorTest.digestMessages?.[1]?.content || "",
  }));
  expect(testData.fetches).toBeGreaterThanOrEqual(1);
  expect(testData.digestPrompt).toContain("CVE-2026-4242");
  expect(errors).toEqual([]);
});

test("board viewMode survives full page reload via host preferences when localStorage is blocked", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() { throw new DOMException("localStorage is disabled in stateless isolation mode", "SecurityError"); },
    });
  });
  await installNativeBoundary(page, {
    persistStorage: true,
    auth: {
      serverUrl: "https://miniflux.xiaochen.win", username: "board-reload-user", password: "", userId: 7,
      token: "fixed-synthetic-test-token", authType: "token",
    },
    settings: { ...STORED_SETTINGS, syncInterval: "0", hideDuplicateArticles: false, markAsReadOnScroll: false, aiContextWindow: "1000000" },
    cacheRoot: {
      version: 3, revision: 1, account: { serverUrl: "https://miniflux.xiaochen.win", userId: "7" },
      transaction: null, lastSyncTime: null,
      tables: { articles: null, feeds: null, categories: null, feedIcons: null },
    },
  });
  await page.goto(`${PRODUCTION_URL}#/`);
  await expect(page.locator(".article-list-inline-tabs .tabs__list")).toBeVisible();
  await expect.poll(() => page.evaluate(async () => (await import("/src/stores/syncStore.js")).isSyncing.get())).toBe(false);
  await page.evaluate(async () => {
    const { saveBoardSnapshot } = await import("/src/toolbox/board/historyStore.js");
    const now = Date.now();
    await saveBoardSnapshot({
      status: "done",
      reportId: "reload-viewmode-test",
      kind: "today",
      at: now,
      day: now - 3_600_000,
      periodStart: now - 3_600_000,
      periodEnd: now,
      total: 1,
      articles: [{ id: 501, title: "持久化测试来源", feedTitle: "测试订阅", url: "https://example.test/501", text: "正文摘要" }],
      topics: [{ title: "持久化测试主题", gist: "测试", summary: "验证重载后保留视图模式。", importance: 5, signal: "breaking", articles: [1] }],
    }, "");
    location.hash = "#/board";
  });

  // Switch to 历史报告 so the saved report renders without requiring a live AI stream,
  // then switch viewMode to 脉络 and verify it persists across a full browser reload.
  await page.getByRole("tab", { name: /历史报告/ }).click();
  await expect(page.locator(".nf-board-card h3")).toHaveText("持久化测试主题");
  await page.getByRole("button", { name: "脉络" }).click();
  await expect(page.locator(".nf-board-timeline-item")).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => window.__startupNative.persistedPreferences()?.boardViewMode)).toBe("timeline");
  await page.evaluate(() => window.__startupNative.flush());

  // Full page reload: host-backed preferences must restore "timeline" even with localStorage blocked.
  await page.reload();
  await expect(page.getByRole("tab", { name: /历史报告/ })).toBeVisible();
  await page.getByRole("tab", { name: /历史报告/ }).click();
  await expect(page.getByRole("button", { name: "脉络" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".nf-board-timeline-item")).toHaveCount(1);
  expect(errors).toEqual([]);
});
