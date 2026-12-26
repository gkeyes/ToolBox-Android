import { test as base, expect } from "@playwright/test";
import { expectAction } from "./inline-action.js";
import { readFileSync } from "node:fs";

const streamingFixture = JSON.parse(readFileSync(new URL("./fixtures/streaming-media.json", import.meta.url), "utf8"));
const productionRuntimeSdk = readFileSync(new URL("../../../../tool-runtime/src/main/assets/toolbox-runtime/runtime-sdk.js", import.meta.url), "utf8")
  .replaceAll("__TOOLBOX_BRIDGE_OBJECT__", "inlinePlayerTestBridge")
  .replaceAll("__TOOLBOX_NONCE__", JSON.stringify("inline-player-dom-test"))
  .replaceAll("__TOOLBOX_TOOL_ID__", JSON.stringify("nextflux-dom-test"))
  .replaceAll("__TOOLBOX_VERSION_CODE__", "1")
  .replaceAll("__TOOLBOX_GENERATION__", "1");

const PRIMARY = "https://media.example.invalid/images/primary";
const FALLBACK = "https://media.example.invalid/images/fallback.png?signature=fixture";
const SECONDARY = "https://media.example.invalid/images/secondary.png";
const SERVER_ARCHIVE = "https://miniflux.xiaochen.win/media/v1/store/fixture-origin/sig";
const ORIGIN = "https://origin.example.invalid/full.png";
const TRANSPARENT_GIF = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const HLS = "https://media.example.invalid/video/playlist.m3u8";
const MP4 = "https://media.example.invalid/video/movie.mp4";
const YOUTUBE = "https://www.youtube-nocookie.com/embed/y8-kOYgmNdA";

const test = base.extend({
  page: async ({ page }, use, testInfo) => {
    const pageErrors = [];
    const externalRequests = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === "http://127.0.0.1:4175") await route.continue();
      else { externalRequests.push(url.href); await route.abort("blockedbyclient"); }
    });
    await use(page);
    let nativeState = null;
    if (!page.isClosed() && await page.evaluate(() => Boolean(window.mediaCompatFixture))) {
      nativeState = await page.evaluate(() => window.mediaCompatFixture.snapshot());
      await page.evaluate(() => window.mediaCompatFixture.dispose());
      await expect.poll(() => page.evaluate(() => {
        const state = window.mediaCompatFixture.snapshot();
        return [state.activeStreams, state.waitingReads, state.activeObjectUrls.length];
      }), { message: "native streams and Blob URLs are released after the article is disposed" }).toEqual([0, 0, 0]);
      await expect.poll(() => page.evaluate(() => (window.embeddedPlayers || []).every((player) => !player.resolved || player.closed)), {
        message: "inline player sessions are closed after the article is disposed",
      }).toBe(true);
    }
    await testInfo.attach("browser-diagnostics", {
      body: JSON.stringify({ pageErrors, externalRequests, nativeState }), contentType: "application/json",
    });
    expect(pageErrors, "uncaught errors from production parser, renderer or image components").toEqual([]);
    expect(externalRequests, "the fixture must never contact an external server").toEqual([]);
  },
});

async function openFixture(page) {
  await page.goto("/media-compat.html");
  await page.waitForFunction(() => Boolean(window.mediaCompatFixture));
}

async function openArticle(page, html) {
  await openFixture(page);
  await page.evaluate((value) => window.mediaCompatFixture.renderArticle(value), html);
}

async function openYouTubeArticle(page, { delayed = false, failure = null, source = YOUTUBE, native = true } = {}) {
  await openFixture(page);
  await page.evaluate(({ delayed, failure, native }) => {
    window.opened = [];
    window.embeddedPlayers = [];
    window.ToolBox.browser = { async open(url) { window.opened.push(url); } };
    if (!native) return;
    window.ToolBox.browser.openEmbedded = (url, element, { signal } = {}) => {
      const player = { url, connected: element.isConnected, aborted: false, closed: false, resolved: false, initialBounds: element.getBoundingClientRect().toJSON() };
      window.embeddedPlayers.push(player);
      let notifyClosed;
      const closed = new Promise((resolve) => { notifyClosed = resolve; });
      const handle = {
        id: `embed-${window.embeddedPlayers.length}`,
        closed,
        async close() { player.closed = true; notifyClosed(); },
      };
      player.close = handle.close;
      signal.addEventListener("abort", () => { player.aborted = true; }, { once: true });
      return new Promise((resolve, reject) => {
        player.resolve = () => { player.resolved = true; resolve(handle); };
        player.reject = (code) => reject(Object.assign(new Error("Fixture player failure"), { code }));
        if (failure) player.reject(failure);
        else if (!delayed) player.resolve();
      });
    };
  }, { delayed, failure, native });
  await page.evaluate((url) => window.mediaCompatFixture.renderArticle(`<p>视频前的正文。</p><iframe src="${url}"></iframe><p>视频后的正文。</p>`), source);
}

async function embeddedState(page) {
  return page.evaluate(() => window.embeddedPlayers.map(({ url, connected, aborted, closed, resolved, initialBounds }) => ({ url, connected, aborted, closed, resolved, initialBounds })));
}

async function pending(page, source) {
  await expect.poll(() => page.evaluate((value) => window.mediaCompatFixture.pendingRequests(value), source), {
    message: `the production image Hook opens the next candidate: ${source}`,
  }).toBe(1);
}

async function respond(page, source, options = {}) {
  await pending(page, source);
  await page.evaluate(({ source, options }) => window.mediaCompatFixture.respond(source, options), { source, options });
}

async function decodedImage(page, count = 1) {
  const image = page.getByTestId("article-body").locator("img");
  await expect(image).toHaveCount(count);
  for (let index = 0; index < count; index += 1) await expect(image.nth(index)).toBeVisible();
  await expect.poll(() => image.evaluateAll((elements) => elements.map((element) => [element.complete, element.naturalWidth, element.naturalHeight]))).toEqual(Array.from({ length: count }, () => [true, 8, 4]));
  await expect(page.getByRole("button", { name: "重试图片" })).toHaveCount(0);
  return image;
}

async function snapshot(page) {
  return page.evaluate(() => window.mediaCompatFixture.snapshot());
}

test("a 200 HTML src falls back to a real srcset image automatically", async ({ page }) => {
  await openArticle(page, `<p>Before image</p><img src="${PRIMARY}" srcset="${FALLBACK} 2x" alt="HTML fallback"><p>After image</p>`);
  await respond(page, PRIMARY, { type: "text/html; charset=utf-8", body: "html" });
  await respond(page, FALLBACK);
  await decodedImage(page);
  await expect(page.getByText("After image", { exact: true })).toBeVisible();
  const state = await snapshot(page);
  expect(state.requests.map(({ source }) => source)).toEqual([PRIMARY, FALLBACK]);
  expect(state.requests[0].state).toBe("cancelled");
  expect(state.requests[0].cancels).toBeGreaterThanOrEqual(1);
  expect(state.activeStreams).toBe(0);
});

for (const [failure, options] of [
  ["HTTP failure", { status: 404 }],
  ["browser decode failure", { body: "decode" }],
]) {
  test(`${failure} advances to the alternate source without a retry click`, async ({ page }) => {
    await openArticle(page, `<img src="${PRIMARY}" srcset="${FALLBACK} 2x" alt="Candidate fallback">`);
    await respond(page, PRIMARY, options);
    await respond(page, FALLBACK);
    await decodedImage(page);
    const state = await snapshot(page);
    expect(state.requests.map(({ source }) => source)).toEqual([PRIMARY, FALLBACK]);
    if (failure === "browser decode failure") {
      expect(state.createdUrls).toHaveLength(2);
      expect(state.revokedUrls).toEqual([state.createdUrls[0]]);
      expect(state.activeObjectUrls).toEqual([state.createdUrls[1]]);
    }
  });
}

test("a transparent data GIF placeholder displays the real srcset candidate", async ({ page }) => {
  await openArticle(page, `<img src="${TRANSPARENT_GIF}" srcset="${FALLBACK} 2x" alt="Lazy source placeholder">`);
  await respond(page, FALLBACK);
  const image = await decodedImage(page);
  expect(await image.getAttribute("src")).toMatch(/^blob:/);
  expect((await snapshot(page)).requests.map(({ source }) => source)).toEqual([FALLBACK]);
});

test("picture source candidates render when img has no src", async ({ page }) => {
  await openArticle(page, `<picture><source media="(min-width: 1px)" type="image/png" srcset="${SECONDARY} 1x, ${FALLBACK} 2x"><img alt="Picture source only"></picture>`);
  await respond(page, FALLBACK);
  await decodedImage(page);
  expect((await snapshot(page)).requests.map(({ source }) => source)).toEqual([FALLBACK]);
});

test("data-srcset candidates render through the production parser and image Hook", async ({ page }) => {
  await openArticle(page, `<img data-srcset="${SECONDARY} 1x, ${FALLBACK} 2x" alt="Lazy srcset only">`);
  await respond(page, FALLBACK);
  await decodedImage(page);
  expect((await snapshot(page)).requests.map(({ source }) => source)).toEqual([FALLBACK]);
});

test("real PNG bytes decode when Content-Type is application/octet-stream", async ({ page }) => {
  await openArticle(page, `<img src="${PRIMARY}" alt="Generic MIME PNG">`);
  await respond(page, PRIMARY, { type: "application/octet-stream" });
  await decodedImage(page);
  expect((await snapshot(page)).requests[0].state).toBe("completed");
});

for (const type of ["text/html", "application/octet-stream"]) {
  test(`${type} HTML stays failed and the real retry button recovers after the source returns a PNG`, async ({ page }) => {
    await openArticle(page, `<img src="${PRIMARY}" alt="Retry source">`);
    await respond(page, PRIMARY, { type, body: "html" });
    const retry = page.getByRole("button", { name: "重试图片" });
    await expectAction(retry);
    await expect(page.getByTestId("article-body").locator("img")).toHaveCount(0);
    await retry.click();
    await respond(page, PRIMARY, { type: "application/octet-stream" });
    await decodedImage(page);
    expect(await page.evaluate((source) => window.mediaCompatFixture.requestCount(source), PRIMARY)).toBe(2);
  });
}

test("unmount during a decoded failure fallback cancels native reads and releases the invalid Blob", async ({ page }) => {
  await openArticle(page, `<img src="${PRIMARY}" srcset="${FALLBACK} 2x" alt="Cancelled fallback">`);
  await respond(page, PRIMARY, { body: "decode" });
  await respond(page, FALLBACK, { hold: true });
  await expect.poll(async () => (await snapshot(page)).waitingReads).toBe(1);
  await page.evaluate(() => window.mediaCompatFixture.unmountArticle());
  await expect(page.getByTestId("media-compat-surface")).toHaveAttribute("data-mounted", "false");
  await expect.poll(async () => {
    const state = await snapshot(page);
    return [state.activeStreams, state.waitingReads, state.activeObjectUrls.length];
  }).toEqual([0, 0, 0]);
  const state = await snapshot(page);
  expect(state.requests[1]).toMatchObject({ source: FALLBACK, state: "cancelled", aborted: true });
  expect(state.requests[1].cancels).toBeGreaterThanOrEqual(1);
  expect(state.revokedUrls).toEqual(state.createdUrls);
});

test("a successful fallback releases its idle Blob after unmount and cache expiry", async ({ page }) => {
  await page.clock.install();
  await openArticle(page, `<img src="${PRIMARY}" srcset="${FALLBACK} 2x" alt="Released fallback">`);
  await respond(page, PRIMARY, { type: "text/html", body: "html" });
  await respond(page, FALLBACK);
  await decodedImage(page);
  const loaded = await snapshot(page);
  expect(loaded.activeObjectUrls).toHaveLength(1);
  await page.evaluate(() => window.mediaCompatFixture.unmountArticle());
  await expect(page.getByTestId("media-compat-surface")).toHaveAttribute("data-mounted", "false");
  await page.clock.fastForward(31_000);
  await expect.poll(async () => (await snapshot(page)).activeObjectUrls).toEqual([]);
  const released = await snapshot(page);
  expect(released.activeStreams).toBe(0);
  expect(released.revokedUrls).toEqual(released.createdUrls);
});

test("a server archive PNG is used before srcset origin media and opens no direct origin request", async ({ page }) => {
  await openArticle(page, `<img src="/media/v1/store/fixture-origin/sig" srcset="${ORIGIN} 2x" alt="Cached archive">`);
  await respond(page, SERVER_ARCHIVE);
  await decodedImage(page);
  expect(await page.evaluate((source) => window.mediaCompatFixture.requestCount(source), SERVER_ARCHIVE)).toBe(1);
  expect(await page.evaluate((source) => window.mediaCompatFixture.requestCount(source), ORIGIN)).toBe(0);
  expect((await snapshot(page)).requests.map(({ source }) => source)).toEqual([SERVER_ARCHIVE]);
});

test("the origin candidate is opened after the server archive fails", async ({ page }) => {
  await openArticle(page, `<img src="/media/v1/store/fixture-origin/sig" srcset="${ORIGIN} 2x" alt="Archive fallback">`);
  await pending(page, SERVER_ARCHIVE);
  expect(await page.evaluate((source) => window.mediaCompatFixture.requestCount(source), ORIGIN)).toBe(0);
  await respond(page, SERVER_ARCHIVE, { status: 404 });
  await respond(page, ORIGIN);
  await decodedImage(page);
  expect((await snapshot(page)).requests.map(({ source }) => source)).toEqual([SERVER_ARCHIVE, ORIGIN]);
});

test("two mounted images share each pending candidate and the successfully decoded Blob", async ({ page }) => {
  await openArticle(page, `<img src="${PRIMARY}" srcset="${FALLBACK} 2x" alt="Shared first"><img src="${PRIMARY}" srcset="${FALLBACK} 2x" alt="Shared second">`);
  await respond(page, PRIMARY, { type: "text/html", body: "html" });
  await respond(page, FALLBACK);
  const images = await decodedImage(page, 2);
  const state = await snapshot(page);
  expect(state.requests.map(({ source }) => source)).toEqual([PRIMARY, FALLBACK]);
  expect(state.createdUrls).toHaveLength(1);
  expect(state.activeObjectUrls).toEqual(state.createdUrls);
  expect(await images.evaluateAll((elements) => elements.map((element) => element.src))).toEqual([state.createdUrls[0], state.createdUrls[0]]);
});

test("account media cleanup cancels a pending stream and does not start the fallback candidate", async ({ page }) => {
  await openArticle(page, `<img src="${PRIMARY}" srcset="${FALLBACK} 2x" alt="Account cleanup">`);
  await respond(page, PRIMARY, { hold: true });
  await expect.poll(async () => (await snapshot(page)).waitingReads).toBe(1);
  await page.evaluate(() => window.mediaCompatFixture.clearSessionMedia());
  await expect(page.getByTestId("article-body").getByRole("status")).toContainText("取消");
  await expect.poll(async () => {
    const state = await snapshot(page);
    return [state.activeStreams, state.waitingReads, state.activeObjectUrls.length];
  }).toEqual([0, 0, 0]);
  const state = await snapshot(page);
  expect(state.requests).toHaveLength(1);
  expect(state.requests[0]).toMatchObject({ source: PRIMARY, state: "cancelled", aborted: true });
  expect(state.requests[0].cancels).toBeGreaterThanOrEqual(1);
});

function sourcePage(media, head = "", closing = "") {
  const text = "正文讨论图像传输、资源寻址与浏览器解码过程，并保留读者需要的完整上下文。".repeat(8);
  return `<!doctype html><html lang="zh"><head><title>Image compatibility article</title>${head}</head><body><article><h1>Image compatibility article</h1><p>${text}</p>${media}<h2>Article context</h2><p>${text}${closing}</p></article></body></html>`;
}

test("redirect and relative base href survive full text selection and resolve both image and link", async ({ page }) => {
  await openFixture(page);
  const url = "https://news.example.invalid/old/story";
  const finalUrl = "https://news.example.invalid/new/article/";
  const resourceBase = "https://news.example.invalid/new/assets/";
  const source = `${resourceBase}images/pixel.png`;
  const html = sourcePage('<img src="images/pixel.png" alt="Redirected image">', '<base href="../assets/">', '<a href="../related/story?from=media#section">Related reading</a>');
  const result = await page.evaluate(async (options) => {
    const document = await window.mediaCompatFixture.fetchWebDocument(options);
    const fullText = await window.mediaCompatFixture.loadBestFullText({
      article: { id: 901, url: options.url },
      api: { async fetchEntryContent() { throw new Error("Fixture Miniflux full text unavailable"); } },
      fetchSource: async () => document,
    });
    window.mediaCompatFixture.renderArticle(fullText.content, fullText.baseUrl);
    return { documentUrl: document.url, documentBase: document.baseUrl, source: fullText.source, baseUrl: fullText.baseUrl };
  }, { html, url, finalUrl });
  expect(result.documentUrl).toBe(finalUrl);
  expect(result.documentBase).toBe(resourceBase);
  expect(result.source).toMatch(/^defuddle/);
  expect(result.baseUrl).toBe(resourceBase);
  await respond(page, source);
  await decodedImage(page);
  await expect(page.getByRole("link", { name: "Related reading" })).toHaveAttribute("href", "https://news.example.invalid/new/related/story?from=media#section");
  expect((await snapshot(page)).requests.map(({ source }) => source)).toEqual([source]);
});

test("real Defuddle extraction retains lazy srcset and picture alternate candidates", async ({ page }) => {
  await openFixture(page);
  const url = "https://media.example.invalid/articles/fulltext";
  const html = sourcePage(`<figure><picture><source srcset="${SECONDARY} 1x"><img data-lazy-srcset="${FALLBACK} 2x" alt="Lazy picture full text"></picture><figcaption>Lazy picture caption</figcaption></figure>`);
  const result = await page.evaluate(async (input) => {
    const extracted = await window.mediaCompatFixture.extractWithDefuddle(input);
    window.mediaCompatFixture.renderArticle(extracted.content, extracted.metadata.baseUrl);
    return { baseUrl: extracted.metadata.baseUrl, content: extracted.content };
  }, { html, url, baseUrl: url });
  expect(result.baseUrl).toBe(url);
  await respond(page, FALLBACK, { type: "text/html", body: "html" });
  await respond(page, SECONDARY);
  const image = await decodedImage(page);
  await expect(image).toHaveAttribute("alt", "Lazy picture full text");
  expect((await snapshot(page)).requests.map(({ source }) => source)).toEqual([FALLBACK, SECONDARY]);
});

test("DW lazy image templates survive real extraction and keep image alt and caption", async ({ page }) => {
  await openFixture(page);
  const url = "https://www.dw.com/zh/fixture-article";
  const source = "https://static.dw.com/image/79414331_906.jpg";
  const html = sourcePage('<figure><img data-format="MASTER_LANDSCAPE" data-id="79414331" data-url="https://static.dw.com/image/79414331_${formatId}.jpg" alt="DW supercomputer image" style="padding-bottom:56.25%;height:0;max-height:0"><figcaption>DW supercomputer caption</figcaption></figure>');
  const extracted = await page.evaluate(async (input) => {
    const result = await window.mediaCompatFixture.extractWithDefuddle(input);
    window.mediaCompatFixture.renderArticle(result.content, result.metadata.baseUrl);
    return { content: result.content, metadata: result.metadata };
  }, { html, url, baseUrl: url });
  expect(extracted.content).toContain("79414331_906.jpg");
  await respond(page, source);
  const image = await decodedImage(page);
  await expect(image).toHaveAttribute("alt", "DW supercomputer image");
  await expect(page.getByText("DW supercomputer caption", { exact: true })).toBeVisible();
  expect((await snapshot(page)).requests.map(({ source }) => source)).toEqual([source]);
});

test("real Defuddle extraction retains both captioned images and the original diagram link", async ({ page }) => {
  await openFixture(page);
  const url = "https://media.example.invalid/articles/fulltext";
  const diagramUrl = `${url}/diagram`;
  const html = sourcePage(`
    <figure>
      <div>
        <img src="${SECONDARY}" width="800" height="530">
        <a href="${diagramUrl}"><img src="${FALLBACK}" alt="Labeled diagram" width="800" height="530"></a>
      </div>
      <figcaption>Captioned diagram collection</figcaption>
    </figure>
  `);
  const figure = await page.evaluate(async ({ html, url }) => {
    const extracted = await window.mediaCompatFixture.extractWithDefuddle({ html, url });
    const document = new DOMParser().parseFromString(extracted.content, "text/html");
    return {
      caption: document.querySelector("figure figcaption")?.textContent,
      images: Array.from(document.querySelectorAll("figure img"), (image) => ({
        source: image.getAttribute("src"),
        alt: image.getAttribute("alt"),
        link: image.closest("a")?.getAttribute("href") ?? null,
      })),
    };
  }, { html, url });
  expect(figure).toEqual({
    caption: "Captioned diagram collection",
    images: [
      { source: SECONDARY, alt: null, link: null },
      { source: FALLBACK, alt: "Labeled diagram", link: diagramUrl },
    ],
  });
});

test("a video loads its poster before playback and keeps the same stage on play and close", async ({ page }) => {
  await openArticle(page, `<p>视频前的正文。</p><video src="${MP4}" poster="${PRIMARY}"></video><p>视频后的正文。</p>`);
  await respond(page, PRIMARY);
  const poster = page.locator(".article-video-poster");
  await expect.poll(() => poster.evaluate((image) => [image.complete, image.naturalWidth])).toEqual([true, 8]);
  await expect(page.getByRole("button", { name: "播放视频", exact: true })).toBeVisible();
  expect((await snapshot(page)).requests.map(({ source }) => source)).toEqual([PRIMARY]);
  const before = await page.locator(".article-video-stage").boundingBox();
  const play = page.getByRole("button", { name: "播放视频", exact: true });
  await play.focus();
  await page.keyboard.press("Enter");
  await respond(page, MP4, { type: "video/mp4", base64: streamingFixture.mp4 });
  const video = page.locator("video");
  await expect.poll(() => video.evaluate((element) => element.currentTime)).toBeGreaterThan(.1);
  await expect(video).toHaveAttribute("poster", /^blob:/);
  expect((await page.locator(".article-video-stage").boundingBox()).height).toBeCloseTo(before.height, 1);
  await page.getByRole("button", { name: "关闭媒体", exact: true }).click();
  await expect(video).toHaveCount(0);
  await expect(play).toBeVisible();
  expect((await page.locator(".article-video-stage").boundingBox()).height).toBeCloseTo(before.height, 1);
  expect((await snapshot(page)).activeObjectUrls).toHaveLength(1);
});

test("a failed video poster advances to a lazy poster without fetching the movie", async ({ page }) => {
  await openArticle(page, `<video src="${MP4}" poster="${PRIMARY}" data-poster="${FALLBACK}"></video>`);
  await respond(page, PRIMARY, { type: "text/html", body: "html" });
  await respond(page, FALLBACK);
  await expect.poll(() => page.locator(".article-video-poster").evaluate((image) => image.naturalWidth)).toBe(8);
  expect((await snapshot(page)).requests.map(({ source }) => source)).toEqual([PRIMARY, FALLBACK]);
  await expect(page.getByRole("button", { name: "播放视频", exact: true })).toBeEnabled();
});

test("an undecodable video poster keeps the play control and still plays the movie", async ({ page }) => {
  await openArticle(page, `<video src="${MP4}" poster="${PRIMARY}"></video>`);
  await respond(page, PRIMARY, { body: "decode" });
  await expect(page.locator(".article-video-poster")).toHaveCount(0);
  await page.getByRole("button", { name: "播放视频", exact: true }).click();
  await respond(page, MP4, { type: "video/mp4", base64: streamingFixture.mp4 });
  await expect.poll(() => page.locator("video").evaluate((element) => element.videoWidth)).toBe(64);
});

test("video links can be copied or shared without starting a media download", async ({ page }) => {
  await openArticle(page, `<video src="${MP4}"></video>`);
  await expectAction(page.getByRole("button", { name: "复制链接", exact: true }));
  await expectAction(page.getByRole("button", { name: "分享链接", exact: true }));
  await page.evaluate(() => {
    window.mediaActions = [];
    window.ToolBox.clipboard = { async writeText(link) { window.mediaActions.push(["copy", link]); } };
    window.ToolBox.share = { async text(link) { window.mediaActions.push(["share", link]); } };
  });
  await page.getByRole("button", { name: "复制链接", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("链接已复制。");
  await page.getByRole("button", { name: "分享链接", exact: true }).click();
  expect(await page.evaluate(() => window.mediaActions)).toEqual([["copy", MP4], ["share", MP4]]);
  expect((await snapshot(page)).requests).toHaveLength(0);
  await expect(page.locator("video")).toHaveCount(0);
});

test("a directly playable video can be downloaded through the file picker", async ({ page }) => {
  await openArticle(page, `<p>视频前的正文。</p><video src="${MP4}"></video><p>视频后的正文。</p>`);
  await page.evaluate(() => {
    window.savedFiles = [];
    window.ToolBox.files = {
      async save(name, mime, bytes) {
        window.savedFiles.push({ name, mime, size: bytes.length, typed: bytes instanceof Uint8Array });
        return { token: "saved" };
      },
    };
  });
  const download = page.getByRole("button", { name: "下载视频", exact: true });
  await expect(download).toBeVisible();
  await download.click();
  await expect(page.getByRole("button", { name: "下载中…", exact: true })).toBeDisabled();
  await respond(page, MP4, { type: "video/mp4", base64: streamingFixture.mp4 });
  await expect(page.locator(".article-video-card .article-video-status")).toHaveText("视频已保存。");
  expect(await page.evaluate(() => window.savedFiles)).toEqual([
    { name: "movie.mp4", mime: "video/mp4", size: atob(streamingFixture.mp4).length, typed: true },
  ]);
  await expect(download).toBeEnabled();
});

test("a lazily embedded YouTube video still opens inside the article", async ({ page }) => {
  await openFixture(page);
  await page.evaluate(() => {
    window.opened = [];
    window.ToolBox.browser = {
      async open(url) { window.opened.push(url); },
      async openEmbedded(url, element) {
        window.opened.push(url);
        return { id: "lazy-youtube", closed: Promise.resolve(), async close() {} };
      },
    };
  });
  const id = "c2w8iDQNxLs";
  await page.evaluate((value) => window.mediaCompatFixture.renderArticle(
    `<p>视频前的正文。</p><figure><div class="rll-youtube-player" data-src="https://www.youtube.com/embed/${value}?feature=oembed" data-id="${value}"></div></figure><p>视频后的正文。</p>`,
  ), id);
  await expect(page.getByRole("button", { name: "播放视频", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "下载视频", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "播放视频", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.opened)).toEqual([`https://www.youtube.com/embed/${id}`]);
});

test("an unsupported provider keeps its explicit browser playback fallback", async ({ page }) => {
  const embed = "https://player.example.invalid/embed/fixture";
  await openArticle(page, `<iframe src="${embed}"></iframe>`);
  await page.evaluate(() => {
    window.opened = [];
    window.ToolBox.browser = { async open(link) { window.opened.push(link); } };
  });
  await page.getByRole("button", { name: "在浏览器中播放视频", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.opened)).toEqual([embed]);
  expect((await snapshot(page)).requests).toHaveLength(0);
});

test("YouTube starts inside its article stage only after tapping play and closes in place", async ({ page }) => {
  await openYouTubeArticle(page);
  expect(await embeddedState(page)).toEqual([]);
  const stage = page.locator(".article-video-stage");
  const before = await stage.boundingBox();
  await page.getByRole("button", { name: "播放视频", exact: true }).click();
  await expect(page.getByRole("group", { name: "YouTube 视频播放器" })).toBeVisible();
  await expect.poll(async () => (await embeddedState(page)).length).toBe(1);
  const [player] = await embeddedState(page);
  expect(player.url).toBe(YOUTUBE);
  expect(player.connected).toBe(true);
  expect(player.initialBounds.width).toBeCloseTo(before.width, 1);
  expect(player.initialBounds.height).toBeCloseTo(before.height, 1);
  expect(await page.evaluate(() => window.opened)).toEqual([]);
  expect((await snapshot(page)).requests).toHaveLength(0);
  await page.getByRole("button", { name: "关闭媒体", exact: true }).click();
  await expect(page.getByRole("group", { name: "YouTube 视频播放器" })).toHaveCount(0);
  await expect.poll(async () => (await embeddedState(page))[0].closed).toBe(true);
  await expect(page.getByRole("button", { name: "播放视频", exact: true })).toBeVisible();
  expect((await stage.boundingBox()).height).toBeCloseTo(before.height, 1);
  await page.getByRole("button", { name: "播放视频", exact: true }).click();
  await expect.poll(async () => (await embeddedState(page)).length).toBe(2);
});

test("production SDK measures the real article anchor, clips scrolling and hides behind a DOM dialog", async ({ page }, testInfo) => {
  await openFixture(page);
  await page.evaluate((source) => {
    window.inlinePlayerRpc = [];
    window.inlinePlayerTestBridge = {
      postMessage(encoded) {
        const request = JSON.parse(encoded);
        window.inlinePlayerRpc.push(request);
        const result = request.method === "ready"
          ? { runtimeState: { generation: 1, revision: 1, foreground: true, closing: false } }
          : request.method === "browser.openEmbedded"
            ? { id: `embedded-${crypto.randomUUID().replaceAll("-", "")}` }
            : {};
        queueMicrotask(() => window.inlinePlayerTestBridge.onmessage({ data: JSON.stringify({ id: request.id, ok: true, result }) }));
      },
    };
    // Run the production SDK unchanged except for its normal host substitutions.
    // The native boundary returns session IDs only: it does not draw a fake video.
    delete window.ToolBox;
    (0, eval)(source);
  }, productionRuntimeSdk);
  await page.evaluate((url) => window.mediaCompatFixture.renderArticle(`<p>视频前的正文。</p><iframe src="${url}"></iframe><p>视频后的正文。</p>`), YOUTUBE);
  await expect(page.getByRole("button", { name: "播放视频", exact: true })).toBeVisible();
  const stage = await page.locator(".article-video-stage").boundingBox();
  await page.getByRole("button", { name: "播放视频", exact: true }).click();
  await expect(page.getByRole("group", { name: "YouTube 视频播放器" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.inlinePlayerRpc.filter(({ method }) => method === "browser.openEmbedded").length)).toBe(1);
  const opened = await page.evaluate(() => window.inlinePlayerRpc.find(({ method }) => method === "browser.openEmbedded").params);
  expect(opened.url).toBe(YOUTUBE);
  expect(opened.width).toBeCloseTo(stage.width, 1);
  expect(opened.height).toBeCloseTo(stage.height, 1);
  expect(opened.clipTop + opened.clipBottom).toBeLessThan(opened.height);
  expect(opened.clipLeft + opened.clipRight).toBeLessThan(opened.width);
  expect(await page.evaluate(() => window.inlinePlayerRpc.some(({ method }) => method === "browser.open"))).toBe(false);

  // Clip and scroll the existing portal container without moving React-owned DOM.
  await page.evaluate(() => {
    const container = document.querySelector(".article-video-card").parentElement;
    Object.assign(container.style, { height: "140px", overflowY: "auto" });
    container.scrollTop = 40;
  });
  const latestUpdate = () => page.evaluate(() => window.inlinePlayerRpc.filter(({ method }) => method === "browser.updateEmbedded").at(-1)?.params);
  await expect.poll(async () => {
    const update = await latestUpdate();
    return Boolean(update && update.clipTop > 0 && update.clipBottom > 0 && update.clipTop + update.clipBottom < update.height);
  }).toBe(true);
  const clipped = await latestUpdate();
  expect(clipped.y).not.toBe(opened.y);

  await page.evaluate(() => {
    const dialog = document.createElement("dialog");
    dialog.id = "inline-player-test-dialog";
    dialog.textContent = "测试对话框";
    Object.assign(dialog.style, { position: "fixed", inset: "0", width: "100vw", height: "100vh", maxWidth: "none", maxHeight: "none", margin: "0", padding: "0", border: "0" });
    document.body.append(dialog);
    dialog.showModal();
  });
  await expect.poll(async () => {
    const update = await latestUpdate();
    return Boolean(update && update.clipTop === update.height);
  }).toBe(true);
  await page.evaluate(() => document.getElementById("inline-player-test-dialog").remove());
  await expect.poll(async () => {
    const update = await latestUpdate();
    return Boolean(update && update.clipTop + update.clipBottom < update.height);
  }).toBe(true);

  await page.evaluate(() => window.mediaCompatFixture.unmountArticle());
  await expect.poll(() => page.evaluate(() => window.inlinePlayerRpc.filter(({ method }) => method === "browser.closeEmbedded").length)).toBe(1);
  await expect(page.getByRole("group", { name: "YouTube 视频播放器" })).toHaveCount(0);
  await testInfo.attach("inline-player-dom-rpc", {
    body: JSON.stringify(await page.evaluate(() => window.inlinePlayerRpc.filter(({ method }) => method.startsWith("browser.")))),
    contentType: "application/json",
  });
});

test("an older host explains inline playback support and opens a normal watch page only on request", async ({ page }) => {
  await openYouTubeArticle(page, { native: false, source: `${YOUTUBE}?start=90` });
  await expect(page.getByText("更新 ToolBox 后可在正文播放", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "播放视频", exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => window.opened)).toEqual([]);
  await page.getByRole("button", { name: "在浏览器中观看", exact: true }).click();
  expect(await page.evaluate(() => window.opened)).toEqual(["https://www.youtube.com/watch?v=y8-kOYgmNdA&t=90s"]);
});

test("YouTube loading failure leaves retry and manual watch fallback without navigating automatically", async ({ page }) => {
  await openYouTubeArticle(page, { failure: "NETWORK_UNAVAILABLE" });
  await page.getByRole("button", { name: "播放视频", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("播放器加载失败，请重试，或在浏览器中观看。");
  await expect(page.getByRole("button", { name: "播放视频", exact: true })).toBeEnabled();
  await expect(page.getByRole("button", { name: "在浏览器中观看", exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.opened)).toEqual([]);
});

test("cancelling a pending inline player closes its late handle instead of reviving it", async ({ page }) => {
  await openYouTubeArticle(page, { delayed: true });
  await page.getByRole("button", { name: "播放视频", exact: true }).click();
  await expect.poll(async () => (await embeddedState(page)).length).toBe(1);
  await page.getByRole("button", { name: "取消加载", exact: true }).click();
  await expect.poll(async () => (await embeddedState(page))[0].aborted).toBe(true);
  await page.evaluate(() => window.embeddedPlayers[0].resolve());
  await expect.poll(async () => (await embeddedState(page))[0].closed).toBe(true);
  await expect(page.getByRole("group", { name: "YouTube 视频播放器" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "播放视频", exact: true })).toBeVisible();
});

test("article playback context stops cached portals and requires another tap after returning", async ({ page }) => {
  await openYouTubeArticle(page);
  await page.getByRole("button", { name: "播放视频", exact: true }).click();
  await expect.poll(async () => (await embeddedState(page)).length).toBe(1);
  await page.evaluate(() => window.mediaCompatFixture.setPlaybackAllowed(false));
  await expect.poll(async () => (await embeddedState(page))[0].closed).toBe(true);
  await expect(page.getByRole("button", { name: "播放视频", exact: true })).toBeDisabled();
  await page.evaluate(() => window.mediaCompatFixture.setPlaybackAllowed(true));
  await expect(page.getByRole("button", { name: "播放视频", exact: true })).toBeEnabled();
  expect((await embeddedState(page)).length).toBe(1);
  await expect(page.getByRole("group", { name: "YouTube 视频播放器" })).toHaveCount(0);
});

test("switching articles and a host-initiated close both release the inline player", async ({ page }) => {
  await openYouTubeArticle(page);
  await page.getByRole("button", { name: "播放视频", exact: true }).click();
  await expect.poll(async () => (await embeddedState(page)).length).toBe(1);
  await page.evaluate(() => window.embeddedPlayers[0].close());
  await expect(page.getByRole("button", { name: "播放视频", exact: true })).toBeVisible();
  await expect(page.getByRole("group", { name: "YouTube 视频播放器" })).toHaveCount(0);
  await page.getByRole("button", { name: "播放视频", exact: true }).click();
  await expect.poll(async () => (await embeddedState(page)).length).toBe(2);
  await page.evaluate(() => window.mediaCompatFixture.renderArticle("<p>下一篇文章</p>"));
  await expect.poll(async () => (await embeddedState(page))[1].closed).toBe(true);
  await expect(page.getByText("下一篇文章", { exact: true })).toBeVisible();
});

test("hiding the document closes its YouTube session without resuming on visibility", async ({ page }) => {
  await openYouTubeArticle(page);
  await page.getByRole("button", { name: "播放视频", exact: true }).click();
  await expect.poll(async () => (await embeddedState(page)).length).toBe(1);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(async () => (await embeddedState(page))[0].closed).toBe(true);
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.getByRole("button", { name: "播放视频", exact: true })).toBeVisible();
  expect((await embeddedState(page)).length).toBe(1);
});

for (const width of [320, 900]) test(`the video card fits a ${width}px reader without a poster`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  await openArticle(page, `<video src="${MP4}"></video>`);
  const play = page.getByRole("button", { name: "播放视频", exact: true });
  await expect(play).toBeVisible();
  const stage = await page.locator(".article-video-stage").boundingBox();
  expect(stage.width / stage.height).toBeCloseTo(16 / 9, 1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  await expect(page.getByRole("button", { name: "下载视频", exact: true })).toBeInViewport();
  await expect(page.getByRole("button", { name: "复制链接", exact: true })).toBeInViewport();
  await expect(page.getByRole("button", { name: "分享链接", exact: true })).toBeInViewport();
  await play.click();
  await respond(page, MP4, { type: "video/mp4", base64: streamingFixture.mp4 });
  await expect(page.getByRole("button", { name: "全屏播放" })).toBeVisible();
  const actions = await page.locator(".article-video-actions > button").evaluateAll((buttons) => buttons.map((button) => {
    const box = button.getBoundingClientRect();
    return { row: Math.round(box.top), width: Math.round(box.width), height: Math.round(box.height) };
  }));
  expect(actions).toHaveLength(5);
  expect(new Set(actions.map((button) => button.row)).size).toBe(1);
  expect(actions.every((button) => button.width >= 44 && button.height >= 44)).toBe(true);
});

test("HLS video starts from the first segment while later segments remain undownloaded", async ({ page }) => {
  await openArticle(page, `<video controls><source src="${HLS}" type="application/x-mpegurl"><source src="${MP4}" type="video/mp4"></video>`);
  await page.getByRole("button", { name: "播放视频", exact: true }).click();
  await respond(page, HLS, { type: "application/x-mpegurl", text: streamingFixture.playlist });
  const first = new URL("part0.ts", HLS).href;
  await respond(page, first, { type: "video/mp2t", base64: streamingFixture.segments["part0.ts"] });
  const video = page.getByTestId("article-body").locator("video");
  await expect.poll(() => video.evaluate((element) => [element.readyState >= 2, element.videoWidth, element.videoHeight])).toEqual([true, 64, 36]);
  await video.evaluate((element) => element.play());
  await expect.poll(() => video.evaluate((element) => element.currentTime)).toBeGreaterThan(.25);
  expect(await page.evaluate((value) => window.mediaCompatFixture.requestCount(value), MP4)).toBe(0);
  expect(await page.evaluate((value) => window.mediaCompatFixture.requestCount(value), new URL("part3.ts", HLS).href)).toBe(0);
  await pending(page, new URL("part1.ts", HLS).href);
  await page.getByRole("button", { name: "全屏播放" }).click();
  await expect(page.locator(".article-video-stage[popover]")).toBeVisible();
  await expect(video).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator(".article-video-stage[popover]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "全屏播放" })).toBeFocused();
  await expect(video).toBeVisible();
  await page.getByRole("button", { name: "关闭媒体", exact: true }).click();
  await expect.poll(async () => { const state = await snapshot(page); return [state.activeStreams, state.activeObjectUrls.length]; }).toEqual([0, 0]);
});

test("closing an HLS player aborts its pending manifest without starting MP4 fallback", async ({ page }) => {
  await openArticle(page, `<video><source src="${HLS}" type="application/vnd.apple.mpegurl"><source src="${MP4}" type="video/mp4"></video>`);
  await page.getByRole("button", { name: "播放视频", exact: true }).click();
  await pending(page, HLS);
  await page.getByRole("button", { name: "取消加载", exact: true }).click();
  await expect.poll(async () => (await snapshot(page)).activeStreams).toBe(0);
  expect(await page.evaluate((value) => window.mediaCompatFixture.requestCount(value), MP4)).toBe(0);
  await expect(page.getByTestId("article-body").locator("video")).toHaveCount(0);
});

test("a rejected HLS playlist falls back to a decoded MP4 source", async ({ page }) => {
  await openArticle(page, `<video><source src="${HLS}" type="application/x-mpegurl"><source src="${MP4}" type="video/mp4"></video>`);
  await page.getByRole("button", { name: "播放视频", exact: true }).click();
  await respond(page, HLS, { type: "text/html", body: "html" });
  await respond(page, MP4, { type: "video/mp4", base64: streamingFixture.mp4 });
  const video = page.getByTestId("article-body").locator("video");
  await expect.poll(() => video.evaluate((element) => [element.readyState >= 2, element.videoWidth, element.videoHeight])).toEqual([true, 64, 36]);
  await expect(page.getByRole("button", { name: "关闭媒体", exact: true })).toBeVisible();
});

test("direct video decode errors advance to the next MP4 candidate and release the failed Blob", async ({ page }) => {
  await openArticle(page, `<video><source src="${PRIMARY}" type="video/mp4"><source src="${MP4}" type="video/mp4"></video>`);
  await page.getByRole("button", { name: "播放视频", exact: true }).click();
  await respond(page, PRIMARY, { type: "video/mp4", body: "invalid" });
  await respond(page, MP4, { type: "video/mp4", base64: streamingFixture.mp4 });
  const video = page.getByTestId("article-body").locator("video");
  await expect.poll(() => video.evaluate((element) => element.videoWidth)).toBe(64);
  const state = await snapshot(page);
  expect(state.createdUrls).toHaveLength(2);
  expect(state.revokedUrls).toContain(state.createdUrls[0]);
});

test("cancelling a direct media download releases its native stream before body completion", async ({ page }) => {
  await openArticle(page, `<video src="${MP4}"></video>`);
  await page.getByRole("button", { name: "播放视频", exact: true }).click();
  await respond(page, MP4, { type: "video/mp4", base64: streamingFixture.mp4, holdAfterFirst: true });
  await expect(page.getByRole("status")).toContainText("已下载");
  await page.getByRole("button", { name: "取消加载", exact: true }).click();
  await expect.poll(async () => { const state = await snapshot(page); return [state.activeStreams, state.waitingReads, state.activeObjectUrls.length]; }).toEqual([0, 0, 0]);
});

test("list covers use server-first candidates and recover from an HTML response", async ({ page }) => {
  await openFixture(page);
  await page.evaluate((article) => window.mediaCompatFixture.renderCover(article), { url: "https://www.dw.com/zh/story", content: `<img src="${SERVER_ARCHIVE}" srcset="${FALLBACK} 1200w">` });
  await respond(page, SERVER_ARCHIVE, { type: "text/html", body: "html" });
  await respond(page, FALLBACK);
  const image = page.getByTestId("list-cover").locator("img");
  await expect.poll(() => image.evaluate((element) => [element.complete, element.naturalWidth, element.naturalHeight])).toEqual([true, 8, 4]);
  expect((await snapshot(page)).requests.map(({ source }) => source)).toEqual([SERVER_ARCHIVE, FALLBACK]);
  await expect(page.getByRole("button", { name: "重试图片", exact: true })).toHaveCount(0);
});

for (const { kind, type, bytes } of [
  { kind: "video", type: "video/mp4", bytes: streamingFixture.mp4 },
  { kind: "audio", type: "audio/mpeg", bytes: streamingFixture.mp3 },
]) test(`native ${kind} sessions use the media element's Range requests and release on close`, async ({ page }) => {
  const ranges = [];
  const body = Buffer.from(bytes, "base64");
  await page.route("**/.toolbox/media/*", async (route) => {
    const range = route.request().headers().range;
    ranges.push(range);
    const match = /^bytes=(\d+)-(\d*)$/.exec(range || "");
    const start = match ? Number(match[1]) : 0;
    const end = match?.[2] ? Math.min(Number(match[2]), body.length - 1) : body.length - 1;
    await route.fulfill({ status: match ? 206 : 200, headers: { "Content-Type": type, "Accept-Ranges": "bytes", "Content-Length": String(end - start + 1), ...(match ? { "Content-Range": `bytes ${start}-${end}/${body.length}` } : {}) }, body: body.subarray(start, end + 1) });
  });
  await openArticle(page, `<${kind} src="${MP4}"></${kind}>`);
  await page.evaluate(() => window.mediaCompatFixture.enableNativeMediaSessions());
  await page.getByRole("button", { name: kind === "audio" ? "加载音频" : "播放视频", exact: true }).click();
  const element = page.getByTestId("article-body").locator(kind);
  await expect.poll(() => element.evaluate((media) => media.readyState)).toBeGreaterThanOrEqual(2);
  await expect(element).toHaveAttribute("src", /\/\.toolbox\/media\/fixture-media-1$/);
  await element.evaluate((media) => { media.muted = true; media.currentTime = .5; return media.play(); });
  await expect.poll(() => element.evaluate((media) => media.currentTime)).toBeGreaterThan(.6);
  expect(ranges.some((value) => value?.startsWith("bytes="))).toBe(true);
  expect((await snapshot(page)).requests).toHaveLength(0);
  expect((await snapshot(page)).createdUrls).toHaveLength(0);
  await page.getByRole("button", { name: "关闭媒体", exact: true }).click();
  await expect.poll(async () => (await snapshot(page)).mediaSessions.filter((value) => !value.closed).length).toBe(0);
});

test("account media teardown closes an active native media session", async ({ page }) => {
  await page.route("**/.toolbox/media/*", (route) => route.fulfill({ status: 200, contentType: "video/mp4", body: Buffer.from(streamingFixture.mp4, "base64") }));
  await openArticle(page, `<video src="${MP4}"></video>`);
  await page.evaluate(() => window.mediaCompatFixture.enableNativeMediaSessions());
  await page.getByRole("button", { name: "播放视频", exact: true }).click();
  await expect.poll(async () => (await snapshot(page)).mediaSessions.length).toBe(1);
  await page.evaluate(() => window.mediaCompatFixture.clearSessionMedia());
  await expect.poll(async () => (await snapshot(page)).mediaSessions.filter((value) => !value.closed).length).toBe(0);
});

// On legacy hosts an accidental native fullscreen must not leave a dead overlay.
test("article video stays inline: no fullscreen entry, and a forced fullscreen is left", async ({ page }) => {
  await openArticle(page, `<video src="${MP4}"></video>`);
  await page.getByRole("button", { name: "播放视频", exact: true }).click();
  await respond(page, MP4, { type: "video/mp4", base64: streamingFixture.mp4 });
  const video = page.getByTestId("article-body").locator("video");
  await expect.poll(() => video.evaluate((element) => element.videoWidth)).toBe(64);
  expect(await video.evaluate((element) => ({
    list: element.getAttribute("controlslist"),
    pip: element.hasAttribute("disablepictureinpicture"),
    remote: element.hasAttribute("disableremoteplayback"),
  }))).toEqual({ list: "nofullscreen noremoteplayback nodownload", pip: true, remote: true });

  // Force fullscreen from a real gesture, as a native control or double tap would.
  await page.evaluate(() => {
    const button = document.createElement("button");
    button.textContent = "force fullscreen";
    button.onclick = () => document.querySelector("video").requestFullscreen().catch(() => {});
    document.querySelector("[data-testid='media-compat-surface']").prepend(button);
  });
  await page.getByRole("button", { name: "force fullscreen", exact: true }).click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true);
  await expect.poll(() => page.evaluate(() => {
    const blocked = [[0.5, 0.5], [0.15, 0.2], [0.85, 0.8]].filter(([fx, fy]) => {
      const hit = document.elementFromPoint(innerWidth * fx, innerHeight * fy);
      // Empty page areas hit <html>/<body>; anything else outside #root is a layer.
      return !hit || (hit !== document.body && hit !== document.documentElement && !document.getElementById("root").contains(hit));
    });
    return { blocked: blocked.length, inert: document.getElementById("root").inert, body: getComputedStyle(document.body).pointerEvents };
  })).toEqual({ blocked: 0, inert: false, body: "auto" });
  // A real tap on a reader control still works.
  await page.getByRole("button", { name: "关闭媒体", exact: true }).click();
  await expect(video).toHaveCount(0);
});

for (const mode of ["native", "embedded-host", "rejected", "legacy"]) {
  test("video fullscreen preserves the same player and scroll layout · " + mode, async ({ page }) => {
    await openArticle(page, `<video src="${MP4}"></video>`);
    await page.evaluate((mode) => {
      window.ToolBox.browser = { openEmbedded() {} };
      if (mode !== "embedded-host") window.ToolBox.runtime = { supportsFullscreen: mode !== "legacy" };
      if (mode === "rejected") Element.prototype.requestFullscreen = () => Promise.reject(new Error("rejected"));
    }, mode);
    await page.getByRole("button", { name: "播放视频", exact: true }).click();
    await respond(page, MP4, { type: "video/mp4", base64: streamingFixture.mp4 });
    const video = page.getByTestId("article-body").locator("video");
    await expect.poll(() => video.evaluate(el => el.videoWidth)).toBe(64);
    expect(await video.evaluate(el => el.controlsList.contains("nofullscreen"))).toBe(mode === "legacy");
    const before = await video.evaluate(el => {
      el.pause();
      window.fixturePlayer = el;
      return [el.currentSrc, el.currentTime, el.closest(".article-video-card").offsetHeight];
    });
    await page.getByRole("button", { name: "全屏播放" }).click();
    const stage = page.locator(".article-video-stage");
    const native = mode === "native" || mode === "embedded-host";
    await expect.poll(() => stage.evaluate(el => [el === document.fullscreenElement, el.matches(":popover-open"),
      el.offsetWidth === innerWidth && el.offsetHeight === innerHeight])).toEqual([native, !native, true]);
    if (!native) {
      await expect(video).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(page.getByRole("button", { name: "退出全屏" })).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(video).toBeFocused();
      // Chromium exposes multiple native video controls as a single video
      // element. They should remain keyboard-accessible before the exit button.
      for (const key of ["Tab", "Shift+Tab"]) {
        await page.keyboard.press(key);
        expect(await stage.evaluate(el => el.contains(document.activeElement))).toBe(true);
      }
    }
    if (mode === "legacy" || mode === "native") {
      expect(await page.evaluate(() => !window.dispatchEvent(new Event("toolboxback", { cancelable: true })))).toBe(true);
    } else {
      await page.getByRole("button", { name: "退出全屏" }).click();
    }
    await expect.poll(() => stage.evaluate(el => !document.fullscreenElement && !el.hasAttribute("popover"))).toBe(true);
    if (!native) {
      await expect(page.getByRole("button", { name: "全屏播放" })).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(page.getByRole("button", { name: "关闭媒体", exact: true })).toBeFocused();
    }
    expect(await video.evaluate(el => [el === window.fixturePlayer, el.currentSrc, el.currentTime,
      el.closest(".article-video-card").offsetHeight])).toEqual([true, ...before]);
    await page.getByRole("button", { name: "关闭媒体", exact: true }).click();
    await expect(video).toHaveCount(0);
  });
}

for (const action of ["switch article", "pause reader"]) {
  test("fallback fullscreen releases its focus boundary on " + action, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 760 });
    await openArticle(page, `<video src="${MP4}"></video>`);
    await page.getByRole("button", { name: "播放视频", exact: true }).click();
    await respond(page, MP4, { type: "video/mp4", base64: streamingFixture.mp4 });
    const video = page.getByTestId("article-body").locator("video");
    await expect.poll(() => video.evaluate(el => el.videoWidth)).toBe(64);
    await page.getByRole("button", { name: "全屏播放" }).click();
    await expect(video).toBeFocused();
    await page.setViewportSize({ width: 696, height: 840 });
    await expect.poll(() => video.evaluate(el => [el.clientWidth, el.clientHeight])).toEqual([696, 840]);
    if (action === "switch article") {
      await page.evaluate(() => window.mediaCompatFixture.renderArticle("<p>下一篇文章</p>"));
      await expect(page.getByText("下一篇文章", { exact: true })).toBeVisible();
    } else {
      await page.evaluate(() => window.mediaCompatFixture.setPlaybackAllowed(false));
      await expect(page.getByRole("button", { name: "播放视频", exact: true })).toBeDisabled();
      await page.evaluate(() => window.mediaCompatFixture.setPlaybackAllowed(true));
      await expect(page.getByRole("button", { name: "播放视频", exact: true })).toBeEnabled();
    }
    await expect(video).toHaveCount(0);
    await expect(page.locator(".article-video-stage[popover]")).toHaveCount(0);
    expect(await page.evaluate(() => window.dispatchEvent(new Event("toolboxback", { cancelable: true })))).toBe(true);
  });
}
