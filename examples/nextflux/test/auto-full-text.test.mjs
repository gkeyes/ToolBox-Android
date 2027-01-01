import test from "node:test";
import assert from "node:assert/strict";
import { telegramPostEmbedUrl, isTelegramArticleUrl } from "../src/reading/adapters/telegram.mjs";
import { shouldAutoFullText } from "../src/reading/autoFullText.mjs";

const article = (overrides = {}) => ({
  id: 1,
  url: "https://t.me/aigc1024/28910",
  shownOriginal: false,
  ...overrides,
});

test("Telegram article URLs are recognized by host", () => {
  for (const url of [
    "https://t.me/aigc1024/28910",
    "http://telegram.me/example/123",
    "https://www.t.me/example/42",
    "https://t.me/example/123?single",
  ]) {
    assert.equal(isTelegramArticleUrl(url), true, String(url));
  }
  for (const url of [
    "", null, undefined, "not a url",
    "https://example.test/aigc1024/28910",
    "https://not-t.me/aigc1024/28910",
    "https://t.me.evil.test/aigc1024/28910",
    "ftp://t.me/aigc1024/28910",
    "https://user:pass@t.me/aigc1024/28910",
  ]) {
    assert.equal(isTelegramArticleUrl(url), false, String(url));
  }
  assert.equal(telegramPostEmbedUrl("https://t.me/aigc1024/28910"), "https://t.me/aigc1024/28910?embed=1&mode=tme");
});

test("Telegram articles auto extract once without the per-feed switch", () => {
  assert.equal(shouldAutoFullText({ article: article(), feedId: 7, feedEnabled: false }), true);
  assert.equal(shouldAutoFullText({ article: article(), feedId: null, feedEnabled: false }), true);
  assert.equal(shouldAutoFullText({ article: article({ shownOriginal: true }), feedId: 7, feedEnabled: false }), false);
  assert.equal(shouldAutoFullText({ article: article({ id: null }), feedId: 7, feedEnabled: false }), false);
});

test("non-Telegram articles keep the per-feed switch and do not trigger by default", () => {
  const regular = article({ id: 2, url: "https://example.test/post" });
  assert.equal(shouldAutoFullText({ article: regular, feedId: 7, feedEnabled: false }), false);
  assert.equal(shouldAutoFullText({ article: regular, feedId: null, feedEnabled: false }), false);
  assert.equal(shouldAutoFullText({ article: regular, feedId: 7, feedEnabled: true }), true);
  assert.equal(shouldAutoFullText({ article: { ...regular, shownOriginal: true }, feedId: 7, feedEnabled: true }), false);
});
