import assert from "node:assert/strict";
import test from "node:test";
import { fromBase64, toBase64 } from "../src/lib/base64.mjs";
import { responseText } from "../src/toolbox/network.js";

test("binary conversion preserves offsets, all byte values, padding and chunk boundaries", () => {
  for (const length of [0, 1, 2, 3, 255, 24575, 24576, 24577, 49153, 131071]) {
    const bytes = new Uint8Array(length + 10).subarray(5, length + 5);
    for (let i = 0; i < bytes.length; i++) bytes[i] = i & 255;
    const expected = Buffer.from(bytes).toString("base64");
    assert.equal(toBase64(bytes), expected);
    assert.deepEqual(fromBase64(expected), bytes);
  }
  assert.throws(() => fromBase64("not@valid"));
  const text = "中文正文😀".repeat(5000);
  assert.equal(responseText({ bodyEncoding: "base64", body: Buffer.from(text).toString("base64") }), text);
});
