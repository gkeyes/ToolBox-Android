import { test } from "node:test";
import assert from "node:assert/strict";
import { validPosition, capturePosition, targetPosition } from "../src/lib/readingPosition.mjs";

test("reading position is bound to one account and a finite cached entry", () => {
  const saved = { id: 42, account: "one", top: 400, range: 1200 };
  assert.equal(validPosition(saved, "one"), true);
  assert.equal(validPosition(saved, "two"), false);
  for (const patch of [{ id: "../5" }, { id: 0 }, { top: NaN }, { range: 200 }, { range: Infinity }]) {
    assert.equal(validPosition({ ...saved, ...patch }, "one"), false);
  }
});

test("an unfolded reading pane restores the same point in a paragraph, with a progress fallback", () => {
  const block = { getBoundingClientRect: () => ({ top: 30, height: 200 }) };
  const root = { contains: () => true, querySelectorAll: () => [{}, block] };
  const area = {
    scrollTop: 400, scrollHeight: 2000, clientHeight: 800, getBoundingClientRect: () => ({ top: 0, left: 0, width: 400 }),
    ownerDocument: { elementFromPoint: () => ({ closest: () => block }) },
  };
  const saved = capturePosition(area, root);
  assert.deepEqual(saved, { top: 400, range: 1200, index: 1, offset: 0.25 });
  assert.equal(targetPosition(area, root, saved), 400);
  area.scrollTop = 0;
  area.scrollHeight = 1400;
  block.getBoundingClientRect = () => ({ top: 240, height: 100 });
  assert.equal(targetPosition(area, root, saved), 185);
  assert.equal(targetPosition(area, { querySelectorAll: () => [] }, saved), 200);
  assert.equal(targetPosition(area, root, { top: 0, range: 0 }), 0);
});
