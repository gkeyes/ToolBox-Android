import test from "node:test";
import assert from "node:assert/strict";
import { atom } from "nanostores";
import { createImageCache } from "../src/toolbox/imageCache.js";

test("background releases idle images but preserves active and shared leases", async () => {
  const foreground = atom(true);
  const revoked = [];
  const cache = createImageCache({
    foreground, load: async (url) => new Blob([url]), createUrl: (blob) => "blob:" + blob.size,
    revokeUrl: (url) => revoked.push(url),
  });
  const idle = cache.acquire("a");
  const active = cache.acquire("bb");
  const shared = cache.acquire("bb");
  await Promise.all([idle.promise, active.promise, shared.promise]);
  idle.release();
  assert.deepEqual(revoked, []);
  foreground.set(false);
  active.release();
  assert.deepEqual(revoked, ["blob:1"]);
  assert.ok(cache.hasBlob("blob:2"));
  shared.release();
  assert.deepEqual(revoked, ["blob:1", "blob:2"]);
  foreground.set(true);
  const again = cache.acquire("a");
  await again.promise;
  again.release();
  assert.ok(cache.hasBlob("blob:1"));
  cache.clear();
});
