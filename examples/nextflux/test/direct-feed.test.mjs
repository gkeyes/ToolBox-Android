import test from "node:test";
import assert from "node:assert/strict";
import { directFeed } from "../src/lib/directFeed.mjs";

test("direct RSS handoff preserves signed query bytes, strips fragments and recognizes escaped credentials", () => {
  const href = "https://reader.test/route/12?%6Bey=abc%2B123&sort=x%20y&a=b&a=c";
  assert.deepEqual(directFeed("  " + href + "#top\n"), { href, host: "reader.test", sensitive: true });
  assert.deepEqual(directFeed("http://example.test/rss"), { href: "http://example.test/rss", host: "example.test", sensitive: false });
});

test("only a single absolute HTTP(S) URL without embedded credentials reaches the preview", () => {
  for (const value of [null, {}, "", "/relative", "example.test", "https://", "https:///fake", "https://a.test\nhttps://b.test",
    "https://a.test/ bad", "https://name:pw@a.test/feed", "javascript:void(0)", "file:///feed", "https://bad\\path"]) {
    assert.equal(directFeed(value), null, String(value));
  }
});
