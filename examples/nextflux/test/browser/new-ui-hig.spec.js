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

test.beforeEach(async ({ page }) => {
  await fixTodayTestClock(page);
});

async function seed(page) {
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
    const portraitCanvas = document.createElement("canvas");
    portraitCanvas.width = 600;
    portraitCanvas.height = 1400;
    const portraitCtx = portraitCanvas.getContext("2d");
    const grad = portraitCtx.createLinearGradient(0, 0, 0, 1400);
    grad.addColorStop(0, "#0f2a4a"); grad.addColorStop(0.5, "#2a6f97"); grad.addColorStop(1, "#f4a261");
    portraitCtx.fillStyle = grad; portraitCtx.fillRect(0, 0, 600, 1400);
    portraitCtx.fillStyle = "rgba(255,255,255,0.75)"; portraitCtx.fillRect(60, 1000, 480, 12);
    const portrait = portraitCanvas.toDataURL("image/png");
    await db.addArticles(sample.map((title, i) => ({
      id: 9101 + i, title, feedId: i + 1, author: "编辑部", reading_time: 3,
      content: i === 0
        ? content + `<p><img src="${portrait}" width="600" height="1400" alt="灯箱测试竖图：海岸线城际夜班列车从南站缓缓驶出"></p>` + "<p>具体车次以站内公告为准。</p>" + "<p>延伸阅读：夜班列车与城市夜间经济。</p>".repeat(12)
        : `<p>${title}。</p>`,
      url: `https://example.test/reader/${i}`, status: "unread", starred: i < 2 ? 1 : 0,
      published_at: time(i + 1), created_at: time(i + 1),
    })));
    await loadFeeds();
  }, { sample });
}

async function prepare(page, options = {}) {
  await fixTodayTestClock(page);
  await page.setViewportSize(options.viewport || { width: 393, height: 852 });
  await page.emulateMedia({ colorScheme: options.scheme || "light", reducedMotion: options.reducedMotion || "no-preference" });
  await installNativeBoundary(page, { auth, settings, persistStorage: true, enableRecords: true, cacheRoot });
  await page.goto(`${PRODUCTION_URL}#/today`);
  await expect(page.getByRole("button", { name: "订阅侧栏" })).toBeVisible({ timeout: 20000 });
  await seed(page);
  await expect(page.locator(".articleRow")).toHaveCount(6, { timeout: 15000 });
  await page.evaluate(() => { window.ToolBox.network.request = async ({ url }) => ({ status: String(url).includes("icon") ? 404 : 200, body: "{}" }); });
  await page.waitForTimeout(650);
}

async function expectTouchTargets(page, selector) {
  const sizes = await page.locator(selector).evaluateAll((nodes) => nodes
    .filter((node) => node.clientHeight > 0 && !node.disabled)
    .map((node) => { const rect = node.getBoundingClientRect(); return { label: node.getAttribute("aria-label") || node.textContent.trim().slice(0, 16), w: rect.width, h: rect.height }; }));
  for (const { label, w, h } of sizes) {
    expect(w, `width of ${label}`).toBeGreaterThanOrEqual(44);
    expect(h, `height of ${label}`).toBeGreaterThanOrEqual(44);
  }
}

test("HIG: common controls meet the 44px touch target across screens", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await prepare(page);
  await expectTouchTargets(page, ".glassOrb,.scopeTitle,.pillBtn,.listFootBtn");
  await page.locator(".articleRow").first().click();
  await expect(page.locator("h1.articleTitle")).toBeVisible();
  await expectTouchTargets(page, ".authorPill,.dockItem");
  await page.getByRole("button", { name: "阅读外观" }).click();
  await expect(page.locator(".sheetBox")).toBeVisible();
  await page.waitForTimeout(350);
  await expectTouchTargets(page, ".sheetClose,.v2Seg button,.v2Chip,.v2Slider input");
  await page.getByRole("button", { name: "关闭" }).click();
  await page.getByRole("button", { name: "返回" }).click();
  await expect(page).toHaveURL(/#\/today$/);
  await page.getByRole("button", { name: "订阅侧栏" }).click();
  await expect(page.locator(".sidebar")).toBeVisible();
  await page.waitForTimeout(350);
  await expectTouchTargets(page, ".sbIconBtn,.navline,.accountBtn");
  await page.getByRole("button", { name: "设置" }).click();
  await expect(page.locator(".sheetBox")).toBeVisible();
  await page.waitForTimeout(350);
  await expectTouchTargets(page, ".sheetBody .v2Row");
  const settingsTop = (await page.locator(".sheetBox").boundingBox()).y;
  await page.locator(".v2Row").filter({ hasText: "外观" }).first().click();
  await page.waitForTimeout(350);
  expect((await page.locator(".sheetBox").boundingBox()).y).toBeCloseTo(settingsTop, 0);
  await expectTouchTargets(page, ".sheetClose,.v2Seg button");
  await page.getByRole("button", { name: "关闭" }).click();
  await page.getByRole("button", { name: "订阅侧栏" }).click();
  await page.getByRole("button", { name: "收起订阅栏" }).click();
  await page.evaluate(() => { location.hash = "#/search"; });
  await expect(page.locator('input[aria-label="搜索"]')).toBeVisible();
  await page.locator('input[aria-label="搜索"]').fill("港");
  await expect(page.locator('button[aria-label="清空搜索"]')).toBeVisible();
  await expectTouchTargets(page, '.searchInputWrap input,.searchInputWrap button,button[aria-label="清空搜索"]');
  expect(errors).toEqual([]);
});

test("HIG: resume dismiss and merge action meet the touch target", async ({ page }) => {
  await prepare(page);
  await page.evaluate(async () => {
    const { mergeState, mergeProgress } = await import("/src/stores/todayMerge.js");
    mergeProgress.set({ request: 1, phase: "titles", size: 6, retry: null });
    mergeState.set({ busy: true });
  });
  const mergeAction = page.locator(".pillBtn.mergeAction");
  await expect(mergeAction).toBeVisible();
  await expect(mergeAction).toContainText(/比对\s*6\s*篇|合并中/);
  await expect(page.locator(".mergeStrip")).toHaveCount(0);
  await expectTouchTargets(page, ".pillBtn.mergeAction");
  await page.evaluate(async () => {
    const { mergeState, mergeProgress } = await import("/src/stores/todayMerge.js");
    mergeProgress.set(null);
    mergeState.set({});
  });

  await page.locator(".articleRow").first().click();
  await expect(page.locator("h1.articleTitle")).toBeVisible();
  await expect(page.locator(".articleScroll")).toBeVisible();
  await page.waitForTimeout(500);
  await page.locator(".articleScroll").evaluate((el) => {
    el.scrollTop = Math.min(400, el.scrollHeight - el.clientHeight);
    el.dispatchEvent(new Event("scroll"));
  });
  await page.waitForTimeout(800);
  await page.locator(".articleScroll").evaluate((el) => {
    el.scrollTop = Math.max(0, el.scrollTop - 40);
    el.dispatchEvent(new Event("scroll"));
  });
  await page.waitForTimeout(260);
  const backButton = page.getByRole("button", { name: "返回" });
  await expect(backButton).toBeVisible();
  await backButton.click();
  await expect(page).toHaveURL(/#\/today$/);
  await page.reload();
  await expect(page.locator(".articleRow").first()).toBeVisible({ timeout: 15000 });
  await expect(page.locator(".resumeCard")).toBeVisible({ timeout: 10000 });
  await expectTouchTargets(page, '.resumeCard button[aria-label="忽略继续阅读"]');
});

test("HIG: login visibility controls meet the touch target", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  await installNativeBoundary(page, { auth: null, settings, persistStorage: false, enableRecords: true, cacheRoot });
  await page.goto(`${PRODUCTION_URL}#/login`);
  await expect(page.getByRole("heading", { name: "NextFlux" })).toBeVisible();
  await expectTouchTargets(page, ".v2Seg button,.v2Field button[type=button],button[type=submit]");
});

function parseColor(value) {
  const text = String(value).trim();
  if (text.startsWith("#")) {
    const hex = text.length === 4 ? "#" + [...text.slice(1)].map((c) => c + c).join("") : text;
    return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  }
  const match = text.match(/rgba?\(([^)]+)\)/);
  return match ? match[1].split(/[,\s/]+/).filter(Boolean).slice(0, 3).map(Number) : null;
}
function luminance([r, g, b]) {
  const f = (c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function contrast(a, b) {
  const x = luminance(parseColor(a)); const y = luminance(parseColor(b));
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

test("HIG: text tokens meet WCAG AA across all five themes", async ({ page }) => {
  await prepare(page);
  const themes = await page.evaluate(() => {
    const rows = [["light", "light", "light"], ["dark", "dark", "dark"], ["stone", "light", "stone"], ["leaf", "light", "leaf"], ["nord-dark", "dark", "nord-dark"]];
    const keys = ["--paper", "--canvas", "--card-bg", "--sheet-bg", "--ink", "--second", "--muted", "--accent", "--gold", "--danger", "--on-accent"];
    const root = document.documentElement; const result = {};
    for (const [name, cls, data] of rows) {
      root.className = cls; root.setAttribute("data-theme", data);
      const style = getComputedStyle(root);
      result[name] = Object.fromEntries(keys.map((key) => [key, style.getPropertyValue(key).trim()]));
    }
    root.className = "light"; root.removeAttribute("data-theme");
    return result;
  });
  const surfaces = ["--paper", "--canvas", "--card-bg", "--sheet-bg"];
  for (const [name, tokens] of Object.entries(themes)) {
    for (const fg of ["--ink", "--second", "--muted", "--accent", "--danger"]) {
      for (const bg of surfaces) {
        expect(contrast(tokens[fg], tokens[bg]), `${name} ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(contrast(tokens["--on-accent"], tokens["--accent"]), `${name} on-accent on accent`).toBeGreaterThanOrEqual(4.5);
    expect(contrast(tokens["--on-accent"], tokens["--danger"]), `${name} on-accent on danger`).toBeGreaterThanOrEqual(4.5);
    expect(contrast(tokens["--gold"], tokens["--paper"]), `${name} gold on paper`).toBeGreaterThanOrEqual(3);
  }
});

test("HIG: material tiers have fallbacks and reduced motion removes entrance animation", async ({ page }) => {
  await page.addInitScript(() => {
    window.__higAnimations = [];
    const original = Element.prototype.animate;
    Element.prototype.animate = function (keyframes, options) {
      try { window.__higAnimations.push({ cls: String(this.className || ""), duration: options?.duration }); } catch { /* noop */ }
      return original.apply(this, arguments);
    };
  });
  await prepare(page);
  const material = await page.evaluate(async () => {
    const root = document.documentElement; const el = document.querySelector(".glassOrb");
    const read = () => { const style = getComputedStyle(el, "::before"); return { backdrop: style.backdropFilter || style.webkitBackdropFilter, background: style.backgroundColor }; };
    const full = read();
    root.dataset.nfPerfTier = "frosted"; await new Promise((r) => setTimeout(r, 80));
    const frosted = read();
    root.dataset.nfPerfTier = "light"; root.dataset.nfPerf = "true"; await new Promise((r) => setTimeout(r, 80));
    const light = read();
    delete root.dataset.nfPerfTier; delete root.dataset.nfPerf;
    return { full, frosted, light, animations: window.__higAnimations.length };
  });
  expect(material.full.backdrop).toContain("url(");
  expect(material.frosted.backdrop).toContain("blur(12px)");
  expect(material.light.backdrop).toBe("none");
  expect(material.light.background).toBe("rgb(255, 255, 255)");
  expect(material.animations).toBe(0);
});

test("HIG: prefers-reduced-motion disables list and reader WAAPI animations and CSS motion", async ({ page }) => {
  await page.addInitScript(() => {
    window.__higAnimations = [];
    const original = Element.prototype.animate;
    Element.prototype.animate = function (keyframes, options) {
      try { window.__higAnimations.push({ cls: String(this.className || ""), duration: options?.duration }); } catch { /* noop */ }
      return original.apply(this, arguments);
    };
  });
  await prepare(page, { reducedMotion: "reduce" });
  const result = await page.evaluate(() => ({
    animations: window.__higAnimations.length,
    duration: getComputedStyle(document.querySelector(".glassOrb")).transitionDuration,
  }));
  expect(result.animations).toBe(0);
  expect(parseFloat(result.duration)).toBeLessThan(0.001);
});

async function installPendingAi(page) {
  await page.evaluate(async () => {
    const { settingsState } = await import("/src/stores/settingsStore.js");
    if (!settingsState.get().aiApiKey) {
      settingsState.set({ ...settingsState.get(), aiApiKey: "sk-merge-test" });
    }
    window.__pendingAiStreams = [];
    const net = window.ToolBox.network;
    net.openStream = (request, options = {}) => new Promise((resolve, reject) => {
      const entry = { request, resolve, reject };
      window.__pendingAiStreams.push(entry);
      options.signal?.addEventListener("abort", () => {
        reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
      }, { once: true });
    });
    net.readStream = async () => ({ data: new Uint8Array(), done: false });
    net.cancelStream = async () => {};
  });
}

async function seedMergedGroups(page) {
  await page.evaluate(async () => {
    const { todayAccount, localDay, loadTodayRows } = await import("/src/stores/todayStore.js");
    const { mergeResult } = await import("/src/stores/todayMerge.js");
    const { fingerprint } = await import("/src/toolbox/today/projection.mjs");
    const account = todayAccount();
    const day = localDay();
    const rows = await loadTodayRows(day, false, () => true);
    mergeResult.set({
      account,
      day,
      value: {
        groups: [{ title: "城际夜车与展览", members: [9101, 9102] }],
        detached: [],
        fingerprints: Object.fromEntries(rows.map((row) => [row.id, fingerprint(row)])),
      },
      manual: true,
    });
  });
}

test("2.1.6 merge pill starts merging instead of toggling original and merged lists", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await prepare(page);
  const action = page.locator(".pillBtn.mergeAction");
  await expect(action).toContainText("整理今日");
  await expect(page.locator(".mergeStrip")).toHaveCount(0);

  await seedMergedGroups(page);
  await expect(page.locator(".joinedCard")).toHaveCount(1);
  await expect(action).toContainText("整理今日");
  await expect(action).not.toContainText("原列表");

  // Low-frequency view switching lives in the ··· sheet.
  await page.locator('button[aria-label="列表更多"]').click();
  const sheet = page.locator(".sheetBox");
  await expect(sheet.locator(".v2Row", { hasText: "查看原列表" })).toBeVisible();
  await sheet.locator(".v2Row", { hasText: "查看原列表" }).click();
  await expect(page.locator(".joinedCard")).toHaveCount(0);
  await expect(action).toContainText("整理今日");
  await page.locator('button[aria-label="列表更多"]').click();
  await expect(sheet.locator(".v2Row", { hasText: "查看合并视图" })).toBeVisible();
  await sheet.locator(".v2Row", { hasText: "查看合并视图" }).click();
  await expect(page.locator(".joinedCard")).toHaveCount(1);

  // With merged groups cached, the top pill still starts a merge (never switches
  // to the original list) and shows compact progress while busy.
  await installPendingAi(page);
  await action.click();
  await expect(action).toContainText(/比对\s*\d+\s*篇|合并中/, { timeout: 10000 });
  await expect(page.locator(".mergeStrip")).toHaveCount(0);
  await expect(page.locator(".joinedCard")).toHaveCount(1);
  await expect(action).not.toContainText("原列表");
  await expect.poll(() => page.evaluate(() => window.__pendingAiStreams.length)).toBeGreaterThan(0);

  // Clicking the busy pill stops the merge and restores the idle label.
  await action.click();
  await expect(action).toContainText("整理今日", { timeout: 10000 });
  await expect(page.locator(".mergeStrip")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("2.1.6 merge failure dedupes its toast, retry restarts, and 320px has no topbar overflow", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await prepare(page);
  await installPendingAi(page);
  const action = page.locator(".pillBtn.mergeAction");
  const reason = "AI 服务请求失败，请稍后重试。";

  await page.evaluate(async (message) => {
    const { mergeState } = await import("/src/stores/todayMerge.js");
    mergeState.set({ reason: message, batch: 1 });
  }, reason);
  await expect(action).toContainText("重试整理");
  await expect(action).not.toContainText("原列表");
  await expect(page.locator(".mergeStrip")).toHaveCount(0);
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "AI 服务请求失败" });
  await expect(toast).toHaveCount(1);

  // Re-emitting the same failure must not stack a second toast.
  await page.evaluate(async () => {
    const { mergeState } = await import("/src/stores/todayMerge.js");
    mergeState.set({ ...mergeState.get() });
  });
  await page.waitForTimeout(250);
  await expect(toast).toHaveCount(1);

  // Retry clears the failure and actually enters the busy merge state.
  await action.click();
  await expect(action).toContainText(/比对\s*\d+\s*篇|合并中/, { timeout: 10000 });
  await expect(page.locator(".mergeStrip")).toHaveCount(0);
  await action.click();
  await expect(action).toContainText("整理今日", { timeout: 10000 });

  // The most constrained layout keeps the busy indicator inside the top bar.
  await page.setViewportSize({ width: 320, height: 680 });
  await page.waitForTimeout(250);
  await action.click();
  await expect(page.locator(".pillBtn.mergeAction .ai-orb")).toBeVisible({ timeout: 10000 });
  await expect(page.locator(".mergeStrip")).toHaveCount(0);
  const metrics = await page.evaluate(() => {
    const bar = document.querySelector(".v2Bar");
    const button = document.querySelector(".pillBtn.mergeAction");
    const rect = button?.getBoundingClientRect();
    return {
      barOverflow: bar ? Math.max(0, bar.scrollWidth - bar.clientWidth) : 999,
      docOverflow: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
      buttonVisible: Boolean(rect && rect.width > 0 && rect.height >= 44),
    };
  });
  expect(metrics.barOverflow).toBeLessThanOrEqual(1);
  expect(metrics.docOverflow).toBeLessThanOrEqual(1);
  expect(metrics.buttonVisible).toBe(true);
  await action.click();
  await expect(page.locator(".pillBtn.mergeAction")).toContainText("整理今日", { timeout: 10000 });
  await expect(page.locator(".pillBtn.mergeAction .ai-orb")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("2.1.7 top spacing and floating island geometry align with DSH-Go", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await prepare(page);

  const measureTopbar = () => page.evaluate(() => {
    const bar = document.querySelector(".v2Bar");
    const title = document.querySelector(".scopeTitle");
    const titleText = title?.querySelector("span");
    const pill = document.querySelector(".glassPill");
    const pad = document.querySelector(".v2ListTopPad");
    const style = (el) => getComputedStyle(el);
    const before = getComputedStyle(title, "::before");
    const after = getComputedStyle(title, "::after");
    const probe = document.createElement("div");
    probe.style.background = "var(--lg-surface)";
    document.body.append(probe);
    const surface = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return {
      barPaddingTop: style(bar).paddingTop,
      barPaddingLeft: style(bar).paddingLeft,
      barGap: style(bar).gap,
      barOverflow: Math.max(0, bar.scrollWidth - bar.clientWidth),
      titleHeight: style(title).height,
      titlePadding: style(title).padding,
      titlePosition: style(title).position,
      titleIsolation: style(title).isolation,
      titleRadius: style(title).borderRadius,
      beforeInset: [before.top, before.right, before.bottom, before.left],
      beforeBg: before.backgroundColor,
      beforeShadow: before.boxShadow,
      beforeBackdrop: before.backdropFilter || before.webkitBackdropFilter,
      afterShadow: after.boxShadow,
      surface,
      titleTextClip: titleText ? titleText.scrollWidth - titleText.clientWidth : 99,
      titleClip: title.scrollWidth - title.clientWidth,
      titleRight: title.getBoundingClientRect().right,
      pillLeft: pill.getBoundingClientRect().left,
      padHeight: pad ? style(pad).height : null,
      titleText: titleText?.textContent || "",
    };
  });

  let m = await measureTopbar();
  expect(m.barPaddingTop).toBe("0px");
  expect(m.barPaddingLeft).toBe("12px");
  expect(m.barGap).toBe("4px");
  expect(m.titleHeight).toBe("48px");
  expect(m.titlePadding).toBe("0px 12px 0px 14px");
  expect(m.titlePosition).toBe("relative");
  expect(m.titleIsolation).toBe("isolate");
  expect(m.titleRadius).toBe("999px");
  expect(m.beforeInset).toEqual(["3px", "0px", "3px", "0px"]);
  expect(m.beforeBg).toBe(m.surface);
  expect(m.beforeBackdrop).not.toBe("none");
  expect(m.beforeShadow).not.toBe("none");
  expect(m.afterShadow).not.toBe("none");
  expect(m.titleText).toContain("今日未读");
  expect(m.titleTextClip).toBeLessThanOrEqual(1);
  expect(m.titleClip).toBeLessThanOrEqual(1);
  expect(m.titleRight).toBeLessThanOrEqual(m.pillLeft - 1);
  expect(m.barOverflow).toBeLessThanOrEqual(1);
  expect(m.padHeight).toBe("52px");
  const penetration = await page.evaluate(() => {
    const root = document.documentElement;
    const bar = document.querySelector(".v2Bar");
    const list = document.querySelector(".nf-pane-list");
    const body = document.querySelector(".v2ListBody");
    const prev = root.style.getPropertyValue("--toolbox-safe-area-top");
    root.style.setProperty("--toolbox-safe-area-top", "32px");
    const offset = {
      barPadding: getComputedStyle(bar).paddingTop,
      padHeight: getComputedStyle(document.querySelector(".v2ListTopPad")).height,
    };
    if (prev) root.style.setProperty("--toolbox-safe-area-top", prev);
    else root.style.removeProperty("--toolbox-safe-area-top");
    return {
      ...offset,
      barTop: getComputedStyle(bar).top,
      listPadding: getComputedStyle(list).paddingTop,
      bodyPadding: getComputedStyle(body).paddingTop,
    };
  });
  expect(penetration.barPadding).toBe("32px");
  expect(penetration.padHeight).toBe("84px");
  expect(penetration.barTop).toBe("0px");
  expect(penetration.listPadding).toBe("0px");
  expect(penetration.bodyPadding).toBe("0px");

  // 393px with a long busy merge label must not truncate “今日未读” or collide.
  await page.evaluate(async () => {
    const { mergeState, mergeProgress } = await import("/src/stores/todayMerge.js");
    mergeProgress.set({ request: 1, phase: "titles", size: 13, retry: null });
    mergeState.set({ busy: true });
  });
  await expect(page.locator(".pillBtn.mergeAction")).toContainText("比对 13 篇");
  m = await measureTopbar();
  expect(m.titleText).toContain("今日未读");
  expect(m.titleTextClip).toBeLessThanOrEqual(1);
  expect(m.titleClip).toBeLessThanOrEqual(1);
  expect(m.titleRight).toBeLessThanOrEqual(m.pillLeft - 1);
  expect(m.barOverflow).toBeLessThanOrEqual(1);

  await page.setViewportSize({ width: 320, height: 680 });
  await page.waitForTimeout(250);
  m = await measureTopbar();
  expect(m.titleText).toBe("今日");
  expect(m.titleTextClip).toBeLessThanOrEqual(1);
  expect(m.titleClip).toBeLessThanOrEqual(1);
  expect(m.titleRight).toBeLessThanOrEqual(m.pillLeft - 1);
  expect(m.barOverflow).toBeLessThanOrEqual(1);
  const narrow = await page.evaluate(() => {
    const title = document.querySelector(".scopeTitle");
    const count = title.querySelector(".scopeCount");
    const svg = title.querySelector("svg");
    const countStyle = getComputedStyle(count);
    const countRect = count.getBoundingClientRect();
    const svgRect = svg.getBoundingClientRect();
    return {
      text: title.innerText,
      countVisible: countStyle.display !== "none" && countStyle.visibility !== "hidden" && countRect.width > 0 && countRect.height > 0,
      countText: count.innerText.trim(),
      countClip: count.scrollWidth - count.clientWidth,
      svgVisible: getComputedStyle(svg).display !== "none" && svgRect.width > 0 && svgRect.height > 0,
    };
  });
  expect(narrow.text).toContain("今日");
  expect(narrow.text).not.toContain("今日未读");
  expect(narrow.countVisible).toBe(true);
  expect(narrow.countText.length).toBeGreaterThan(0);
  expect(narrow.countClip).toBeLessThanOrEqual(1);
  expect(narrow.svgVisible).toBe(true);

  await page.evaluate(async () => {
    const { mergeState, mergeProgress } = await import("/src/stores/todayMerge.js");
    mergeProgress.set(null);
    mergeState.set({});
    location.hash = "#/board";
  });
  await expect(page.locator(".boardScroll")).toBeVisible();
  await page.waitForTimeout(300);
  const board = await page.evaluate(() => {
    const title = document.querySelector(".scopeTitle");
    const before = getComputedStyle(title, "::before");
    const style = getComputedStyle(title);
    return {
      tag: title.tagName,
      pointerEvents: style.pointerEvents,
      transition: style.transitionDuration,
      height: style.height,
      beforeInset: [before.top, before.right, before.bottom, before.left],
      beforeBackdrop: before.backdropFilter || before.webkitBackdropFilter,
      beforeShadow: before.boxShadow,
      scrollPad: getComputedStyle(document.querySelector(".boardScroll")).paddingTop,
    };
  });
  expect(board.tag).toBe("DIV");
  expect(board.pointerEvents).toBe("none");
  expect(board.transition).toBe("0s");
  expect(board.height).toBe("48px");
  expect(board.beforeInset).toEqual(["3px", "0px", "3px", "0px"]);
  expect(board.beforeBackdrop).not.toBe("none");
  expect(board.beforeShadow).not.toBe("none");
  expect(board.scrollPad).toBe("54px");

  await page.evaluate(() => { location.hash = "#/search"; });
  await expect(page.locator('input[aria-label="搜索"]')).toBeVisible();
  await page.waitForTimeout(250);
  const search = await page.evaluate(() => {
    const wrap = document.querySelector(".searchInputWrap");
    const before = getComputedStyle(wrap, "::before");
    const style = getComputedStyle(wrap);
    const probe = document.createElement("div");
    probe.style.background = "var(--lg-surface)";
    document.body.append(probe);
    const surface = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return {
      height: style.height,
      radius: style.borderRadius,
      beforeInset: [before.top, before.right, before.bottom, before.left],
      beforeBg: before.backgroundColor,
      beforeBackdrop: before.backdropFilter || before.webkitBackdropFilter,
      beforeShadow: before.boxShadow,
      surface,
      outline: style.outlineStyle,
      scrollPad: getComputedStyle(document.querySelector(".searchScroll")).paddingTop,
    };
  });
  expect(search.height).toBe("48px");
  expect(search.radius).toBe("999px");
  expect(search.beforeInset).toEqual(["3px", "0px", "3px", "0px"]);
  expect(search.beforeBg).toBe(search.surface);
  expect(search.beforeBackdrop).not.toBe("none");
  expect(search.beforeShadow).not.toBe("none");
  expect(search.outline).toBe("none");
  expect(search.scrollPad).toBe("54px");
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.waitForTimeout(80);
  const unfocused = await page.evaluate(() => getComputedStyle(document.querySelector(".searchInputWrap"), "::before").boxShadow);
  await page.locator('input[aria-label="搜索"]').focus();
  await page.waitForTimeout(80);
  const focused = await page.evaluate(() => {
    const wrap = document.querySelector(".searchInputWrap");
    const style = getComputedStyle(wrap);
    const before = getComputedStyle(wrap, "::before");
    return { radius: style.borderRadius, outline: style.outlineStyle, shadow: before.boxShadow };
  });
  expect(focused.radius).toBe("999px");
  expect(focused.outline).toBe("none");
  expect(focused.shadow).not.toBe(unfocused);

  await page.evaluate(() => { location.hash = "#/today/article/9101"; });
  await expect(page.locator("h1.articleTitle")).toBeVisible();
  await page.waitForTimeout(350);
  const reader = await page.evaluate(() => {
    const author = document.querySelector(".authorPill");
    const dock = document.querySelector(".dock.glass");
    const article = document.querySelector(".articleScroll");
    const ab = getComputedStyle(author, "::before");
    const db = getComputedStyle(dock, "::before");
    const da = getComputedStyle(dock, "::after");
    const probe = document.createElement("div");
    probe.style.background = "var(--lg-surface)";
    document.body.append(probe);
    const surface = getComputedStyle(probe).backgroundColor;
    const probeCard = document.createElement("div");
    probeCard.style.background = "var(--card-bg)";
    document.body.append(probeCard);
    const card = getComputedStyle(probeCard).backgroundColor;
    probe.remove();
    probeCard.remove();
    const anchor = document.createElement("div");
    anchor.setAttribute("data-article-anchor", "");
    document.querySelector(".copy").append(anchor);
    const anchorMargin = getComputedStyle(anchor).scrollMarginTop;
    anchor.remove();
    return {
      authorHeight: getComputedStyle(author).height,
      authorInset: [ab.top, ab.right, ab.bottom, ab.left],
      authorBg: ab.backgroundColor,
      authorBackdrop: ab.backdropFilter || ab.webkitBackdropFilter,
      authorShadow: ab.boxShadow,
      dockBg: db.backgroundColor,
      dockShadow: db.boxShadow,
      dockAfter: da.boxShadow,
      surface,
      card,
      articlePad: getComputedStyle(article).paddingTop,
      anchorMargin,
    };
  });
  expect(reader.authorHeight).toBe("48px");
  expect(reader.authorInset).toEqual(["3px", "0px", "3px", "0px"]);
  expect(reader.authorBg).toBe(reader.surface);
  expect(reader.dockBg).toBe(reader.surface);
  expect(reader.authorBackdrop).not.toBe("none");
  expect(reader.authorShadow).not.toBe("none");
  expect(reader.dockShadow).not.toBe("none");
  expect(reader.dockAfter).not.toBe("none");
  expect(reader.articlePad).toBe("54px");
  expect(reader.anchorMargin).toBe("56px");

  // The 846px dual-pane list column is ~300px wide; the compact title capsule
  // must still fit without clipping or colliding with the merge pill.
  await page.setViewportSize({ width: 846, height: 680 });
  await page.waitForTimeout(300);
  const dual = await page.evaluate(() => {
    const bar = document.querySelector(".nf-pane-list > .v2Bar");
    const title = bar.querySelector(".scopeTitle");
    const titleText = title.querySelector("span");
    const pill = bar.querySelector(".glassPill");
    return {
      overflow: Math.max(0, bar.scrollWidth - bar.clientWidth),
      titleClip: title.scrollWidth - title.clientWidth,
      titleTextClip: titleText.scrollWidth - titleText.clientWidth,
      titleRight: title.getBoundingClientRect().right,
      pillLeft: pill.getBoundingClientRect().left,
      titleText: titleText.textContent,
    };
  });
  expect(dual.titleText).toBe("今日");
  expect(dual.titleClip).toBeLessThanOrEqual(1);
  expect(dual.titleTextClip).toBeLessThanOrEqual(1);
  expect(dual.titleRight).toBeLessThanOrEqual(dual.pillLeft - 1);
  expect(dual.overflow).toBeLessThanOrEqual(1);
  const dualCount = await page.evaluate(() => {
    const count = document.querySelector(".nf-pane-list .scopeTitle .scopeCount");
    const rect = count.getBoundingClientRect();
    return { visible: getComputedStyle(count).display !== "none" && rect.width > 0, clip: count.scrollWidth - count.clientWidth };
  });
  expect(dualCount.visible).toBe(true);
  expect(dualCount.clip).toBeLessThanOrEqual(1);

  const degraded = await page.evaluate(async () => {
    const root = document.documentElement;
    root.dataset.nfPerf = "true";
    await new Promise((resolve) => setTimeout(resolve, 80));
    const ab = getComputedStyle(document.querySelector(".authorPill"), "::before");
    const out = {
      backdrop: ab.backdropFilter || ab.webkitBackdropFilter,
      background: ab.backgroundColor,
    };
    delete root.dataset.nfPerf;
    return out;
  });
  expect(degraded.backdrop).toBe("none");
  expect(degraded.background).toBe(reader.card);
  expect(errors).toEqual([]);
});

async function readLens(page, selector) {
  return page.evaluate((selector) => {
    const el = document.querySelector(selector);
    if (!el) return { found: false };
    const inline = el.style.getPropertyValue("--lg-lens") || "";
    const computed = getComputedStyle(el).getPropertyValue("--lg-lens") || "";
    const match = inline.match(/^url\(["']?#(lg-lens-\d+)["']?\)$/);
    const filter = match ? document.getElementById(match[1]) : null;
    const image = filter?.querySelector("feImage");
    const before = getComputedStyle(el, "::before");
    const after = getComputedStyle(el, "::after");
    const insets = [before.top, before.right, before.bottom, before.left].map((value) => parseFloat(value) || 0);
    const faceW = Math.round(el.offsetWidth - insets[1] - insets[3]);
    const faceH = Math.round(el.offsetHeight - insets[0] - insets[2]);
    const backdrop = (before.backdropFilter || before.webkitBackdropFilter || "").replace(/url\([^)]*\)/g, "url(LENS)");
    return {
      found: true,
      inline,
      computed,
      id: match?.[1] || null,
      filterExists: Boolean(filter),
      hasDisplacement: Boolean(filter?.querySelector("feDisplacementMap")),
      filterWidth: filter ? Number(filter.getAttribute("width")) : 0,
      filterHeight: filter ? Number(filter.getAttribute("height")) : 0,
      imageWidth: image ? Number(image.getAttribute("width")) : 0,
      imageHeight: image ? Number(image.getAttribute("height")) : 0,
      faceW,
      faceH,
      material: {
        background: before.backgroundColor,
        rim: before.boxShadow,
        backdrop,
        drop: after.boxShadow,
      },
    };
  }, selector);
}

async function waitForLens(page, selector) {
  await expect.poll(async () => {
    const info = await readLens(page, selector);
    return Boolean(
      info.found
      && /^url\(#lg-lens-\d+\)$/.test(info.inline)
      && /url\((.+lg-lens-\d+)\)/.test(info.computed)
      && info.filterExists
      && info.hasDisplacement
      && info.imageWidth === info.faceW
      && info.imageHeight === info.faceH
      && info.filterWidth >= info.faceW
      && info.filterHeight >= info.faceH
      && info.material.backdrop.includes("url(LENS)")
    );
  }, { timeout: 8000 }).toBe(true);
  return readLens(page, selector);
}

test("2.1.8 floating islands receive aligned SVG displacement lenses that follow size changes", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await prepare(page);

  const orb = await waitForLens(page, ".v2Bar .glassOrb");
  const pill = await waitForLens(page, ".v2Bar .glassPill");
  let scope = await waitForLens(page, ".v2Bar .scopeTitle");
  expect(orb.id).toMatch(/^lg-lens-\d+$/);
  expect(pill.id).toMatch(/^lg-lens-\d+$/);
  expect(scope.id).toMatch(/^lg-lens-\d+$/);
  expect(scope.filterExists).toBe(true);
  expect(scope.hasDisplacement).toBe(true);
  expect(scope.imageWidth).toBe(scope.faceW);
  expect(scope.imageHeight).toBe(scope.faceH);
  expect(orb.material).toEqual(scope.material);
  expect(pill.material).toEqual(scope.material);
  const baseline = scope.material;

  // Changing the title text and viewport must regenerate the map at the new
  // size instead of stretching the previous one.
  const firstId = scope.id;
  await page.evaluate(() => { location.hash = "#/feed/1"; });
  await expect(page.locator(".scopeTitle")).toContainText("城市交通报");
  scope = await waitForLens(page, ".v2Bar .scopeTitle");
  expect(scope.id).not.toBe(firstId);
  expect(scope.imageWidth).toBe(scope.faceW);
  expect(scope.imageHeight).toBe(scope.faceH);
  expect(scope.material).toEqual(baseline);

  const wideId = scope.id;
  await page.setViewportSize({ width: 320, height: 680 });
  await page.waitForTimeout(200);
  await expect.poll(async () => {
    const info = await readLens(page, ".v2Bar .scopeTitle");
    return info.id && info.id !== wideId && info.imageWidth === info.faceW && info.imageHeight === info.faceH;
  }, { timeout: 8000 }).toBe(true);
  scope = await readLens(page, ".v2Bar .scopeTitle");
  expect(scope.imageWidth).toBe(scope.faceW);
  expect(scope.imageHeight).toBe(scope.faceH);
  await page.setViewportSize({ width: 393, height: 852 });
  await page.waitForTimeout(200);

  // Board static title is also a lens target.
  await page.evaluate(() => { location.hash = "#/board"; });
  await expect(page.locator(".boardScroll")).toBeVisible();
  const board = await waitForLens(page, ".v2Bar .scopeTitle");
  expect(board.imageWidth).toBe(board.faceW);
  expect(board.imageHeight).toBe(board.faceH);
  expect(board.material).toEqual(baseline);

  // Search field and its back orb share the same material and lens geometry.
  await page.evaluate(() => { location.hash = "#/search"; });
  await expect(page.locator('input[aria-label="搜索"]')).toBeVisible();
  await page.waitForTimeout(150);
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.waitForTimeout(100);
  const search = await waitForLens(page, ".v2Bar .searchInputWrap");
  expect(search.imageWidth).toBe(search.faceW);
  expect(search.imageHeight).toBe(search.faceH);
  expect(search.material).toEqual(baseline);

  // Reader author capsule and bottom dock.
  await page.evaluate(() => { location.hash = "#/today/article/9101"; });
  await expect(page.locator("h1.articleTitle")).toBeVisible();
  await page.waitForTimeout(350);
  const author = await waitForLens(page, ".v2Bar .authorPill");
  expect(author.imageWidth).toBe(author.faceW);
  expect(author.imageHeight).toBe(author.faceH);
  expect(author.material).toEqual(baseline);
  const dock = await waitForLens(page, ".toolWrap .dock.glass");
  expect(dock.imageWidth).toBe(dock.faceW);
  expect(dock.imageHeight).toBe(dock.faceH);
  expect(dock.material).toEqual(baseline);

  // Speech bar uses the same target/material pipeline (mount a lightweight
  // fixture inside the reader's toolWrap so its real CSS and observer apply).
  await page.evaluate(() => {
    const bar = document.createElement("div");
    bar.id = "lens-speech-fixture";
    bar.className = "speechBar glass";
    bar.style.width = "260px";
    bar.style.height = "48px";
    bar.textContent = "朗读控制";
    document.querySelector(".toolWrap").append(bar);
  });
  const speech = await waitForLens(page, "#lens-speech-fixture");
  expect(speech.imageWidth).toBe(speech.faceW);
  expect(speech.imageHeight).toBe(speech.faceH);
  expect(speech.material).toEqual(baseline);
  await page.evaluate(() => document.querySelector("#lens-speech-fixture")?.remove());
  expect(errors).toEqual([]);
});

test("2.1.9 removes top scrim, simplifies cards, and hides/reveals reader chrome", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await prepare(page);

  const top = await page.evaluate(() => {
    const bar = document.querySelector(".v2Bar");
    const before = getComputedStyle(bar, "::before");
    const edition = document.querySelector(".editionLine");
    const editionStyle = getComputedStyle(edition);
    return {
      beforeDisplay: before.display,
      beforeBackground: before.backgroundImage,
      editionPosition: editionStyle.position,
      editionPadding: editionStyle.padding,
    };
  });
  expect(top.beforeDisplay).toBe("none");
  expect(top.beforeBackground).toBe("none");
  expect(top.editionPosition).toBe("static");
  expect(top.editionPadding).toBe("1px 16px 8px");

  // The date line is in the stream (not sticky) and scrolls away on a scrollable list.
  await page.setViewportSize({ width: 393, height: 420 });
  await page.waitForTimeout(250);
  const editionTop = await page.locator(".editionLine").evaluate((el) => el.getBoundingClientRect().top);
  const scrolled = await page.evaluate(() => {
    const root = document.querySelector(".v2ListBody");
    const scroller = root?.querySelector('[data-virtuoso-scroller="true"]')
      || [...(root?.querySelectorAll("div") || [])].find((el) => el.scrollHeight > el.clientHeight + 20);
    if (!scroller) return false;
    scroller.scrollTop = 200;
    scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    return scroller.scrollTop > 40;
  });
  expect(scrolled).toBe(true);
  await page.waitForTimeout(400);
  const editionAfter = await page.evaluate(() => {
    const el = document.querySelector(".editionLine");
    return el ? el.getBoundingClientRect().top : null;
  });
  expect(editionAfter === null || editionAfter < editionTop - 40).toBe(true);
  await page.setViewportSize({ width: 393, height: 852 });
  await page.waitForTimeout(250);
  await page.evaluate(() => {
    const scroller = document.querySelector('.v2ListBody [data-virtuoso-scroller="true"]');
    if (scroller) {
      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    }
  });
  await page.waitForTimeout(250);

  const card = await page.evaluate(() => {
    const row = document.querySelector(".articleRow");
    const title = row.querySelector(".rowTitle");
    const style = getComputedStyle(row);
    const titleStyle = getComputedStyle(title);
    const measureThumb = (cls) => {
      const probe = document.createElement("div");
      probe.className = cls;
      probe.style.position = "fixed";
      probe.style.left = "-200px";
      document.body.append(probe);
      const rect = probe.getBoundingClientRect();
      probe.remove();
      return Math.abs(rect.width / rect.height - 4 / 3);
    };
    const ratios = [measureThumb("rowThumb"), measureThumb("asCard rowThumb"), measureThumb("rowThumb bigger")];
    // Read/selected title colors animate over 200ms; measure the settled states.
    title.style.transition = "none";
    row.classList.add("read");
    const read = { color: getComputedStyle(title).color, weight: getComputedStyle(title).fontWeight };
    row.classList.add("selected");
    const selected = { color: getComputedStyle(title).color, weight: getComputedStyle(title).fontWeight };
    row.classList.remove("read", "selected");
    title.style.transition = "";
    return {
      dots: document.querySelectorAll(".unreadDot").length,
      titleWeight: titleStyle.fontWeight,
      titleColor: titleStyle.color,
      letterSpacing: titleStyle.letterSpacing,
      lineClamp: titleStyle.webkitLineClamp,
      titleDisplay: titleStyle.display,
      cardPadding: style.padding,
      cardRadius: style.borderRadius,
      ratios,
      read,
      selected,
    };
  });
  expect(card.dots).toBe(0);
  expect(card.titleWeight).toBe("600");
  expect(card.titleColor).toBe("rgb(17, 19, 24)");
  expect(parseFloat(card.letterSpacing)).toBeLessThan(0);
  expect(card.lineClamp).toBe("2");
  expect(["flow-root", "-webkit-box"]).toContain(card.titleDisplay);
  expect(card.cardPadding).toBe("14px");
  expect(card.cardRadius).toBe("20px");
  for (const ratio of card.ratios) expect(ratio).toBeLessThan(0.02);
  expect(card.read.color).toBe("rgb(87, 93, 106)");
  expect(Number(card.read.weight)).toBe(450);
  expect(card.selected.color).toBe("rgb(17, 19, 24)");
  expect(Number(card.selected.weight)).toBe(600);

  // Reader chrome auto-hide/show; card-mode switch remains reachable via appearance.
  await page.evaluate(() => { location.hash = "#/today/article/9101"; });
  await expect(page.locator("h1.articleTitle")).toBeVisible();
  await page.waitForTimeout(400);
  const quote = await page.evaluate(() => {
    const copy = document.querySelector(".copy");
    const block = document.createElement("blockquote");
    block.innerHTML = "<p>引用段落</p>";
    copy.append(block);
    const result = { quote: getComputedStyle(block).color, body: getComputedStyle(copy).color };
    block.remove();
    return result;
  });
  expect(quote.quote).toBe(quote.body);
  await page.getByRole("button", { name: "阅读外观" }).click();
  await expect(page.locator(".sheetBox")).toBeVisible();
  await expect(page.getByRole("switch", { name: "列表独立卡片" })).toBeVisible();
  await page.getByRole("button", { name: "关闭" }).click();
  await expect(page.locator(".sheetBox")).toHaveCount(0);

  const scroller = page.locator(".articleScroll");
  const scrollTo = async (top) => {
    await scroller.evaluate((el, value) => {
      el.scrollTop = value;
      el.dispatchEvent(new Event("scroll", { bubbles: true }));
    }, top);
    await page.waitForTimeout(260);
  };
  const chromeState = () => page.evaluate(() => {
    const hidden = Boolean(document.querySelector(".readerChromeHidden"));
    const bar = getComputedStyle(document.querySelector(".nf-pane-reader .v2Bar"));
    const wrap = getComputedStyle(document.querySelector(".nf-pane-reader .toolWrap"));
    return { hidden, barOpacity: bar.opacity, barPointer: bar.pointerEvents, wrapOpacity: wrap.opacity, wrapPointer: wrap.pointerEvents };
  });

  await scrollTo(140);
  let chrome = await chromeState();
  expect(chrome.hidden).toBe(true);
  expect(chrome.barOpacity).toBe("0");
  expect(chrome.barPointer).toBe("none");
  expect(chrome.wrapOpacity).toBe("0");
  expect(chrome.wrapPointer).toBe("none");
  const hiddenHit = await page.evaluate(() => {
    const btn = document.querySelector(".nf-pane-reader .v2Bar .glassOrb");
    const rect = btn.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    const dock = document.querySelector(".nf-pane-reader .dock.glass");
    const dockRect = dock.getBoundingClientRect();
    const dockHit = document.elementFromPoint(dockRect.left + dockRect.width / 2, dockRect.top + dockRect.height / 2);
    return {
      barPointer: getComputedStyle(btn).pointerEvents,
      wrapPointer: getComputedStyle(document.querySelector(".nf-pane-reader .dockItem")).pointerEvents,
      barHitInside: btn.contains(hit),
      dockHitInside: dock.contains(dockHit),
    };
  });
  expect(hiddenHit.barPointer).toBe("none");
  expect(hiddenHit.wrapPointer).toBe("none");
  expect(hiddenHit.barHitInside).toBe(false);
  expect(hiddenHit.dockHitInside).toBe(false);

  // Upward movement > 12px reveals.
  await scrollTo(118);
  chrome = await chromeState();
  expect(chrome.hidden).toBe(false);
  expect(chrome.barOpacity).toBe("1");

  // Top <= 24px reveals even after a downward jump.
  await scrollTo(160);
  expect((await chromeState()).hidden).toBe(true);
  await scrollTo(12);
  chrome = await chromeState();
  expect(chrome.hidden).toBe(false);
  expect(chrome.barOpacity).toBe("1");

  // Tap on blank body text reveals without intercepting links/buttons/images.
  await scrollTo(160);
  expect((await chromeState()).hidden).toBe(true);
  await scroller.locator(".copy p").nth(2).click();
  await page.waitForTimeout(220);
  chrome = await chromeState();
  expect(chrome.hidden).toBe(false);
  expect(chrome.barOpacity).toBe("1");

  // An active speech bar stays interactive while the rest of chrome is hidden.
  await scrollTo(195);
  expect((await chromeState()).hidden).toBe(true);
  await page.evaluate(() => {
    const bar = document.createElement("div");
    bar.id = "chrome-speech-fixture";
    bar.className = "speechBar glass";
    bar.style.width = "260px";
    bar.style.height = "48px";
    bar.textContent = "朗读控制";
    document.querySelector(".nf-pane-reader .toolWrap").append(bar);
  });
  await page.waitForTimeout(300);
  const speech = await page.evaluate(() => {
    const wrap = getComputedStyle(document.querySelector(".nf-pane-reader .toolWrap"));
    const dock = getComputedStyle(document.querySelector(".nf-pane-reader .dock"));
    return { opacity: wrap.opacity, pointer: wrap.pointerEvents, dockOpacity: dock.opacity, dockPointer: dock.pointerEvents };
  });
  expect(speech.opacity).toBe("1");
  expect(speech.pointer).toBe("auto");
  expect(speech.dockOpacity).toBe("0");
  expect(speech.dockPointer).toBe("none");
  await page.evaluate(() => document.querySelector("#chrome-speech-fixture")?.remove());
  expect(errors).toEqual([]);
});

test("2.1.9 preserves narrow unread count, hides idle AI when empty, slims menu and folds AI advanced settings", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await prepare(page);

  // 846px full-width list keeps the full title; 393px also.
  await page.setViewportSize({ width: 846, height: 680 });
  await page.waitForTimeout(250);
  let narrow = await page.evaluate(() => {
    const title = document.querySelector(".scopeTitle");
    const count = title.querySelector(".scopeCount");
    return { text: title.innerText, countVisible: count.getBoundingClientRect().width > 0 };
  });
  expect(narrow.text).toContain("今日未读");
  expect(narrow.countVisible).toBe(true);
  await page.setViewportSize({ width: 393, height: 852 });
  await page.waitForTimeout(250);
  expect(await page.locator(".scopeTitle").innerText()).toContain("今日未读");

  // 320px uses 今日 + visible count + chevron with no clipping/overflow.
  await page.setViewportSize({ width: 320, height: 680 });
  await page.waitForTimeout(300);
  narrow = await page.evaluate(() => {
    const bar = document.querySelector(".v2Bar");
    const title = document.querySelector(".scopeTitle");
    const count = title.querySelector(".scopeCount");
    const svg = title.querySelector("svg");
    const countRect = count.getBoundingClientRect();
    const svgRect = svg.getBoundingClientRect();
    return {
      text: title.innerText,
      titleClip: title.scrollWidth - title.clientWidth,
      barOverflow: Math.max(0, bar.scrollWidth - bar.clientWidth),
      countVisible: getComputedStyle(count).display !== "none" && countRect.width > 0 && countRect.height > 0,
      countClip: count.scrollWidth - count.clientWidth,
      countText: count.innerText.trim(),
      svgVisible: svgRect.width > 0 && svgRect.height > 0,
    };
  });
  expect(narrow.text).toContain("今日");
  expect(narrow.text).not.toContain("今日未读");
  expect(narrow.titleClip).toBeLessThanOrEqual(1);
  expect(narrow.barOverflow).toBeLessThanOrEqual(1);
  expect(narrow.countVisible).toBe(true);
  expect(narrow.countClip).toBeLessThanOrEqual(1);
  expect(narrow.countText.length).toBeGreaterThan(0);
  expect(narrow.svgVisible).toBe(true);
  await page.setViewportSize({ width: 393, height: 852 });
  await page.waitForTimeout(250);

  // ··· menu keeps only high-frequency entries (view switch stays when groups exist).
  await page.locator('button[aria-label="列表更多"]').click();
  const sheet = page.locator(".sheetBox");
  await expect(sheet.locator(".v2Row", { hasText: "搜索" })).toBeVisible();
  await expect(sheet.locator(".v2Row", { hasText: "全部标为已读" })).toBeVisible();
  await expect(sheet.locator(".v2Row", { hasText: "立即同步" })).toBeVisible();
  await expect(sheet.locator(".v2Row", { hasText: "外观与阅读设置" })).toBeVisible();
  await expect(sheet.locator(".v2Row", { hasText: "重新 AI 合并" })).toHaveCount(0);
  await expect(sheet.locator(".v2Row", { hasText: "切换为连续列表" })).toHaveCount(0);
  await expect(sheet.locator(".v2Row", { hasText: "切换为独立卡片" })).toHaveCount(0);
  await sheet.locator('button[aria-label="关闭"]').click();
  await expect(sheet).toHaveCount(0);

  // AI advanced fields are folded by default and retain all controls.
  await page.getByRole("button", { name: "订阅侧栏" }).click();
  await expect(page.locator(".sidebar")).toBeVisible();
  await page.locator('.sbFoot button[aria-label="设置"]').click();
  await expect(page.locator(".sheetBox")).toBeVisible();
  await page.locator(".sheetBody .v2Row", { hasText: "AI 配置" }).first().click();
  const box = page.locator('.sheetBox[aria-label="AI 配置"]');
  const advanced = box.getByRole("button", { name: /高级参数/ });
  const contextPicker = box.locator(".fontPickerRow", { hasText: "上下文预设" });
  const reasoningPicker = box.locator(".fontPickerRow", { hasText: "思考强度" });
  await expect(advanced).toHaveAttribute("aria-expanded", "false");
  await expect(contextPicker).toHaveCount(0);
  await expect(reasoningPicker).toHaveCount(0);
  await expect(box.getByRole("button", { name: "保存并启用此配置" })).toBeVisible();
  await advanced.click();
  await expect(advanced).toHaveAttribute("aria-expanded", "true");
  await expect(contextPicker).toBeVisible();
  await expect(box.locator(".fontPickerRow", { hasText: "输出上限" })).toBeVisible();
  await expect(reasoningPicker).toBeVisible();
  await expect(box.locator(".v2Field", { hasText: "摘要提示词 (Prompt)" })).toBeVisible();
  await contextPicker.click();
  await expect(page.getByRole("option", { name: "1M", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("option", { name: "1M", exact: true })).toHaveCount(0);
  await page.locator('.sheetBox button[aria-label="关闭"]').click();
  await expect(page.locator(".sheetBox")).toHaveCount(0);
  if (await page.locator(".sidebar").isVisible().catch(() => false)) {
    await page.locator('.sidebar button[aria-label="收起订阅栏"]').click();
  }

  // When today has zero unread and no merged groups, the merge action disappears.
  await page.locator('button[aria-label="列表更多"]').click();
  await page.locator(".sheetBox .v2Row", { hasText: "全部标为已读" }).click();
  await expect(page.locator(".pillBtn.mergeAction")).toHaveCount(0, { timeout: 10000 });
  await expect(page.locator('button[aria-label="搜索"]')).toBeVisible();
  expect(errors).toEqual([]);
});

test("2.1.9 reader swipe-back works over wide article content while table swipes yield", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await prepare(page);
  await page.evaluate(() => { location.hash = "#/today/article/9101"; });
  await expect(page.locator("h1.articleTitle")).toBeVisible();
  await page.waitForTimeout(400);

  const touchAction = await page.evaluate(() => ({
    pane: getComputedStyle(document.querySelector(".nf-pane-reader")).touchAction,
    scroll: getComputedStyle(document.querySelector(".articleScroll")).touchAction,
  }));
  expect(touchAction.pane).toContain("pan-y");
  expect(touchAction.scroll).toContain("pan-y");

  const injectWide = async () => {
    await page.evaluate(() => {
      document.querySelector("#wide-content-fixture")?.remove();
      const copy = document.querySelector(".copy");
      const title = copy.querySelector(".articleTitle");
      const p = document.createElement("p");
      p.id = "swipe-paragraph";
      p.textContent = "普通段落滑动测试";
      const wrapper = document.createElement("div");
      wrapper.id = "wide-content-fixture";
      wrapper.style.cssText = "width:1200px;height:80px";
      wrapper.innerHTML = '<table id="swipe-table" style="width:1100px;height:70px"><tbody><tr><td>宽表格</td></tr></tbody></table>';
      title.after(p);
      p.after(wrapper);
    });
    await page.waitForTimeout(200);
  };
  await injectWide();
  const overflow = await page.locator(".articleScroll").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeGreaterThan(20);
  await page.locator(".articleScroll").evaluate((el) => {
    el.scrollTop = 0;
    el.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  await page.waitForTimeout(150);

  const cdp = await page.context().newCDPSession(page);
  const send = (type, ...points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });
  const paragraph = await page.locator("#swipe-paragraph").boundingBox();
  const sx = Math.round(paragraph.x + Math.min(40, paragraph.width / 4));
  const sy = Math.round(paragraph.y + paragraph.height / 2);
  await send("touchStart", { x: sx, y: sy, id: 1 });
  await send("touchMove", { x: sx + 70, y: sy + 30, id: 1 });
  await send("touchMove", { x: sx + 140, y: sy + 95, id: 1 });
  await send("touchEnd");
  await expect(page).toHaveURL(/#\/today$/, { timeout: 5000 });

  // From inside the wide table, horizontal dragging must stay with the table.
  await page.evaluate(() => { location.hash = "#/today/article/9101"; });
  await expect(page.locator("h1.articleTitle")).toBeVisible();
  await page.waitForTimeout(300);
  await injectWide();
  const table = await page.locator("#swipe-table").boundingBox();
  const tx = Math.round(table.x + 50);
  const ty = Math.round(table.y + Math.min(table.height / 2, 30));
  expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("table")?.id || "", [tx, ty])).toBe("swipe-table");
  const beforeTable = await page.evaluate(() => ({ len: history.length, sl: document.querySelector(".articleScroll").scrollLeft }));
  await send("touchStart", { x: tx, y: ty, id: 1 });
  await send("touchMove", { x: tx + 140, y: ty, id: 1 });
  await send("touchEnd");
  await page.waitForTimeout(350);
  await expect(page).toHaveURL(/#\/today\/article\/9101$/);
  const afterTable = await page.evaluate(() => ({ len: history.length, sl: document.querySelector(".articleScroll").scrollLeft }));
  expect(afterTable.len).toBe(beforeTable.len);
  expect(afterTable.sl).toBe(beforeTable.sl);

  // 2.4.19: after the horizontal axis locks, any release inside the reader
  // returns to the list — even a short 24px pull (well under the old 30%
  // threshold), with no distance threshold or bounce-back.
  await page.locator("#swipe-paragraph").evaluate((el) => el.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(200);
  const short = await page.locator("#swipe-paragraph").boundingBox();
  const shortX = Math.round(short.x + short.width / 2);
  const shortY = Math.round(short.y + short.height / 2);
  await send("touchStart", { x: shortX, y: shortY, id: 1 });
  await send("touchMove", { x: shortX + 12, y: shortY, id: 1 });
  await send("touchMove", { x: shortX + 24, y: shortY, id: 1 });
  await send("touchEnd");
  await expect(page).toHaveURL(/#\/today$/, { timeout: 5000 });

  // A touch cancelled by the system (edge takeover) still springs back.
  await page.evaluate(() => { location.hash = "#/today/article/9101"; });
  await expect(page.locator("h1.articleTitle")).toBeVisible();
  await page.waitForTimeout(300);
  await injectWide();
  await page.locator("#swipe-paragraph").evaluate((el) => el.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(200);
  const cancelled = await page.locator("#swipe-paragraph").boundingBox();
  const cancelX = Math.round(cancelled.x + cancelled.width / 2);
  const cancelY = Math.round(cancelled.y + cancelled.height / 2);
  await send("touchStart", { x: cancelX, y: cancelY, id: 1 });
  await send("touchMove", { x: cancelX + 90, y: cancelY, id: 1 });
  await send("touchCancel");
  await page.waitForTimeout(400);
  await expect(page).toHaveURL(/#\/today\/article\/9101$/);
  await cdp.detach();
  expect(errors).toEqual([]);
});

test("2.4.20 reader swipe-back is a window-capture controller independent of touch target", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await prepare(page);
  const cdp = await page.context().newCDPSession(page);
  const send = (type, ...points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });
  const swipeFrom = async (x, y, offsets = [40, 96]) => {
    await send("touchStart", { x, y, id: 1 });
    for (const dx of offsets) await send("touchMove", { x: x + dx, y, id: 1 });
    await send("touchEnd");
  };
  const openArticle = async () => {
    await page.evaluate(() => { location.hash = "#/today/article/9101"; });
    await expect(page.locator("h1.articleTitle")).toBeVisible();
    await page.waitForTimeout(350);
  };
  const injectMediaAndStopper = async () => {
    await page.evaluate(() => {
      const copy = document.querySelector(".articleScroll .copy");
      const video = document.createElement("video");
      video.id = "swipe-video-fixture";
      video.width = 220;
      video.height = 120;
      // Native control surfaces own touch events in headless Chrome; this
      // fixture verifies the video element itself no longer opts out.
      video.style.cssText = "display:block;background:#000";
      copy.append(video);
      const wrap = document.createElement("div");
      wrap.id = "swipe-stop-fixture";
      wrap.style.cssText = "width:260px;height:80px;background:#ddd;display:flex;align-items:center;justify-content:center";
      const inner = document.createElement("span");
      inner.id = "swipe-stop-child";
      inner.textContent = "stopPropagation";
      wrap.append(inner);
      for (const type of ["touchstart", "touchmove", "touchend", "touchcancel"]) {
        wrap.addEventListener(type, (event) => event.stopPropagation());
      }
      copy.append(wrap);
    });
  };

  // 1) A lingering text selection no longer vetoes the swipe.
  await openArticle();
  const para = page.locator(".articleScroll .copy p").first();
  await para.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(200);
  const pbox = await para.boundingBox();
  await para.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  });
  expect(await page.evaluate(() => Boolean(window.getSelection()?.toString().trim()))).toBe(true);
  await swipeFrom(Math.round(pbox.x + 40), Math.round(pbox.y + pbox.height / 2));
  await expect(page).toHaveURL(/#\/today$/, { timeout: 5000 });
  expect(await page.evaluate(() => String(window.getSelection()?.toString() || ""))).toBe("");

  // 2) A <video> surface is not treated as a horizontal scroller anymore.
  await openArticle();
  await injectMediaAndStopper();
  const video = page.locator("#swipe-video-fixture");
  await video.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(200);
  const vbox = await video.boundingBox();
  await swipeFrom(Math.round(vbox.x + vbox.width / 2), Math.round(vbox.y + vbox.height / 2));
  await expect(page).toHaveURL(/#\/today$/, { timeout: 5000 });

  // 3) Descendants that stop touch propagation cannot swallow the gesture.
  await openArticle();
  await injectMediaAndStopper();
  const inner = page.locator("#swipe-stop-child");
  await inner.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(200);
  const sbox = await inner.boundingBox();
  await swipeFrom(Math.round(sbox.x + sbox.width / 2), Math.round(sbox.y + sbox.height / 2));
  await expect(page).toHaveURL(/#\/today$/, { timeout: 5000 });

  // 4) Starting 160ms into the 280ms open push still grabs and returns.
  await page.evaluate(() => { location.hash = "#/today"; });
  await expect(page.locator(".articleRow").first()).toBeVisible();
  await page.locator(".articleRow").first().click();
  await page.waitForTimeout(160);
  const animating = await page.evaluate(() => {
    const pane = document.querySelector(".nf-pane-reader");
    return Boolean(pane && pane.getAnimations().some((anim) => anim.playState === "running"));
  });
  expect(animating).toBe(true);
  await swipeFrom(160, 420, [70, 140]);
  await expect(page).toHaveURL(/#\/today$/, { timeout: 5000 });
  await cdp.detach();
  expect(errors).toEqual([]);
});

test("2.4.24 wide table drags stay inside the article without history navigation", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await prepare(page);
  await page.evaluate(() => { location.hash = "#/today/article/9101"; });
  await expect(page.locator("h1.articleTitle")).toBeVisible();
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    document.querySelector("#wide-content-fixture")?.remove();
    const copy = document.querySelector(".copy");
    const title = copy.querySelector(".articleTitle");
    const p = document.createElement("p");
    p.id = "swipe-paragraph";
    p.textContent = "普通段落滑动测试";
    const wrapper = document.createElement("div");
    wrapper.id = "wide-content-fixture";
    wrapper.style.cssText = "width:1200px;height:80px";
    wrapper.innerHTML = '<table id="swipe-table" style="width:1100px;height:70px"><tbody><tr><td>宽表格</td><td>宽表格2</td><td>宽表格3</td></tr></tbody></table>';
    title.after(p);
    p.after(wrapper);
    document.querySelector(".articleScroll").scrollTop = 0;
    window.__swipeHist = [];
    window.addEventListener("popstate", () => window.__swipeHist.push(location.hash));
  });
  await page.waitForTimeout(200);
  const cdp = await page.context().newCDPSession(page);
  const send = (type, ...points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });
  const metrics = () => page.evaluate(() => ({
    hash: location.hash,
    len: history.length,
    sl: document.querySelector(".articleScroll").scrollLeft,
    pane: document.querySelector(".nf-pane-reader")?.style.transform || "",
    hist: window.__swipeHist,
  }));
  const box = await page.locator("#swipe-table td").first().boundingBox();
  const sx = Math.round(box.x + Math.min(40, box.width / 2));
  const sy = Math.round(box.y + Math.min(30, box.height / 2));
  expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("table")?.id || "", [sx, sy])).toBe("swipe-table");

  // Dragging left scrolls the wide table content through the article scroller.
  await send("touchStart", { x: sx, y: sy, id: 1 });
  await send("touchMove", { x: sx - 80, y: sy, id: 1 });
  await send("touchMove", { x: sx - 220, y: sy, id: 1 });
  await send("touchEnd");
  await page.waitForTimeout(250);
  let m = await metrics();
  expect(m.hash).toBe("#/today/article/9101");
  expect(m.pane).toBe("");
  expect(m.sl).toBeGreaterThan(60);
  expect(m.hist).toEqual([]);

  // Dragging right back to the left edge and beyond must not trigger the
  // browser's overscroll history gesture.
  const lenAtEdge = m.len;
  await send("touchStart", { x: 90, y: sy, id: 1 });
  await send("touchMove", { x: 210, y: sy, id: 1 });
  await send("touchMove", { x: 350, y: sy, id: 1 });
  await send("touchEnd");
  await page.waitForTimeout(450);
  m = await metrics();
  expect(m.hash).toBe("#/today/article/9101");
  expect(m.sl).toBe(0);
  expect(m.len).toBe(lenAtEdge);
  expect(m.hist).toEqual([]);

  for (let i = 0; i < 2; i += 1) {
    await send("touchStart", { x: 70, y: sy, id: 1 });
    await send("touchMove", { x: 160, y: sy, id: 1 });
    await send("touchMove", { x: 260, y: sy, id: 1 });
    await send("touchEnd");
    await page.waitForTimeout(300);
    m = await metrics();
    expect(m.hash).toBe("#/today/article/9101");
    expect(m.len).toBe(lenAtEdge);
    expect(m.hist).toEqual([]);
  }
  await cdp.detach();
  expect(errors).toEqual([]);
});

test("2.4.24 reader swipe rejects overlays opened mid-drag and cancels on blur/multitouch", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await prepare(page);
  await page.evaluate(() => { location.hash = "#/today/article/9101"; });
  await expect(page.locator("h1.articleTitle")).toBeVisible();
  await page.waitForTimeout(350);
  const cdp = await page.context().newCDPSession(page);
  const send = (type, ...points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });
  const reader = page.locator(".nf-pane-reader");
  const moving = () => reader.evaluate((el) => Boolean(el.style.transform));
  const para = page.locator(".articleScroll .copy p").first();
  await para.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(200);
  const box = await para.boundingBox();
  const px = Math.round(box.x + Math.min(40, box.width / 2));
  const py = Math.round(box.y + box.height / 2);
  const startDrag = async () => {
    await send("touchStart", { x: px, y: py, id: 1 });
    await send("touchMove", { x: px + 90, y: py, id: 1 });
    await expect.poll(moving).toBe(true);
  };
  const settle = () => page.waitForTimeout(320);

  // A native dialog appearing after the last touchmove interrupts the drag
  // and stays open instead of being left behind on the list.
  await startDrag();
  await page.evaluate(() => {
    const dialog = document.createElement("dialog");
    dialog.id = "mid-swipe-dialog";
    dialog.textContent = "mid-swipe dialog";
    document.body.append(dialog);
    dialog.showModal();
  });
  await expect.poll(moving).toBe(false);
  await send("touchEnd");
  await settle();
  await expect(page).toHaveURL(/#\/today\/article\/9101$/);
  expect(await page.evaluate(() => Boolean(document.querySelector("#mid-swipe-dialog")?.open))).toBe(true);
  await page.evaluate(() => document.querySelector("#mid-swipe-dialog")?.remove());

  // An overlay that opens and closes mid-drag still cancels that drag.
  await startDrag();
  await page.evaluate(() => {
    const veil = document.createElement("div");
    veil.id = "mid-swipe-veil";
    veil.className = "sheetVeil";
    document.body.append(veil);
  });
  await expect.poll(moving).toBe(false);
  await page.evaluate(() => document.querySelector("#mid-swipe-veil")?.remove());
  await send("touchEnd");
  await settle();
  await expect(page).toHaveURL(/#\/today\/article\/9101$/);

  // Losing focus mid-drag cancels the gesture.
  await startDrag();
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect.poll(moving).toBe(false);
  await send("touchEnd");
  await settle();
  await expect(page).toHaveURL(/#\/today\/article\/9101$/);

  // A second finger cancels the gesture.
  await startDrag();
  await send("touchStart", { x: px + 90, y: py, id: 1 }, { x: px - 30, y: py + 40, id: 2 });
  await expect.poll(moving).toBe(false);
  await send("touchEnd");
  await settle();
  await expect(page).toHaveURL(/#\/today\/article\/9101$/);

  // A system touchcancel resets the pane without navigating.
  await startDrag();
  await send("touchCancel");
  await expect.poll(moving).toBe(false);
  await settle();
  await expect(page).toHaveURL(/#\/today\/article\/9101$/);
  await cdp.detach();
  expect(errors).toEqual([]);
});

test("2.1.9 sync settings use one-row segments with inline status and a status-only modal", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await prepare(page);
  await page.getByRole("button", { name: "订阅侧栏" }).click();
  await expect(page.locator(".sidebar")).toBeVisible();
  await page.locator('.sbFoot button[aria-label="设置"]').click();
  await expect(page.locator(".sheetBox")).toBeVisible();
  await page.locator(".sheetBody .v2Row", { hasText: "同步与通知" }).first().click();
  const box = page.locator(".sheetBox");
  await expect(box).toBeVisible();
  await expect(box.locator("select")).toHaveCount(0);
  await expect(box.locator(".syncIntervalSeg")).toBeVisible();
  await expect(box.locator(".v2Chip")).toHaveCount(0);
  const segments = box.locator(".syncIntervalSeg button");
  await expect(segments).toHaveCount(5);
  expect(await segments.allInnerTexts()).toEqual(["手动", "5分", "15分", "30分", "1时"]);
  await expect(segments.nth(3)).toHaveAttribute("aria-label", "30 分钟");
  await expect(segments.nth(4)).toHaveAttribute("aria-label", "1 小时");
  await expect(box.locator(".v2Row", { hasText: "后台同步状态" })).toHaveCount(0);
  const status = await box.locator(".syncSwitchText small").evaluate((el) => ({
    text: el.textContent || "",
    color: getComputedStyle(el).color,
    visible: el.getBoundingClientRect().height > 0,
  }));
  expect(status.visible).toBe(true);
  expect(status.text).toMatch(/运行中|同步中|已停止|已中断|已让位|上次失败/);
  expect(status.text).toContain("上次");

  const geometry = async () => box.locator(".syncIntervalSeg button").evaluateAll((nodes) => nodes.map((node) => {
    const rect = node.getBoundingClientRect();
    return { top: rect.top, left: rect.left, right: rect.right, width: rect.width, scroll: node.scrollWidth - node.clientWidth };
  }));
  let row = await geometry();
  expect(Math.max(...row.map((r) => r.top)) - Math.min(...row.map((r) => r.top))).toBeLessThanOrEqual(1);
  expect(Math.min(...row.map((r) => r.width))).toBeGreaterThan(30);
  expect(row.every((r) => r.scroll <= 1)).toBe(true);
  await page.setViewportSize({ width: 320, height: 680 });
  await page.waitForTimeout(250);
  row = await geometry();
  expect(Math.max(...row.map((r) => r.top)) - Math.min(...row.map((r) => r.top))).toBeLessThanOrEqual(1);
  const sheetRect = await box.boundingBox();
  expect(Math.min(...row.map((r) => r.left))).toBeGreaterThanOrEqual(sheetRect.x + 6);
  expect(Math.max(...row.map((r) => r.right))).toBeLessThanOrEqual(sheetRect.x + sheetRect.width - 6);
  expect(row.every((r) => r.scroll <= 1)).toBe(true);
  await page.locator('.sheetBox button[aria-label="关闭"]').click();
  await expect(page.locator(".sheetBox")).toHaveCount(0);

  if (await page.locator(".sidebar").isVisible().catch(() => false)) {
    await page.locator('.sidebar button[aria-label="收起订阅栏"]').click();
  }
  await page.getByRole("button", { name: "订阅侧栏" }).click();
  await expect(page.locator(".sidebar")).toBeVisible();
  await page.locator(".sidebar .navline", { hasText: "后台同步" }).click();
  const modal = page.locator(".sheetBox");
  await expect(modal).toBeVisible();
  await expect(modal.getByRole("heading", { name: "后台同步" })).toBeVisible();
  await expect(modal.getByRole("switch")).toHaveCount(0);
  await expect(modal.locator(".v2Chip")).toHaveCount(0);
  await expect(modal.locator(".syncIntervalSeg")).toHaveCount(0);
  const syncButton = modal.getByRole("button", { name: "立即同步" });
  await expect(syncButton).toBeVisible();
  const fits = await modal.evaluate((sheet) => {
    const button = sheet.querySelector(".v2PrimaryBtn");
    const sr = sheet.getBoundingClientRect();
    const br = button.getBoundingClientRect();
    return { bottom: br.bottom, top: br.top, sheetBottom: sr.bottom, sheetTop: sr.top, height: br.height };
  });
  expect(fits.top).toBeGreaterThanOrEqual(fits.sheetTop);
  expect(fits.bottom).toBeLessThanOrEqual(fits.sheetBottom);
  expect(fits.height).toBeGreaterThanOrEqual(44);
  expect(errors).toEqual([]);
});

test("2.1.9 lightbox native touch supports pinch, pan, double tap and background dismiss", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await prepare(page);
  await page.evaluate(() => { location.hash = "#/today/article/9101"; });
  await expect(page.locator("h1.articleTitle")).toBeVisible();
  await expect(page.locator(".articleScroll .copy img")).toBeVisible({ timeout: 10000 });
  await page.locator(".articleScroll .copy img").click();
  const lightbox = page.locator(".lightbox");
  await expect(lightbox).toBeVisible();
  await expect(lightbox.locator("img")).toBeVisible();
  await page.waitForTimeout(250);

  const styles = await lightbox.evaluate((root) => {
    const img = root.querySelector("img");
    const p = root.querySelector("p");
    const read = (el) => {
      const style = getComputedStyle(el);
      return {
        touch: style.touchAction,
        callout: style.webkitTouchCallout || style.getPropertyValue("-webkit-touch-callout"),
        select: style.userSelect,
      };
    };
    return { root: read(root), img: read(img), p: p ? read(p) : null };
  });
  expect(styles.root.touch).toBe("none");
  expect(styles.img.touch).toBe("none");
  expect(["none", ""]).toContain(styles.img.callout);
  expect(styles.img.select).toBe("none");
  if (styles.p) {
    expect(styles.p.touch).toBe("none");
    expect(["none", ""]).toContain(styles.p.callout);
  }

  const layout = await lightbox.evaluate(() => {
    const img = document.querySelector(".lightbox img");
    const rect = img.getBoundingClientRect();
    return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height, vw: innerWidth, vh: innerHeight };
  });
  expect(layout.top).toBeGreaterThanOrEqual(0);
  expect(layout.bottom).toBeLessThanOrEqual(layout.vh);
  const cx = Math.round((layout.left + layout.right) / 2);
  const cy = Math.round((layout.top + layout.bottom) / 2);

  const cdp = await page.context().newCDPSession(page);
  const send = (type, ...points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });
  const scaleOf = () => page.locator(".lightbox img").evaluate((img) => {
    const m = new DOMMatrixReadOnly(getComputedStyle(img).transform);
    return { scale: Math.hypot(m.a, m.b), x: m.e, y: m.f };
  });

  // Real two-finger pinch from 1x to >= 1.8x.
  await send("touchStart", { x: cx - 40, y: cy, id: 1 }, { x: cx + 40, y: cy, id: 2 });
  await send("touchMove", { x: cx - 100, y: cy, id: 1 }, { x: cx + 100, y: cy, id: 2 });
  await send("touchEnd");
  await page.waitForTimeout(300);
  let view = await scaleOf();
  expect(view.scale).toBeGreaterThanOrEqual(1.8);
  expect(view.scale).toBeLessThanOrEqual(5);

  // Single-finger pan while zoomed.
  const beforePan = view;
  await send("touchStart", { x: cx, y: cy, id: 1 });
  await send("touchMove", { x: cx + 36, y: cy + 28, id: 1 });
  await send("touchEnd");
  await page.waitForTimeout(200);
  view = await scaleOf();
  expect(Math.abs(view.x - beforePan.x) + Math.abs(view.y - beforePan.y)).toBeGreaterThan(10);
  expect(view.scale).toBeGreaterThanOrEqual(1.8);

  // Double-tap resets any zoom > 1.05 back to 1x.
  const doubleTap = async (x, y) => {
    await send("touchStart", { x, y, id: 1 });
    await send("touchEnd");
    await page.waitForTimeout(90);
    await send("touchStart", { x, y, id: 1 });
    await send("touchEnd");
    await page.waitForTimeout(350);
  };
  await doubleTap(cx, cy);
  view = await scaleOf();
  expect(Math.abs(view.scale - 1)).toBeLessThan(0.06);
  expect(Math.abs(view.x)).toBeLessThan(2);
  expect(Math.abs(view.y)).toBeLessThan(2);

  // Double-tap from 1x zooms to ~2.2x; a second double-tap resets.
  await doubleTap(cx, cy);
  view = await scaleOf();
  expect(view.scale).toBeGreaterThan(2.0);
  expect(view.scale).toBeLessThan(2.4);
  await doubleTap(cx, cy);
  view = await scaleOf();
  expect(Math.abs(view.scale - 1)).toBeLessThan(0.06);

  // Background tap closes; controls remain clickable.
  await send("touchStart", { x: 8, y: cy, id: 1 });
  await send("touchEnd");
  await expect(lightbox).toHaveCount(0, { timeout: 5000 });
  await cdp.detach();
  expect(errors).toEqual([]);
});

test("2.1.10 top bar has zero title/progress clipping across seven widths", async ({ page }) => {
  await prepare(page);
  await page.evaluate(async () => {
    const { mergeState, mergeProgress } = await import("/src/stores/todayMerge.js");
    mergeProgress.set({ request: 1, phase: "titles", size: 137, retry: null });
    mergeState.set({ busy: true });
    for (const el of document.querySelectorAll(".scopeCountValue")) el.textContent = "137";
  });
  for (const width of [320, 353, 360, 375, 393, 420, 846]) {
    await page.setViewportSize({ width, height: 680 });
    await page.waitForTimeout(260);
    const m = await page.evaluate(() => {
      const bar = document.querySelector(".v2Bar");
      const title = bar.querySelector(".scopeTitle");
      const label = title.querySelector("span:not(.scopeCount)");
      const count = title.querySelector(".scopeCount");
      const action = bar.querySelector(".pillBtn.mergeAction");
      const mergeLabel = action?.querySelector(".mergeLabel");
      const labelRect = label.getBoundingClientRect();
      const countRect = count.getBoundingClientRect();
      const actionRect = action.getBoundingClientRect();
      const centered = (el) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; };
      return {
        width: innerWidth,
        title: title.innerText.replace(/\s+/g, " ").trim(),
        titleClip: label.scrollWidth - label.clientWidth,
        titleClipContainer: title.scrollWidth - title.clientWidth,
        countClip: count.scrollWidth - count.clientWidth,
        countVisible: countRect.width > 0 && getComputedStyle(count).display !== "none",
        labelCountCenter: Math.abs(centered(label) - centered(count)),
        barOverflow: Math.max(0, bar.scrollWidth - bar.clientWidth),
        collision: title.getBoundingClientRect().right - actionRect.left,
        actionText: mergeLabel ? mergeLabel.textContent : "",
        actionLabelClip: mergeLabel && getComputedStyle(mergeLabel).display !== "none" ? mergeLabel.scrollWidth - mergeLabel.clientWidth : 0,
        actionWidth: actionRect.width,
        titleColor: getComputedStyle(count).color,
      };
    });
    expect(m.barOverflow, `bar overflow @${width}`).toBeLessThanOrEqual(1);
    expect(m.collision, `title/pill collision @${width}`).toBeLessThanOrEqual(0);
    expect(m.countVisible, `count visible @${width}`).toBe(true);
    expect(m.titleClip, `title clip @${width}`).toBeLessThanOrEqual(1);
    expect(m.titleClipContainer, `title container clip @${width}`).toBeLessThanOrEqual(1);
    expect(m.countClip, `count clip @${width}`).toBeLessThanOrEqual(1);
    expect(m.labelCountCenter, `label/count center @${width}`).toBeLessThanOrEqual(1);
    expect(m.actionLabelClip, `merge label clip @${width}`).toBeLessThanOrEqual(1);
    expect(m.titleColor).toBe("rgb(17, 19, 24)");
    if (width <= 328) {
      expect(m.title).toContain("今日");
      expect(m.title).not.toContain("今日未读");
      expect(m.actionWidth).toBeGreaterThanOrEqual(44);
    } else {
      expect(m.title).toContain("今日未读");
      expect(m.actionText).toContain("比对 137 篇");
    }
    if (width >= 600) expect(m.title).toContain("137 篇");
  }
  await page.evaluate(async () => {
    const { mergeState, mergeProgress } = await import("/src/stores/todayMerge.js");
    mergeProgress.set(null);
    mergeState.set({});
  });
});

// 2.4.29 regression: the bottom pull-up mark-all confirm must be re-armable.
async function scrollBottomListToEnd(page) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    await page.evaluate(() => {
      const scroller = document.querySelector('.v2ListBody [data-virtuoso-scroller="true"]');
      if (!scroller) return;
      scroller.scrollTop = scroller.scrollHeight;
      scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    await page.waitForTimeout(300);
    const atBottom = await page.evaluate(() => {
      const scroller = document.querySelector('.v2ListBody [data-virtuoso-scroller="true"]');
      return Boolean(scroller && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 8);
    });
    if (atBottom) {
      await page.waitForTimeout(160);
      return true;
    }
  }
  return false;
}

async function pullBottomListUp(page, cdp, distance = 140) {
  const box = await page.locator('.v2ListBody [data-virtuoso-scroller="true"]').boundingBox();
  expect(box, "bottom list scroller should be visible").not.toBeNull();
  const x = Math.round(box.x + box.width / 2);
  const startY = Math.round(box.y + box.height * 0.55);
  const send = (type, touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
  await send("touchStart", [{ x, y: startY, id: 1 }]);
  for (let step = 1; step <= 8; step += 1) {
    await send("touchMove", [{ x, y: Math.round(startY - (distance * step) / 8), id: 1 }]);
    await page.waitForTimeout(18);
  }
  await send("touchEnd", []);
  await page.waitForTimeout(450);
}

test("2.4.29 bottom pull mark-all reopens after cancel, close, scroll and scope changes", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await prepare(page);
  await page.setViewportSize({ width: 393, height: 560 });
  await page.waitForTimeout(300);
  const cdp = await page.context().newCDPSession(page);
  const sheet = page.locator('.sheetBox[aria-label="全部标为已读"]');

  expect(await scrollBottomListToEnd(page)).toBe(true);
  await expect(page.locator(".listEndHint")).toContainText("继续上滑");

  // First pull opens the confirm; cancel closes it.
  await pullBottomListUp(page, cdp);
  await expect(sheet).toBeVisible();
  for (const [width, scale] of [[320, 1], [320, 2], [393, 2], [393, 1]]) {
    await page.setViewportSize({ width, height: 560 });
    const cancel = sheet.getByRole("button", { name: "取消" });
    const confirm = sheet.getByRole("button", { name: "全部标为已读" });
    await sheet.locator(".sheetBody button").evaluateAll((buttons, scale) => {
      for (const button of buttons) button.style.fontSize = scale === 2 ? "31px" : "";
    }, scale);
    const left = await cancel.boundingBox();
    const right = await confirm.boundingBox();
    if (scale === 1) expect(left.width).toBeCloseTo(right.width, 0);
    expect(left.y).toBeCloseTo(right.y, 0);
    expect(left.x + left.width).toBeLessThan(right.x);
    expect(right.x + right.width).toBeLessThanOrEqual(width);
    for (const button of [cancel, confirm]) {
      expect(await button.evaluate(el => el.clientHeight >= 44 && el.scrollWidth <= el.clientWidth)).toBe(true);
    }
  }
  await sheet.getByRole("button", { name: "取消" }).click();
  await expect(sheet).toHaveCount(0);

  // Pulling again at the same bottom position must reopen it.
  await pullBottomListUp(page, cdp);
  await expect(sheet).toBeVisible();

  // The X (panel-motion dismiss) close path also re-arms the latch.
  await sheet.locator('button[aria-label="关闭"]').click();
  await expect(sheet).toHaveCount(0);
  await pullBottomListUp(page, cdp);
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "取消" }).click();
  await expect(sheet).toHaveCount(0);

  // Leaving the bottom and coming back re-arms the pull.
  await page.evaluate(() => {
    const scroller = document.querySelector('.v2ListBody [data-virtuoso-scroller="true"]');
    if (scroller) {
      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    }
  });
  await page.waitForTimeout(250);
  expect(await scrollBottomListToEnd(page)).toBe(true);
  await pullBottomListUp(page, cdp);
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "取消" }).click();
  await expect(sheet).toHaveCount(0);

  // Switching the list filter re-arms the pull in the new scope.
  await page.locator(".scopeTitle").click();
  await expect(page.locator(".sheetBox")).toBeVisible();
  await page.locator(".sheetBox").getByRole("tab", { name: "全部" }).click();
  await expect(page.locator(".sheetBox")).toHaveCount(0);
  await expect(page.locator(".scopeTitle")).toContainText("今日全部");
  expect(await scrollBottomListToEnd(page)).toBe(true);
  await pullBottomListUp(page, cdp);
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "取消" }).click();
  await expect(sheet).toHaveCount(0);

  // Switching to a feed source re-arms the pull as well.
  await page.evaluate(() => { location.hash = "#/feed/1"; });
  await expect(page.locator(".scopeTitle")).toContainText("城市交通报");
  await page.waitForTimeout(350);
  expect(await scrollBottomListToEnd(page)).toBe(true);
  await pullBottomListUp(page, cdp);
  await expect(sheet).toBeVisible();
  expect(errors).toEqual([]);
});

test("2.4.29 bottom pull mark-all confirm clears unread and stays closed afterwards", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await prepare(page);
  await page.setViewportSize({ width: 393, height: 560 });
  await page.waitForTimeout(300);
  const cdp = await page.context().newCDPSession(page);
  const sheet = page.locator('.sheetBox[aria-label="全部标为已读"]');

  expect(await scrollBottomListToEnd(page)).toBe(true);
  await pullBottomListUp(page, cdp);
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "全部标为已读" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.locator(".articleRow")).toHaveCount(0);
  await expect(page.locator(".v2Empty")).toContainText("今日未读已清空");
  await expect(page.locator(".listEndHint")).toHaveCount(0);

  // With zero unread left the same pull must not open the confirm again.
  await pullBottomListUp(page, cdp).catch(() => {});
  await page.waitForTimeout(350);
  await expect(sheet).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("2.4.31 list bottom progress tracks scrolling, resets, and leaves gestures intact", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await prepare(page);
  await page.setViewportSize({ width: 393, height: 560 });
  await page.evaluate(async () => {
    const db = await import("/src/db/storage.js");
    const time = (seconds) => new Date(Date.now() - seconds * 1000).toISOString();
    await db.addCategory({ id: 8, title: "空分类" });
    await db.addArticles(Array.from({ length: 24 }, (_, i) => ({
      id: 9301 + i,
      title: `进度条测试文章 ${String(i + 1).padStart(2, "0")}`,
      feedId: (i % 6) + 1,
      author: "编辑部",
      reading_time: 2,
      content: `<p>列表进度条滚动测试 ${i + 1}。</p>`,
      url: `https://example.test/progress/${i}`,
      status: "unread",
      starred: 0,
      published_at: time(i + 1),
      created_at: time(i + 1),
    })));
  });
  await page.reload();
  await expect(page.locator(".articleRow").first()).toBeVisible({ timeout: 15000 });

  const progress = () => page.evaluate(() => {
    const scroller = document.querySelector('.v2ListBody [data-virtuoso-scroller="true"]');
    const bar = document.querySelector(".listProgress");
    if (!scroller || !bar) return null;
    const range = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    return {
      p: Number(bar.style.getPropertyValue("--p") || 0),
      bottom: bar.dataset.bottom,
      range,
      top: scroller.scrollTop,
      ratio: range > 0 ? scroller.scrollTop / range : 0,
      pointerEvents: getComputedStyle(bar).pointerEvents,
    };
  });
  await expect.poll(async () => (await progress())?.range || 0).toBeGreaterThan(300);

  // Halfway through the list: the bar fills in proportion to the real range.
  await page.evaluate(() => {
    const scroller = document.querySelector('.v2ListBody [data-virtuoso-scroller="true"]');
    const range = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    scroller.scrollTop = Math.round(range * 0.5);
    scroller.dispatchEvent(new Event("scroll"));
  });
  await page.waitForTimeout(180);
  const mid = await progress();
  expect(mid.range).toBeGreaterThan(300);
  expect(mid.ratio).toBeGreaterThan(0.35);
  expect(mid.ratio).toBeLessThan(0.65);
  expect(Math.abs(mid.p - mid.ratio)).toBeLessThan(0.05);
  expect(mid.bottom).toBe("false");
  expect(mid.pointerEvents).toBe("none");
  expect(await page.locator(".listProgress").evaluate((el) => getComputedStyle(el).height)).toBe("2.5px");
  const extremeDisplay = await page.evaluate(() => {
    const root = document.documentElement;
    root.dataset.nfPerfTier = "extreme";
    const display = getComputedStyle(document.querySelector(".listProgress")).display;
    delete root.dataset.nfPerfTier;
    return display;
  });
  expect(extremeDisplay).toBe("none");

  // At the bottom the bar completes and switches to its stronger end state.
  expect(await scrollBottomListToEnd(page)).toBe(true);
  const bottom = await progress();
  expect(bottom.p).toBeGreaterThanOrEqual(0.995);
  expect(bottom.bottom).toBe("true");
  expect(await page.locator(".listProgress").evaluate((el) => getComputedStyle(el).height)).toBe("3px");

  // The overlay does not intercept row clicks at the bottom edge.
  await page.locator(".articleRow").last().click();
  await expect(page).toHaveURL(/#\/today\/article\/\d+$/);
  await expect(page.locator("h1.articleTitle")).toBeVisible();
  await page.getByRole("button", { name: "返回" }).click();
  await expect(page.locator(".listProgress")).toBeVisible();

  // Nor does it break the bottom pull-up mark-all gesture.
  const cdp = await page.context().newCDPSession(page);
  expect(await scrollBottomListToEnd(page)).toBe(true);
  const sheet = page.locator('.sheetBox[aria-label="全部标为已读"]');
  await pullBottomListUp(page, cdp);
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "取消" }).click();
  await expect(sheet).toHaveCount(0);

  // Switching filters returns the new list to the top and resets the bar.
  expect(await scrollBottomListToEnd(page)).toBe(true);
  await page.locator(".scopeTitle").click();
  await expect(page.locator(".sheetBox")).toBeVisible();
  await page.locator(".sheetBox").getByRole("tab", { name: "全部" }).click();
  await expect(page.locator(".sheetBox")).toHaveCount(0);
  await expect(page.locator(".scopeTitle")).toContainText("今日全部");
  await page.waitForTimeout(250);
  const filtered = await progress();
  expect(filtered.range).toBeGreaterThan(300);
  expect(filtered.top).toBe(0);
  expect(filtered.p).toBe(0);
  expect(filtered.bottom).toBe("false");

  // A filter whose content fits the viewport also stays at zero.
  await page.locator(".scopeTitle").click();
  await expect(page.locator(".sheetBox")).toBeVisible();
  await page.locator(".sheetBox").getByRole("tab", { name: "收藏" }).click();
  await expect(page.locator(".sheetBox")).toHaveCount(0);
  await expect(page.locator(".scopeTitle")).toContainText("今日收藏");
  await page.waitForTimeout(200);
  const starred = await progress();
  expect(starred.range).toBe(0);
  expect(starred.p).toBe(0);
  expect(starred.bottom).toBe("false");

  // An empty category keeps the bar at zero.
  await page.evaluate(() => { location.hash = "#/category/8"; });
  await expect(page.locator(".scopeTitle")).toContainText("空分类");
  await expect(page.locator(".v2Empty")).toBeVisible();
  await page.waitForTimeout(180);
  const empty = await progress();
  expect(empty.range).toBe(0);
  expect(empty.p).toBe(0);
  expect(empty.bottom).toBe("false");
  expect(errors).toEqual([]);
});

test("Today list clears previous-day rows after a fixed local midnight rollover", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await prepare(page);
  await expect(page.locator(".articleRow")).toHaveCount(6);
  const nextMidnight = await page.evaluate(() => new Date(2027, 0, 3, 0, 2, 0, 0).getTime());
  await page.clock.setFixedTime(nextMidnight);
  await page.evaluate(async () => {
    const { runtimeForeground } = await import("/src/toolbox/foreground.js");
    runtimeForeground.set(false);
    runtimeForeground.set(true);
  });
  await expect(page.locator(".v2Empty")).toContainText("今日未读已清空");
  await expect(page.locator(".articleRow")).toHaveCount(0);
  await expect.poll(() => page.locator(".listProgress").evaluate((el) => ({
    p: el.style.getPropertyValue("--p"), bottom: el.dataset.bottom,
  }))).toEqual({ p: "0.0000", bottom: "false" });
  expect(errors).toEqual([]);
});

test("2.4.31 search results list gets the same bottom progress bar", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await prepare(page);
  await page.setViewportSize({ width: 393, height: 480 });
  await page.evaluate(async () => {
    const db = await import("/src/db/storage.js");
    const time = (seconds) => new Date(Date.now() - seconds * 1000).toISOString();
    await db.addArticles(Array.from({ length: 24 }, (_, i) => ({
      id: 9401 + i,
      title: `搜索进度条文章 ${String(i + 1).padStart(2, "0")}`,
      feedId: (i % 6) + 1,
      author: "编辑部",
      reading_time: 2,
      content: `<p>搜索列表进度条测试 ${i + 1}。</p>`,
      url: `https://example.test/search-progress/${i}`,
      status: "unread",
      starred: 0,
      published_at: time(i + 1),
      created_at: time(i + 1),
    })));
  });
  await page.evaluate(() => { location.hash = "#/search"; });
  const input = page.locator('.searchInputWrap input[type="search"]');
  await expect(input).toBeVisible();
  await input.fill("搜索进度条文章");
  await expect(page.locator(".searchScroll .articleRow").first()).toBeVisible({ timeout: 10000 });
  await expect.poll(() => page.evaluate(() => {
    const scroller = document.querySelector(".searchScroll");
    return scroller ? scroller.scrollHeight - scroller.clientHeight : 0;
  })).toBeGreaterThan(200);

  const state = () => page.evaluate(() => {
    const scroller = document.querySelector(".searchScroll");
    const bar = document.querySelector(".searchProgress");
    if (!scroller || !bar) return null;
    const range = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    return {
      p: Number(bar.style.getPropertyValue("--p") || 0),
      bottom: bar.dataset.bottom,
      range,
      ratio: range > 0 ? scroller.scrollTop / range : 0,
    };
  });
  await page.locator(".searchScroll").evaluate((el) => {
    el.scrollTop = el.scrollHeight - el.clientHeight;
    el.dispatchEvent(new Event("scroll"));
  });
  await page.waitForTimeout(180);
  const bottom = await state();
  expect(bottom.p).toBeGreaterThanOrEqual(0.995);
  expect(bottom.bottom).toBe("true");

  await input.fill("没有这样的文章标题");
  await expect(page.locator(".searchScroll .articleRow")).toHaveCount(0);
  await page.waitForTimeout(250);
  const empty = await state();
  expect(empty.range).toBe(0);
  expect(empty.p).toBe(0);
  expect(empty.bottom).toBe("false");
  expect(errors).toEqual([]);
});
