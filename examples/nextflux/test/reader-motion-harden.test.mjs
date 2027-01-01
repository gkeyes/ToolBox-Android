import assert from "node:assert/strict";
import test from "node:test";
import { afterReaderMove, isReaderMoving, slideReader } from "../src/ui/readerMotion.js";

function fakePane({ throwsOnAnimate = false, finishImmediately = false } = {}) {
  const anim = (resolveImmediately) => ({
    finished: resolveImmediately ? Promise.resolve() : new Promise(() => {}),
    cancel() {},
  });
  return {
    previousElementSibling: null,
    animate() {
      if (throwsOnAnimate) throw new TypeError("animate unavailable");
      return anim(finishImmediately);
    },
  };
}

test("afterReaderMove swallows a throwing listener on the synchronous path", () => {
  assert.equal(isReaderMoving(), false);
  assert.doesNotThrow(() => afterReaderMove(() => { throw new Error("boom"); })());
});

test("a throwing queued listener does not strand later listeners", async () => {
  const pane = fakePane();
  const slide = slideReader(pane, 1, 0, 280);
  assert.equal(isReaderMoving(), true);
  let ran = 0;
  afterReaderMove(() => { throw new Error("boom"); });
  afterReaderMove(() => { ran += 1; });
  slide.cancel();
  await Promise.resolve();
  assert.equal(ran, 1);
  assert.equal(isReaderMoving(), false);
});

test("slideReader releases the moving count when animate() throws synchronously", async () => {
  const pane = fakePane({ throwsOnAnimate: true });
  const slide = slideReader(pane, 1, 0, 280);
  assert.equal(isReaderMoving(), false);
  await slide.finished;
  assert.doesNotThrow(() => slide.cancel());
  assert.equal(isReaderMoving(), false);
});

test("a normal slide still finishes and clears the moving state", async () => {
  const pane = fakePane({ finishImmediately: true });
  const slide = slideReader(pane, 1, 0, 280);
  await slide.finished;
  await Promise.resolve();
  assert.equal(isReaderMoving(), false);
});
