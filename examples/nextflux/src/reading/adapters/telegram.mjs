import { DomUtils, parseDocument } from "htmlparser2";

const compact = (value) => String(value || "").replace(/\s+/g, " ").trim();
const normalizeTitle = (value) => compact(value)
  .toLocaleLowerCase()
  .replace(/^[^\p{L}\p{N}]+/u, "")
  .replace(/[\s\u3000"'“”‘’《》〈〉【】\[\]（）(){}：:，,。.!！?？·•—–_-]+/gu, "");

function textOf(html) {
  const document = parseDocument(`<div>${html}</div>`, { decodeEntities: true });
  return compact(DomUtils.textContent(document));
}

function sameTitle(left, right) {
  const a = normalizeTitle(left);
  const b = normalizeTitle(right);
  return a.length >= 2 && a === b;
}

function telegramHost(baseUrl) {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === "t.me" || host.endsWith(".t.me") ||
      host === "telegram.me" || host.endsWith(".telegram.me");
  } catch {
    return false;
  }
}

function messageLines(paragraph) {
  const lines = [""];
  for (const child of paragraph.children || []) {
    if (child.name === "br") lines.push("");
    else lines[lines.length - 1] += DomUtils.getOuterHTML(child);
  }
  return lines.map((html) => ({ html: html.trim(), text: textOf(html) }));
}

function lineRole(text) {
  if (/^(?:[•●▪◦*+-]\s+|\d{1,2}[.、)]\s*|\p{Extended_Pictographic})/u.test(text)) return "list";
  if (/^(?:来源|致谢|翻译|编辑|投稿|订阅|关注)[：:\s]|^@|^——\s*(?:来源|作者)/u.test(text)) return "meta";
  return "prose";
}

function endsSentence(text) {
  return /[。！？!?.](?:["'”’」』】）]*)$/u.test(text);
}

function joinLine(previous, next) {
  return /[a-z0-9]$/iu.test(previous) && /^[a-z0-9]/iu.test(next) ? " " : "";
}

function continuationSeparator(previous, next) {
  // A comma-led continuation is one sentence. Other single breaks may be
  // intentional rows, so preserve their visual boundary.
  return /[，,；;、]$/u.test(previous) ? joinLine(previous, next) : "<br>";
}

function composeParagraphs(lines) {
  const blocks = [];
  let current = null;
  const flush = () => { if (current) blocks.push(current); current = null; };
  for (const line of lines) {
    if (!line.text) { flush(); continue; }
    const role = lineRole(line.text);
    if (current && (role !== "prose" || current.role !== "prose" || endsSentence(current.lastText))) flush();
    if (!current) current = { html: line.html, role, lastText: line.text };
    else {
      current.html += continuationSeparator(current.lastText, line.text) + line.html;
      current.lastText = line.text;
    }
  }
  flush();
  return blocks.map(({ html, role }) => `<p${role === "prose" ? "" : ` data-reading-role="${role}"`}>${html}</p>`).join("");
}

export function matchesTelegramArticle({ baseUrl }) {
  return telegramHost(baseUrl);
}

export function adaptTelegramArticle({ html, title }) {
  const source = String(html || "");
  const document = parseDocument(source, { decodeEntities: true });
  const paragraphs = DomUtils.findAll((node) => node?.name === "p", document.children || []);

  let target = null;
  let lines = null;
  for (const paragraph of paragraphs) {
    const candidate = messageLines(paragraph);
    if (candidate.length < 2 || candidate.filter((line) => line.text).length < 2) continue;
    target = paragraph;
    lines = candidate;
    break;
  }

  if (!target || !lines) return { html: source, changed: false };

  if (title && lines.length > 1 && sameTitle(lines[0].text, title)) {
    lines = lines.slice(1);
    if (/^[-=~_]{3,}$/u.test(lines[0]?.text || "")) lines = lines.slice(1);
  }
  if (!lines.some((line) => line.text)) return { html: source, changed: false };

  const canonical = composeParagraphs(lines);
  const serialized = DomUtils.getInnerHTML(document);
  const original = DomUtils.getOuterHTML(target);
  const index = serialized.indexOf(original);
  if (index < 0) return { html: source, changed: false };

  return {
    html: serialized.slice(0, index) + canonical + serialized.slice(index + original.length),
    changed: true,
  };
}

// A Telegram post URL has a server-rendered embed view that carries the
// message text and a freshly signed media URL. Besides the canonical
// t.me/<channel>/<id>, accept the public preview path (t.me/s/<channel>/<id>)
// and private link path (t.me/c/<channel>/<id>); both normalize to an embed URL
// that can be requested repeatedly.
function telegramPostParts(value) {
  let parsed;
  try { parsed = new URL(value); } catch { return null; }
  if (!["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password) return null;
  if (!telegramHost(parsed.href)) return null;
  const parts = parsed.pathname.split("/").filter(Boolean);
  if (parts.length === 2) {
    const [channel, post] = parts;
    if (!/^[A-Za-z][A-Za-z0-9_]{1,31}$/.test(channel) || !/^[1-9]\d{0,11}$/.test(post)) return null;
    return { channel, post, privateChannel: null };
  }
  if (parts.length === 3 && parts[0].toLowerCase() === "s") {
    const [, channel, post] = parts;
    if (!/^[A-Za-z][A-Za-z0-9_]{1,31}$/.test(channel) || !/^[1-9]\d{0,11}$/.test(post)) return null;
    return { channel, post, privateChannel: null };
  }
  if (parts.length === 3 && parts[0].toLowerCase() === "c") {
    const [, channel, post] = parts;
    if (!/^[1-9]\d{0,15}$/.test(channel) || !/^[1-9]\d{0,11}$/.test(post)) return null;
    return { channel: null, post, privateChannel: channel };
  }
  return null;
}

export function telegramPostEmbedUrl(value) {
  const post = telegramPostParts(value);
  if (!post) return null;
  if (post.privateChannel) return `https://t.me/c/${post.privateChannel}/${post.post}?embed=1&mode=tme`;
  return `https://t.me/${post.channel}/${post.post}?embed=1&mode=tme`;
}

const TELEGRAM_MESSAGE_TAGS = new Set(["b", "strong", "i", "em", "u", "s", "del", "ins", "code", "a"]);
const TELEGRAM_DROPPED_TAGS = new Set(["script", "style", "template", "iframe", "object", "embed", "noscript"]);

const escapeHtml = (value) => String(value ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function safeTelegramHttps(value, base = "https://t.me/") {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || Array.from(trimmed).some((char) => char.codePointAt(0) <= 32 || char.codePointAt(0) === 127)) return null;
  try {
    const url = new URL(trimmed, base);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

function serializeTelegramMessage(node) {
  if (!node) return "";
  if (node.type === "text") return escapeHtml(node.data || "");
  if (node.type !== "tag") return "";
  const tag = String(node.name || "").toLowerCase();
  if (tag === "br") return "<br>";
  if (TELEGRAM_DROPPED_TAGS.has(tag)) return "";
  const children = (node.children || []).map(serializeTelegramMessage).join("");
  if (tag === "a") {
    const href = safeTelegramHttps(node.attribs?.href);
    return href ? `<a href="${escapeHtml(href)}">${children}</a>` : children;
  }
  if (TELEGRAM_MESSAGE_TAGS.has(tag)) {
    // Telegram renders emoji as an <i> with a background image; keep only its text.
    if (tag === "i" && /(?:^|\s)emoji(?:\s|$)/i.test(node.attribs?.class || "")) return children;
    return `<${tag}>${children}</${tag}>`;
  }
  return children;
}

function hasClassToken(node, token) {
  return String(node?.attribs?.class || "").split(/\s+/).includes(token);
}

function telegramVideoSources(video, base = "https://t.me/") {
  const sources = [];
  const add = (value) => {
    const url = safeTelegramHttps(value, base);
    if (url && !sources.includes(url)) sources.push(url);
  };
  add(video?.attribs?.src);
  for (const child of video?.children || []) {
    if (child?.type === "tag" && String(child.name || "").toLowerCase() === "source") add(child.attribs?.src);
  }
  return sources;
}

function telegramPostMatchKeys(embedUrl) {
  const post = embedUrl && telegramPostParts(embedUrl);
  if (!post) return null;
  if (post.privateChannel) {
    const key = `${post.privateChannel}/${post.post}`;
    return new Set([key, `c/${key}`]);
  }
  return new Set([`${post.channel}/${post.post}`]);
}

export function extractTelegramEmbed({ html, embedUrl } = {}) {
  const source = String(html || "");
  if (!source) return null;
  const document = parseDocument(source, { decodeEntities: true });
  const messages = DomUtils.findAll(node => hasClassToken(node, "tgme_widget_message") && node.attribs?.["data-post"], document.children);
  const keys = telegramPostMatchKeys(embedUrl);
  const message = keys && messages.find(node => keys.has(String(node.attribs["data-post"]).toLowerCase()));
  if (keys && messages.length && !message) return null;
  const nodes = message ? [message] : document.children;
  const textNode = DomUtils.findAll(
    (node) => node?.type === "tag" && hasClassToken(node, "tgme_widget_message_text"),
    nodes, true,
  )[0] || null;
  const textHtml = textNode ? (textNode.children || []).map(serializeTelegramMessage).join("").trim() : "";
  const hasText = Boolean(textOf(textHtml));

  const videos = [];
  for (const node of DomUtils.findAll(
    (child) => child?.type === "tag" && String(child.name || "").toLowerCase() === "video",
    nodes, true,
  )) {
    const sources = telegramVideoSources(node);
    if (!sources.length) continue;
    videos.push({
      sources,
      poster: safeTelegramHttps(node.attribs?.poster),
    });
  }
  if (!hasText && !videos.length) return null;

  const blocks = [];
  if (hasText) blocks.push(`<p>${textHtml}</p>`);
  for (const video of videos) {
    const [primary, ...alternates] = video.sources;
    const poster = video.poster ? ` poster="${escapeHtml(video.poster)}"` : "";
    const alternateSources = alternates.map((url) => `<source src="${escapeHtml(url)}">`).join("");
    blocks.push(`<video src="${escapeHtml(primary)}"${poster}>${alternateSources}</video>`);
  }

  const normalizedEmbedUrl = typeof embedUrl === "string" ? telegramPostEmbedUrl(embedUrl) : null;
  const baseUrl = normalizedEmbedUrl || "https://t.me/";
  return {
    source: "telegram-embed",
    videos,
    content: blocks.join(""),
    metadata: { url: baseUrl, baseUrl },
  };
}

// Telegram CDN media URLs carry a rotating token in the query string; the path
// is the stable identity of the file across signed refreshes.
export function telegramMediaIdentity(value, base = "https://t.me/") {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim(), base);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    if (/(?:^|\.)telesco\.pe$/i.test(url.hostname)) return `telesco:${url.pathname}`;
    return url.href;
  } catch {
    return null;
  }
}

// Choose the refreshed video for a portal. A known media identity (same CDN
// file with a new token) wins over the positional fallback, so multi-video
// posts and enclosure-only videos still select the right player.
export function pickTelegramVideo(videos, portal) {
  if (!Array.isArray(videos) || !videos.length) return null;
  const wanted = portal?.url || portal?.sources?.[0]?.url || "";
  if (wanted) {
    const exact = videos.find((video) => video?.sources?.includes(wanted));
    if (exact) return exact;
    const identity = telegramMediaIdentity(wanted);
    if (identity?.startsWith("telesco:")) {
      const matched = videos.find((video) => video?.sources?.some((source) => telegramMediaIdentity(source) === identity));
      if (matched) return matched;
    }
  }
  const index = Number.isInteger(portal?.videoIndex) && portal.videoIndex >= 0 ? portal.videoIndex : 0;
  return videos[index] || null;
}
