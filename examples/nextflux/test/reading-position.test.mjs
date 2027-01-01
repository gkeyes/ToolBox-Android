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

// --- 2.4.0 text-quote anchors (hint -> exact -> context, legacy fallback) ---

function anchorHarness(blocks, { scrollTop = 0, scrollHeight = 2000, clientHeight = 800, activeBlock = null } = {}) {
  const root = {
    contains: (node) => blocks.includes(node),
    querySelectorAll: () => blocks,
  };
  const area = {
    scrollTop,
    scrollHeight,
    clientHeight,
    getBoundingClientRect: () => ({ top: 0, left: 0, width: 400 }),
    ownerDocument: { elementFromPoint: () => ({ closest: () => activeBlock ?? blocks[0] }) },
  };
  return { root, area };
}
const textBlock = (text, top, height = 100) => ({
  textContent: text,
  getBoundingClientRect: () => ({ top, height }),
});

test("a captured quote anchor follows the paragraph after the body is re-segmented", () => {
  const raw = "窗外下着细雨，街角的书店还亮着灯。";
  const target = textBlock(raw + raw + raw, 0, 200);
  const { root, area } = anchorHarness([textBlock("开头段落", 0), target], { scrollTop: 400, activeBlock: target });
  const saved = capturePosition(area, root);
  assert.equal(saved.index, 1);
  assert.ok(saved.anchor && saved.anchor.exact.length >= 6);
  assert.ok(Array.from(saved.anchor.exact).length <= 48);
  assert.ok(Array.from(saved.anchor.prefix).length <= 24 && Array.from(saved.anchor.suffix).length <= 24);

  // Reflow: a new intro block appears before it and the paragraph is taller.
  const moved = textBlock(raw + raw + raw, 240, 100);
  const { root: root2, area: area2 } = anchorHarness([textBlock("新增导语", 0, 120), textBlock("另一个新段", 120, 120), moved], { scrollTop: 0 });
  const len = Array.from(moved.textContent).length;
  const pos = Array.from(moved.textContent).join("").indexOf(saved.anchor.exact);
  assert.ok(pos >= 0);
  const expectedOffset = Array.from(moved.textContent).join("").slice(0, pos).length / len;
  assert.ok(Math.abs(targetPosition(area2, root2, saved) - (240 + 100 * expectedOffset - 80)) < 0.01);
});

test("a repeated quote is disambiguated by its surrounding context", () => {
  const dup = "这是一段重复出现用来测试歧义定位的长句子内容。";
  const first = textBlock("甲背景" + dup + "甲的结尾", 0, 100);
  const second = textBlock("乙背景" + dup + "乙的结尾", 60, 100);
  const { root, area } = anchorHarness([first, second], { scrollTop: 600, activeBlock: second });
  const saved = capturePosition(area, root);
  assert.equal(saved.index, 1);
  assert.ok(saved.anchor.prefix.includes("乙背景"));
  // Both copies remain; context must pick the second one even though the hint
  // index (0) points at a block that now holds the same quote.
  const newFirst = textBlock("丙背景" + dup + "丙的结尾", 40, 100);
  const newSecond = textBlock("乙背景" + dup + "乙的结尾", 500, 100);
  const { root: root2, area: area2 } = anchorHarness([newFirst, newSecond], { scrollTop: 0 });
  const target = targetPosition(area2, root2, saved);
  assert.ok(target >= 500 - 80 && target <= 500 + 100 * 0.5, `expected the contextual copy, got ${target}`);
});

test("a missing quote falls back to the legacy geometry instead of guessing", () => {
  const block = textBlock("这一段话将会在全文模式下被完全改写掉，无法按引用找到。", 0, 200);
  const { root, area } = anchorHarness([block], { scrollTop: 400, activeBlock: block });
  const saved = capturePosition(area, root);
  assert.ok(saved.anchor);
  assert.equal(saved.offset, 0.4);
  const replacement = textBlock("完全不同的正文内容，不包含之前的任何引用文本。", 240, 100);
  const { root: root2, area: area2 } = anchorHarness([replacement], { scrollTop: 0 });
  // Legacy path: the same index still exists, so it lands by index/offset.
  assert.equal(targetPosition(area2, root2, saved), 240 + 100 * saved.offset - 80);
});

test("records without an anchor keep their previous restore behavior", () => {
  const block = textBlock("普通段落", 240, 100);
  const saved = { top: 400, range: 1200, index: 0, offset: 0.25 };
  const { root, area } = anchorHarness([block], { scrollTop: 0 });
  assert.equal(targetPosition(area, root, saved), 240 + 100 * 0.25 - 80);
});
