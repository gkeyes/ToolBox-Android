const DROP_SELECTOR = [
  "script", "style", "iframe", "object", "embed", "svg", "math", "template",
  "noscript", "form", "button", "input", "textarea", "select", "option",
  "pre", "code", "table", "nav", "aside",
].join(",");

const BLOCK_TAGS = new Set([
  "ADDRESS", "ARTICLE", "BLOCKQUOTE", "DD", "DIV", "DL", "DT", "FIGCAPTION",
  "FIGURE", "FOOTER", "H1", "H2", "H3", "H4", "H5", "H6", "HEADER", "LI",
  "MAIN", "P", "SECTION", "SUMMARY",
]);

export function normalizeSpeechText(value) {
  return String(value || "")
    .replace(/\u00a0/g, " ")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n")
    .trim();
}

function appendNodeText(node, output) {
  if (!node) return;
  if (node.nodeType === Node.TEXT_NODE) {
    output.push(node.nodeValue || "");
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const tag = node.tagName;
  if (tag === "BR") {
    output.push("\n");
    return;
  }
  const block = BLOCK_TAGS.has(tag);
  if (block) output.push("\n");
  for (const child of node.childNodes) appendNodeText(child, output);
  if (block) output.push("\n");
}

export function htmlToSpeechText(html) {
  if (typeof document === "undefined") {
    return normalizeSpeechText(String(html || "").replace(/<[^>]+>/g, " "));
  }
  const template = document.createElement("template");
  template.innerHTML = String(html || "");
  template.content.querySelectorAll(DROP_SELECTOR).forEach((node) => node.remove());
  const output = [];
  for (const child of template.content.childNodes) appendNodeText(child, output);
  return normalizeSpeechText(output.join(""));
}

const CLOSING_PUNCT = new Set([..."”’」』）)\"]'"]);
const STOP_CHARS = new Set([..."。！？!?；;\n\r"]);
const isAsciiDigit = (ch) => ch >= "0" && ch <= "9";
const isSpaceChar = (ch) => /\s/.test(ch);
const isHighSurrogate = (code) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code) => code >= 0xdc00 && code <= 0xdfff;

function clampSurrogateBoundary(text, index) {
  if (index <= 0 || index >= text.length) return index;
  if (isHighSurrogate(text.charCodeAt(index - 1)) && isLowSurrogate(text.charCodeAt(index))) {
    return index > 1 ? index - 1 : Math.min(text.length, index + 1);
  }
  return index;
}

function sentenceUnits(paragraph) {
  const units = [];
  let start = 0;
  for (let i = 0; i < paragraph.length; ) {
    const ch = paragraph[i];
    const isAsciiStop = ch === "." && (
      i + 1 >= paragraph.length
      || isSpaceChar(paragraph[i + 1])
      || CLOSING_PUNCT.has(paragraph[i + 1])
    );
    if (STOP_CHARS.has(ch) || isAsciiStop) {
      let end = i + 1;
      while (end < paragraph.length && (STOP_CHARS.has(paragraph[end]) || CLOSING_PUNCT.has(paragraph[end]))) {
        end += 1;
      }
      const part = paragraph.slice(start, end).trim();
      if (part) units.push(part);
      start = end;
      i = end;
      continue;
    }
    i += 1;
  }
  const tail = paragraph.slice(start).trim();
  if (tail) units.push(tail);
  return units.length ? units : (paragraph.trim() ? [paragraph.trim()] : []);
}

function lastSafeMarker(text, marker, maxIndex, floor) {
  let idx = text.lastIndexOf(marker, maxIndex);
  while (idx >= floor) {
    if (marker === "," && idx > 0 && idx + 1 < text.length
      && isAsciiDigit(text[idx - 1]) && isAsciiDigit(text[idx + 1])) {
      idx = text.lastIndexOf(marker, idx - 1);
      continue;
    }
    return idx + 1;
  }
  return -1;
}

function hardSplit(value, maxChars) {
  const parts = [];
  let rest = value.trim();
  while (rest.length > maxChars) {
    let cut = clampSurrogateBoundary(rest, maxChars);
    const floor = Math.floor(maxChars * 0.55);
    for (const marker of ["，", ",", "、", "：", ":", " "]) {
      const candidate = lastSafeMarker(rest, marker, cut - 1, floor);
      if (candidate > 0) {
        cut = clampSurrogateBoundary(rest, candidate);
        break;
      }
    }
    if (cut <= 0) cut = Math.min(rest.length, clampSurrogateBoundary(rest, 2));
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

export function splitSpeechText(text, { targetChars = 720, maxChars = 1200 } = {}) {
  if (!Number.isInteger(targetChars) || !Number.isInteger(maxChars) || targetChars < 120 || maxChars < targetChars) {
    throw new TypeError("Invalid speech chunk limits");
  }
  const normalized = normalizeSpeechText(text);
  if (!normalized) return [];
  const units = [];
  for (const paragraph of normalized.split("\n")) {
    for (const sentence of sentenceUnits(paragraph)) {
      if (sentence.length > maxChars) units.push(...hardSplit(sentence, maxChars));
      else units.push(sentence);
    }
  }
  const chunks = [];
  let current = "";
  const flush = () => {
    const value = current.trim();
    if (value) chunks.push(value);
    current = "";
  };
  for (const unit of units) {
    if (!current) { current = unit; continue; }
    const candidate = `${current}${/^[，。！？!?；;：:、]/.test(unit) ? "" : " "}${unit}`;
    if (candidate.length <= targetChars || (current.length < targetChars * 0.45 && candidate.length <= maxChars)) {
      current = candidate;
    } else {
      flush();
      current = unit;
    }
  }
  flush();
  return chunks;
}

export function articleToSpeechText(article, { readTitle = true } = {}) {
  const body = htmlToSpeechText(article?.content || "");
  const title = normalizeSpeechText(article?.titleText ?? article?.title ?? "");
  if (!body && !title) return "";
  return normalizeSpeechText(readTitle && title ? `${title}\n${body}` : body);
}
