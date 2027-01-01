import test from "node:test";
import assert from "node:assert/strict";
import { feedIconUrl } from "../src/lib/feedIcon.mjs";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=";

test("Miniflux image/type;base64 payload gets exactly one data prefix", () => {
  assert.equal(feedIconUrl({ mime_type: "image/png", data: `image/png;base64,${PNG}` }), `data:image/png;base64,${PNG}`);
  assert.equal(feedIconUrl({ data: `image/svg+xml;base64,${PNG}` }), `data:image/svg+xml;base64,${PNG}`);
  assert.equal(feedIconUrl({ data: `  image/jpeg;base64,${PNG}\n` }), `data:image/jpeg;base64,${PNG}`);
});

test("bare base64 and complete data URLs remain supported", () => {
  assert.equal(feedIconUrl({ mime_type: "image/png", data: PNG }), `data:image/png;base64,${PNG}`);
  assert.equal(feedIconUrl({ data: PNG }), `data:image/png;base64,${PNG}`);
  assert.equal(feedIconUrl({ data: `data:image/webp;base64,${PNG}` }), `data:image/webp;base64,${PNG}`);
});

test("missing or invalid icon data returns null", () => {
  assert.equal(feedIconUrl(null), null);
  assert.equal(feedIconUrl({}), null);
  assert.equal(feedIconUrl({ data: "   " }), null);
  assert.equal(feedIconUrl({ data: 42 }), null);
});

test("uppercase data scheme is accepted as image data URL without doubling", () => {
  assert.equal(feedIconUrl({ data: `DATA:image/png;base64,${PNG}` }), `data:image/png;base64,${PNG}`);
  assert.equal(feedIconUrl({ data: `Data:image/svg+xml;charset=utf-8,${PNG}` }), `data:image/svg+xml;charset=utf-8,${PNG}`);
  assert.equal(feedIconUrl({ data: "IMAGE/PNG;BASE64,AAAA" }), "data:IMAGE/PNG;BASE64,AAAA");
});

test("non-image data URLs and empty payloads are rejected", () => {
  assert.equal(feedIconUrl({ data: "data:text/html,<script>alert(1)</script>" }), null);
  assert.equal(feedIconUrl({ data: "DATA:text/html,<script>alert(1)</script>" }), null);
  assert.equal(feedIconUrl({ data: "data:application/javascript,alert(1)" }), null);
  assert.equal(feedIconUrl({ data: "image/png;base64," }), null);
  assert.equal(feedIconUrl({ data: "image/png;base64,   " }), null);
  assert.equal(feedIconUrl({ data: "data:image/png;base64," }), null);
  assert.equal(feedIconUrl({ data: "data:image/png," }), null);
});

test("bare base64 validates mime_type and falls back to image/png", () => {
  assert.equal(feedIconUrl({ mime_type: "text/html", data: PNG }), `data:image/png;base64,${PNG}`);
  assert.equal(feedIconUrl({ mime_type: "not-a-mime", data: PNG }), `data:image/png;base64,${PNG}`);
  assert.equal(feedIconUrl({ mime_type: "image/webp", data: PNG }), `data:image/webp;base64,${PNG}`);
  assert.equal(feedIconUrl({ mime_type: "IMAGE/SVG+XML", data: PNG }), `data:image/svg+xml;base64,${PNG}`);
});
