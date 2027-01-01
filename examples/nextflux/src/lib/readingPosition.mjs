// Only a cache ID and geometry are persisted. Titles and text always come
// from the active account's cache, subject to current feed visibility.
export function validPosition(value, account) {
  return Boolean(account && value?.account === account &&
    Number.isSafeInteger(value.id) && value.id > 0 &&
    Number.isFinite(value.top) && value.top >= 0 &&
    Number.isFinite(value.range) && value.range >= value.top);
}

// Sample one block at the reading line when scrolling settles. A block and
// fractional offset survive reflow when a phone unfolds or font size changes.
const line = 80;
// A text anchor (exact quote + surrounding context, in code points) lets a
// saved spot follow the paragraph when the body is re-segmented (summary vs
// full text) or edited; it stays optional so older records keep their shape.
const ANCHOR_EXACT_MAX = 48;
const ANCHOR_CONTEXT_MAX = 24;
const ANCHOR_EXACT_MIN = 6;

const normalizeText = (value) => String(value ?? "").replace(/\u00ad/g, "").replace(/\s+/g, " ").trim();

function clampChars(chars, from, count) {
  return chars.slice(Math.max(0, Math.min(chars.length, from)), Math.max(0, Math.min(chars.length, from + count))).join("");
}

function blockTexts(root) {
  const blocks = Array.prototype.slice.call(root.querySelectorAll("[data-font-block]"));
  return blocks.map((element) => Array.from(normalizeText(element?.textContent)));
}

function anchorAt(block, offset) {
  const chars = Array.from(normalizeText(block?.textContent));
  if (chars.length < ANCHOR_EXACT_MIN) return null;
  const at = Math.max(0, Math.min(chars.length, Math.round(chars.length * offset)));
  const start = Math.max(0, Math.min(chars.length - ANCHOR_EXACT_MIN, at));
  const exact = clampChars(chars, start, ANCHOR_EXACT_MAX);
  if (Array.from(exact).length < ANCHOR_EXACT_MIN) return null;
  const prefixLength = Math.min(start, ANCHOR_CONTEXT_MAX);
  return {
    exact,
    prefix: clampChars(chars, start - prefixLength, prefixLength),
    suffix: chars.slice(start + Array.from(exact).length, start + Array.from(exact).length + ANCHOR_CONTEXT_MAX).join(""),
  };
}

function findInChars(chars, needle) {
  if (!needle.length || needle.length > chars.length) return -1;
  for (let index = 0; index <= chars.length - needle.length; index += 1) {
    let same = true;
    for (let offset = 0; offset < needle.length; offset += 1) {
      if (chars[index + offset] !== needle[offset]) { same = false; break; }
    }
    if (same) return index;
  }
  return -1;
}

function contextMatches(chars, pos, anchor) {
  const before = Array.from(normalizeText(anchor.prefix || ""));
  const after = Array.from(normalizeText(anchor.suffix || ""));
  if (before.length) {
    const tail = before.slice(-12);
    const actual = chars.slice(Math.max(0, pos - tail.length), pos);
    if (actual.length !== tail.length || tail.some((value, index) => value !== actual[index])) return false;
  }
  if (after.length) {
    const exactLength = Array.from(normalizeText(anchor.exact)).length;
    const head = after.slice(0, 12);
    const actual = chars.slice(pos + exactLength, pos + exactLength + head.length);
    if (actual.length !== head.length || head.some((value, index) => value !== actual[index])) return false;
  }
  return true;
}

function blockOffsetFromAnchor(saved) {
  const anchor = saved?.anchor;
  if (!anchor || typeof anchor.exact !== "string") return null;
  const exact = Array.from(normalizeText(anchor.exact));
  if (exact.length < ANCHOR_EXACT_MIN || exact.length > ANCHOR_EXACT_MAX) return null;
  let texts;
  try { texts = blockTexts(saved._root); } catch { return null; }
  if (!texts.length) return null;
  const hintIndex = Number.isSafeInteger(saved.index) && saved.index >= 0 && saved.index < texts.length
    ? saved.index : -1;
  const hits = [];
  for (let index = 0; index < texts.length; index += 1) {
    let from = 0;
    while (from <= texts[index].length - exact.length) {
      const pos = findInChars(texts[index].slice(from), exact);
      if (pos < 0) break;
      const absolute = from + pos;
      hits.push({ index, pos: absolute });
      from = absolute + exact.length;
      if (hits.length > 16) break;
    }
  }
  const pick = (candidates) => {
    if (!candidates.length) return null;
    if (hintIndex >= 0) {
      const nearest = candidates.reduce((best, item) => (
        (item.index === hintIndex && best.index !== hintIndex) ? item
          : Math.abs(item.index - hintIndex) < Math.abs(best.index - hintIndex) ? item : best
      ));
      return nearest;
    }
    return candidates[0];
  };
  if (hits.length === 1) {
    const hit = hits[0];
    return { index: hit.index, offset: hit.pos / Math.max(1, texts[hit.index].length) };
  }
  if (hits.length > 1) {
    const contextual = hits.filter((hit) => contextMatches(texts[hit.index], hit.pos, anchor));
    if (contextual.length) {
      const chosen = pick(contextual);
      return { index: chosen.index, offset: chosen.pos / Math.max(1, texts[chosen.index].length) };
    }
    // Repeated quote with no usable context: only trust the hint block when it
    // still holds the quote; otherwise leave the legacy geometry in charge.
    if (hintIndex >= 0) {
      const near = hits.find((hit) => hit.index === hintIndex);
      if (near) return { index: near.index, offset: near.pos / Math.max(1, texts[near.index].length) };
    }
  }
  return null;
}

export function capturePosition(area, root) {
  const range = Math.max(0, area.scrollHeight - area.clientHeight);
  const top = Math.max(0, Math.min(range, area.scrollTop));
  const position = { top, range };
  if (top < line || range - top < 2) return position;
  const rect = area.getBoundingClientRect();
  const y = rect.top + line;
  const block = area.ownerDocument.elementFromPoint(rect.left + rect.width / 2, y)?.closest("[data-font-block]");
  if (block && block !== root && root.contains(block)) {
    const bounds = block.getBoundingClientRect();
    if (bounds.height > 0) {
      position.index = Array.prototype.indexOf.call(root.querySelectorAll("[data-font-block]"), block);
      position.offset = (y - bounds.top) / bounds.height;
      const anchor = anchorAt(block, position.offset);
      if (anchor) position.anchor = anchor;
    }
  }
  return position;
}

export function targetPosition(area, root, saved) {
  const range = Math.max(0, area.scrollHeight - area.clientHeight);
  if (saved.top < line) return Math.min(saved.top, range);
  const anchored = saved?.anchor ? blockOffsetFromAnchor({ ...saved, _root: root }) : null;
  if (anchored) {
    const block = root.querySelectorAll("[data-font-block]")[anchored.index];
    const bounds = block?.getBoundingClientRect?.();
    if (bounds?.height) {
      const y = area.scrollTop + bounds.top - area.getBoundingClientRect().top + bounds.height * anchored.offset - line;
      return Math.max(0, Math.min(range, y));
    }
  }
  if (Number.isSafeInteger(saved.index) && saved.index >= 0 && saved.offset >= 0 && saved.offset <= 1) {
    const block = root.querySelectorAll("[data-font-block]")[saved.index];
    const bounds = block?.getBoundingClientRect?.();
    if (bounds?.height) {
      const y = area.scrollTop + bounds.top - area.getBoundingClientRect().top + bounds.height * saved.offset - line;
      return Math.max(0, Math.min(range, y));
    }
  }
  return range * (saved.top / saved.range);
}
