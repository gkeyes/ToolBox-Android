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
    }
  }
  return position;
}

export function targetPosition(area, root, saved) {
  const range = Math.max(0, area.scrollHeight - area.clientHeight);
  if (saved.top < line) return Math.min(saved.top, range);
  if (Number.isSafeInteger(saved.index) && saved.index >= 0 && saved.offset >= 0 && saved.offset <= 1) {
    const block = root.querySelectorAll("[data-font-block]")[saved.index];
    const bounds = block?.getBoundingClientRect();
    if (bounds?.height) {
      const y = area.scrollTop + bounds.top - area.getBoundingClientRect().top + bounds.height * saved.offset - line;
      return Math.max(0, Math.min(range, y));
    }
  }
  return range * (saved.top / saved.range);
}
