import test from "node:test";
import assert from "node:assert/strict";
import {
  telegramPostEmbedUrl, extractTelegramEmbed, telegramMediaIdentity, pickTelegramVideo,
} from "../src/reading/adapters/telegram.mjs";
import { createReadingPipeline } from "../src/reading/pipeline.mjs";
import { loadBestFullText } from "../src/reading/fulltext.mjs";
import { articleCandidateQuality, chooseBestArticleCandidate } from "../src/reading/analyze.mjs";

const EMBED_URL = "https://t.me/aigc1024/28910?embed=1&mode=tme";
const EMBED_HTML = `<!doctype html><html><head><title>Telegram: View @aigc1024</title><script src="https://telegram.org/js/telegram-widget.js?24"></script></head><body>
<div class="tgme_widget_message_wrap"><div class="tgme_widget_message" data-post="aigc1024/28910">
  <a class="tgme_widget_message_video_player blured js-message_video_player" href="https://t.me/aigc1024/28910">
    <i class="tgme_widget_message_video_thumb" style="background-image:url('https://cdn4.telesco.pe/file/poster.jpg')"></i>
    <div class="tgme_widget_message_video_wrap" style="width:720px;padding-top:133.33333333333%">
      <video src="https://cdn4.telesco.pe/file/fresh-video.mp4?token=abc&amp;x=1" class="tgme_widget_message_video js-message_video" width="100%" height="100%"></video>
    </div>
  </a>
  <div class="tgme_widget_message_text js-message_text" dir="auto">建议戴上耳机再看<i class="emoji" style="background-image:url('//telegram.org/img/emoji/40/F09F9882.png')"><b>😂</b></i><br/>第二行说明 <a href="https://t.me/lovefootlike" target="_blank">@lovefootlike</a><script>alert(1)</script></div>
</div></div>
</body></html>`;

const GARBAGE_ESCAPED = '<p>ContextEmbedView In Channel</p><p>&lt;script async src="https://telegram.org/js/telegram-widget.js?24" data-telegram-post="aigc1024/28910" data-width="100%"&gt;&lt;/script&gt;</p>';

function pipelineOperations(html, baseUrl) {
  const pipeline = createReadingPipeline({ html, baseUrl, title: "" });
  const operations = [];
  for (;;) {
    const batch = pipeline.parser.next();
    operations.push(...batch.operations);
    if (batch.done) return operations;
  }
}

test("Telegram post URLs map to the embed endpoint", () => {
  assert.equal(telegramPostEmbedUrl("https://t.me/aigc1024/28910"), EMBED_URL);
  assert.equal(telegramPostEmbedUrl("https://t.me/aigc1024/28910/"), EMBED_URL);
  assert.equal(telegramPostEmbedUrl("http://telegram.me/example/123?single"), "https://t.me/example/123?embed=1&mode=tme");
  assert.equal(telegramPostEmbedUrl(EMBED_URL), EMBED_URL);
  assert.equal(telegramPostEmbedUrl("https://www.t.me/example/42#x"), "https://t.me/example/42?embed=1&mode=tme");
  // Public preview and private-link paths normalize to repeatable embed URLs.
  assert.equal(telegramPostEmbedUrl("https://t.me/s/aigc1024/28910"), EMBED_URL);
  assert.equal(telegramPostEmbedUrl("https://www.t.me/s/aigc1024/28910?single"), EMBED_URL);
  assert.equal(telegramPostEmbedUrl("https://t.me/c/123456/789"), "https://t.me/c/123456/789?embed=1&mode=tme");

  for (const value of [
    "", null, "not a url",
    "https://t.me/aigc1024",
    "https://t.me/share/url?url=https://example.test",
    "https://t.me/s/aigc1024",
    "https://t.me/s/aigc1024/not-a-post",
    "https://t.me/c/0/789",
    "https://t.me/c/123456/0",
    "https://t.me/c/123456/789/10",
    "https://t.me/aigc1024/not-a-post",
    "https://t.me/aigc1024/0",
    "https://example.test/aigc1024/28910",
    "ftp://t.me/aigc1024/28910",
    "https://user:pass@t.me/aigc1024/28910",
  ]) {
    assert.equal(telegramPostEmbedUrl(value), null, String(value));
  }
});

test("Telegram embed HTML yields message text and a fresh playable video source", () => {
  const extracted = extractTelegramEmbed({ html: EMBED_HTML, embedUrl: EMBED_URL });
  assert.equal(extracted.source, "telegram-embed");
  assert.equal(extracted.metadata.baseUrl, EMBED_URL);
  assert.match(extracted.content, /<video src="https:\/\/cdn4\.telesco\.pe\/file\/fresh-video\.mp4\?token=abc&amp;x=1"/);
  assert.match(extracted.content, /建议戴上耳机再看<b>😂<\/b>/);
  assert.match(extracted.content, /第二行说明/);
  assert.match(extracted.content, /<a href="https:\/\/t\.me\/lovefootlike">@lovefootlike<\/a>/);
  assert.doesNotMatch(extracted.content, /telegram-widget|tgme_widget|telegram-widget\.js|<script|alert\(1\)/);

  const operations = pipelineOperations(extracted.content, extracted.metadata.baseUrl);
  const media = operations.find((operation) => operation.type === "media");
  assert.equal(media?.kind, "video");
  assert.equal(media.url, "https://cdn4.telesco.pe/file/fresh-video.mp4?token=abc&x=1");
  assert.deepEqual(media.sources.map((source) => source.url), ["https://cdn4.telesco.pe/file/fresh-video.mp4?token=abc&x=1"]);
  const visibleText = operations.filter((operation) => operation.type === "text").map((operation) => operation.text).join("");
  assert.match(visibleText, /建议戴上耳机再看/);
  assert.match(visibleText, /第二行说明/);
});

test("public preview and private post URLs match their embed data-post", () => {
  const fromPreview = extractTelegramEmbed({
    html: EMBED_HTML,
    embedUrl: "https://t.me/s/aigc1024/28910?single",
  });
  assert.equal(fromPreview?.source, "telegram-embed");
  assert.equal(fromPreview?.metadata.baseUrl, EMBED_URL);
  assert.match(fromPreview?.content || "", /fresh-video\.mp4/);
  assert.equal(extractTelegramEmbed({
    html: EMBED_HTML.replace('data-post="aigc1024/28910"', 'data-post="aigc1024/99999"'),
    embedUrl: "https://t.me/s/aigc1024/28910",
  }), null);

  const privateHtml = `<div class="tgme_widget_message" data-post="c/123456/789"><div class="tgme_widget_message_text">私密频道文字</div></div>`;
  const fromPrivate = extractTelegramEmbed({ html: privateHtml, embedUrl: "https://t.me/c/123456/789" });
  assert.equal(fromPrivate?.source, "telegram-embed");
  assert.equal(fromPrivate?.content, "<p>私密频道文字</p>");
  assert.equal(extractTelegramEmbed({
    html: privateHtml.replace("c/123456/789", "c/123456/790"),
    embedUrl: "https://t.me/c/123456/789",
  }), null);
  const barePrivate = extractTelegramEmbed({
    html: `<div class="tgme_widget_message" data-post="123456/789"><div class="tgme_widget_message_text">私密频道文字</div></div>`,
    embedUrl: "https://t.me/c/123456/789",
  });
  assert.equal(barePrivate?.source, "telegram-embed");
});

test("Telegram embed extraction ignores pages without a message or video", () => {
  assert.equal(extractTelegramEmbed({ html: "<html><body><div>ContextEmbedView In Channel</div></body></html>", embedUrl: EMBED_URL }), null);
  assert.equal(extractTelegramEmbed({ html: "", embedUrl: EMBED_URL }), null);
  const textOnly = extractTelegramEmbed({
    html: '<div class="tgme_widget_message_text">只有文字消息</div>',
    embedUrl: EMBED_URL,
  });
  assert.equal(textOnly.source, "telegram-embed");
  assert.equal(textOnly.content, "<p>只有文字消息</p>");
  assert.equal(extractTelegramEmbed({
    html: '<video src="http://insecure.example.test/a.mp4"></video>',
    embedUrl: EMBED_URL,
  }), null);
});

test("Telegram full-text re-extraction requests the embed URL and replaces embed-script garbage", async () => {
  const requested = [];
  const result = await loadBestFullText({
    article: { id: 7, url: "https://t.me/aigc1024/28910" },
    api: { fetchEntryContent: async () => GARBAGE_ESCAPED },
    fetchSource: async (url) => {
      requested.push(url);
      return { url, baseUrl: url, html: EMBED_HTML };
    },
  });
  assert.deepEqual(requested, [EMBED_URL]);
  assert.equal(result.source, "telegram-embed");
  assert.equal(result.baseUrl, EMBED_URL);
  assert.match(result.content, /fresh-video\.mp4/);
  assert.doesNotMatch(result.content, /telegram-widget|ContextEmbedView/);
});

test("Telegram full-text re-extraction fails cleanly when no usable source is returned", async () => {
  const requested = [];
  await assert.rejects(
    loadBestFullText({
      article: { id: 8, url: "https://t.me/aigc1024/28910" },
      api: { fetchEntryContent: async () => GARBAGE_ESCAPED },
      fetchSource: async (url) => {
        requested.push(url);
        return { url, baseUrl: url, html: "<html><body><div>ContextEmbedView In Channel</div></body></html>" };
      },
    }),
    /未提取到可用正文/,
  );
  assert.deepEqual(requested, [EMBED_URL]);
});

test("quality guard rejects script and pure embed garbage but keeps real prose", () => {
  const samples = [
    '<script async src="https://telegram.org/js/telegram-widget.js?24" data-telegram-post="aigc1024/28910" data-width="100%"></script>',
    GARBAGE_ESCAPED,
    "<p>ContextEmbedView In Channel</p>",
    "<img><p>ContextEmbedView In Channel</p>",
    '<img src=""><p>ContextEmbedView In Channel</p>',
    '<img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"><p>ContextEmbedView In Channel</p>',
    "<p>&lt;script src=&quot;https://example.test/a.js&quot;&gt;&lt;/script&gt;</p>",
    "<p>Please enable JavaScript to view this article.</p>",
    "<script>document.write('hello')</script>",
    "<p><br></p>",
    "<p><br/><br/></p>",
    "<p>&nbsp;</p>",
    "<img>",
    '<img src="   ">',
  ];
  for (const content of samples) {
    assert.equal(articleCandidateQuality(content).rejected, true, content);
  }

  const allowed = [
    "<p>Miniflux 正文</p>",
    "<p>短正文</p>",
    "<p>用 &lt;script&gt; 标签引入脚本的教程，包含示例和说明。</p>",
    "<p>文章介绍了 telegram-widget.js 的配置方式，并给出完整示例、权限说明与常见问题排查步骤，适用于频道运营和站点嵌入场景。</p>",
    '<video src="https://cdn4.telesco.pe/file/x.mp4"></video>',
    '<video><source src="https://cdn4.telesco.pe/file/x.mp4"><source src="https://cdn4.telesco.pe/file/y.mp4"></video>',
    '<audio src="https://example.test/only.mp3"></audio>',
    '<p>正文段落</p><iframe src="https://www.youtube.com/embed/c2w8iDQNxLs"></iframe>',
  ];
  for (const content of allowed) {
    assert.equal(articleCandidateQuality(content).rejected, false, content);
  }
});

test("candidate selection filters embed garbage and fails instead of returning it", () => {
  const good = {
    source: "defuddle",
    content: Array.from({ length: 6 }, (_, index) => `<p>第${index + 1}段 这是可以正常阅读的文章正文。</p>`).join(""),
  };
  const garbage = { source: "miniflux", content: GARBAGE_ESCAPED };
  assert.equal(chooseBestArticleCandidate([garbage, good]).selected.source, "defuddle");
  assert.throws(() => chooseBestArticleCandidate([garbage]), /未提取到可用正文/);
  assert.throws(() => chooseBestArticleCandidate([]), /没有可用的全文候选/);
});

test("Telegram embed success returns without waiting for Miniflux", async () => {
  let minifluxCalls = 0;
  const result = await loadBestFullText({
    article: { id: 9, url: "https://t.me/aigc1024/28910" },
    api: { fetchEntryContent: () => { minifluxCalls += 1; return new Promise(() => {}); } },
    fetchSource: async (url) => ({ url, baseUrl: url, html: EMBED_HTML }),
  });
  assert.equal(minifluxCalls, 0);
  assert.equal(result.source, "telegram-embed");
  assert.match(result.content, /fresh-video\.mp4/);
});

test("Telegram embed without a message falls back to Miniflux prose", async () => {
  const requested = [];
  const result = await loadBestFullText({
    article: { id: 10, url: "https://t.me/aigc1024/28910" },
    api: { fetchEntryContent: async () => "<p>这是一篇可以正常阅读的正文，包含足够的说明文字和上下文，供回退路径使用。</p>" },
    fetchSource: async (url) => {
      requested.push(url);
      return { url, baseUrl: url, html: "<html><body><div>ContextEmbedView In Channel</div></body></html>" };
    },
  });
  assert.deepEqual(requested, [EMBED_URL]);
  assert.equal(result.source, "miniflux");
  assert.match(result.content, /可以正常阅读的正文/);
});

test("video refresh selects only the requested Telegram post and decodes its URL once", () => {
  const other = '<div class="tgme_widget_message" data-post="example/1"><video src="https://example.test/other.mp4"></video></div>';
  assert.equal(extractTelegramEmbed({ html: other, embedUrl: EMBED_URL }), null);
  const result = extractTelegramEmbed({ html: other + EMBED_HTML, embedUrl: EMBED_URL });
  assert.deepEqual(result.videos.map(video => video.sources), [
    ["https://cdn4.telesco.pe/file/fresh-video.mp4?token=abc&x=1"],
  ]);
});

test("video refresh selects the same CDN file after its signed token rotates", () => {
  const videos = [
    { sources: ["https://cdn4.telesco.pe/file/other-video.mp4?token=old2"] },
    { sources: ["https://cdn4.telesco.pe/file/3aa08de140.mp4?token=fresh"] },
  ];
  const expired = { url: "https://cdn1.telesco.pe/file/3aa08de140.mp4?token=expired", videoIndex: 0 };
  assert.equal(pickTelegramVideo(videos, expired), videos[1]);
  assert.equal(telegramMediaIdentity(expired.url), "telesco:/file/3aa08de140.mp4");
  assert.equal(telegramMediaIdentity("https://example.test/video.mp4?token=1"), "https://example.test/video.mp4?token=1");
  assert.equal(pickTelegramVideo(videos, { videoIndex: 1 }), videos[1]);
  assert.equal(pickTelegramVideo(videos, { sources: [{ url: videos[0].sources[0] }] }), videos[0]);
  assert.equal(pickTelegramVideo([], expired), null);
  assert.equal(pickTelegramVideo(undefined, expired), null);
});

test("multi-video embed keeps video order and drops non-https or script noise", () => {
  const html = `<div class="tgme_widget_message" data-post="example/9">
    <video src="https://cdn4.telesco.pe/file/first.mp4?token=a"></video>
    <script>alert(1)</script>
    <video><source src="http://insecure.example.test/nope.mp4"><source src="https://cdn4.telesco.pe/file/second.mp4?token=b"></video>
  </div>`;
  const extracted = extractTelegramEmbed({ html, embedUrl: "https://t.me/example/9?embed=1&mode=tme" });
  assert.deepEqual(extracted.videos.map((video) => video.sources), [
    ["https://cdn4.telesco.pe/file/first.mp4?token=a"],
    ["https://cdn4.telesco.pe/file/second.mp4?token=b"],
  ]);
  assert.equal(extracted.content.match(/<video/g)?.length, 2);
  assert.doesNotMatch(extracted.content, /script|insecure/);
});
