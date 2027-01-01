import { Parser } from "htmlparser2";
import { cleanAttributes, safeContentUrl } from "../toolbox/content.js";
import { ALLOWED_TAGS, BLOCK_TAGS, DROP_CONTENT } from "./schema.mjs";
import { analyzeArticle } from "./analyze.mjs";
import { mediaPosterSources, mediaSourceCandidates } from "./media-sources.mjs";
import { createNormalizationPlan, hasSentenceTerminal, normalizeParagraphLeadingText, paragraphPresentation, semanticizeElement, shouldPreserveTextBreaks, shouldRemoveStandaloneNoise } from "./normalize.mjs";
import { SERVER_BASE } from "../toolbox/server.mjs";
import { lazyYoutubeEmbed, youtubeEmbedSource } from "./embedded-video.mjs";

const INPUT_CHUNK = 2048;
const BATCH_NODES = 96;
const BATCH_TEXT = 16 * 1024;
const SMALL_SOURCE_BYTES = 16 * 1024;
const SMALL_BATCH_NODES = 512;
const SMALL_BATCH_TEXT = 64 * 1024;
const SMALL_BATCH_MS = 24;
const mediaUrl = (source, base) => safeContentUrl(source, /^\/(?:proxy\/|media\/v1\/)/.test(source || "") ? SERVER_BASE : base);
const hasSentencePunctuation = (text) => /[。！？!?]|\.(?=\s|$|["'”’」』】）])/u.test(text);

// A flat, already-sanitized tree stream. No DOM parser or HTML serialization is
// involved, so malformed markup cannot become executable when inserted later.
// Pulling one bounded batch at a time also bounds the worker/main-thread queue.
export function createReadingParser(html, baseUrl, title, { telegram = false } = {}) {
  const source = typeof html === "string" ? html : "";
  const youtubeIframeIds = new Set();
  if (source.includes("rll-youtube-player")) {
    for (const match of source.matchAll(/<iframe\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi)) {
      const embedded = youtubeEmbedSource(match[1]);
      if (embedded) youtubeIframeIds.add(embedded.videoId);
    }
  }
  const analysis = analyzeArticle(source, { countWords: true, title, telegram });
  const normalization = createNormalizationPlan(analysis);
  let offset = 0, nextId = 1, ended = false;
  let linkDepth = 0;
  const openParagraphs = [];
  const pending = [];
  const smallSource = source.length <= SMALL_SOURCE_BYTES;
  const stack = [{ id: 0, tag: null, parentTag: null, blocked: false, depth: 0, layoutProtected: false, textLength: 0, linkTextLength: 0, textPreview: "", hasMedia: false, childElements: [], hasBlockChild: false }];
  let queuedText = 0;
  const emit = (operation) => { pending.push(operation); queuedText += operation.text?.length || 0; };
  let textTail = "", textParent = 0, textPreserveBreaks = false;
  const emitDisplayText = (parent, text, preserveBreaks = false) => {
    // Older WebViews only recognize keycaps with VS16 before the enclosing mark.
    // This is a display stream; stored HTML, attributes and literal code stay raw.
    const display = text.includes("\u20e3") ? text.replace(/([0-9#*])\ufe0f?\u20e3\ufe0f?/gu, "$1\ufe0f\u20e3") : text;
    for (let index = 0; index < display.length; index += INPUT_CHUNK) {
      emit({ type: "text", parent, text: display.slice(index, index + INPUT_CHUNK), preserveBreaks });
    }
  };
  const flushText = () => { emitDisplayText(textParent, textTail, textPreserveBreaks); textTail = ""; textPreserveBreaks = false; };
  const openCodeLine = (code) => {
    code.lineId = nextId++;
    emit({ type: "element", id: code.lineId, parent: code.parent, tag: "span", attrs: {}, codeLine: true });
  };
  const appendCode = (code, text) => {
    code.parts.push(text);
    const lines = text.split("\n");
    for (let index = 0; index < lines.length; index += 1) {
      if (index) {
        emit({ type: "text", parent: code.parent, text: "\n" });
        openCodeLine(code);
      }
      for (let start = 0; start < lines[index].length; start += INPUT_CHUNK) emit({ type: "text", parent: code.lineId, text: lines[index].slice(start, start + INPUT_CHUNK) });
    }
  };
  // Semantic classification needs the complete sibling set, which is only
  // known when the parent closes. Record lightweight child metadata while
  // streaming, then emit a late blockify operation that preserves mounted text.
  const recordChild = (parent, entry) => {
    if (!parent?.id) return;
    const child = {
      id: entry.id, tag: entry.tag, textLength: 0, text: "",
      hasBlockChild: false, hasMedia: false, childElements: entry.childElements,
    };
    parent.childElements.push(child);
    entry.parentChildRecord = child;
    if (BLOCK_TAGS.has(entry.tag) || entry.tag === "img") parent.hasBlockChild = true;
  };
  const finishChildRecord = (entry) => {
    if (!entry?.parentChildRecord) return;
    Object.assign(entry.parentChildRecord, {
      textLength: entry.textLength,
      text: entry.textPreview,
      hasBlockChild: entry.hasBlockChild,
      hasMedia: entry.hasMedia,
      childElements: entry.childElements,
    });
  };
  const semanticizeChildren = (entry) => {
    if (!entry?.childElements?.length) return;
    for (let siblingIndex = 0; siblingIndex < entry.childElements.length; siblingIndex += 1) {
      const child = entry.childElements[siblingIndex];
      if (!child.id) continue;
      const semantic = semanticizeElement({
        tag: child.tag,
        textLength: child.textLength,
        text: child.text,
        childElements: child.childElements,
        parentTag: entry.tag,
        parentChildElements: entry.childElements,
        parentTextLength: entry.textLength,
        hasBlockChild: child.hasBlockChild,
        hasMedia: child.hasMedia,
        siblingIndex,
      });
      if (semantic) emit({ type: "blockify", id: child.id, tag: semantic.tag, role: semantic.role });
    }
  };
  const parser = new Parser({
    onopentag(tag, attributes) {
      flushText();
      const parent = stack.at(-1);
      const entry = { tag, parentTag: parent.tag, id: parent.id, blocked: parent.blocked || DROP_CONTENT.has(tag), depth: parent.depth, media: parent.media, code: parent.code, literalText: parent.literalText || tag === "code", layoutProtected: parent.layoutProtected || ["pre","code","table","thead","tbody","tfoot","tr","th","td","ul","ol","li","blockquote"].includes(tag), textLength: 0, linkTextLength: 0, textPreview: "", hasMedia: false, childElements: [], hasBlockChild: false, displayStarted: false, hasSentenceTerminal: false };
      stack.push(entry);
      if (parent.ownsMedia && ["audio", "video"].includes(parent.media.kind) && tag === "source") parent.media.rawSources.push(attributes);
      if (entry.blocked) return;
      if (tag === "div") {
        const embedded = lazyYoutubeEmbed(attributes);
        if (embedded && !youtubeIframeIds.has(embedded.videoId)) {
          entry.blocked = true;
          entry.media = { id: nextId++, parent: parent.id, kind: "iframe", url: embedded.embedUrl, attributes: {}, rawSources: [] };
          entry.ownsMedia = true;
          for (const ancestor of stack) ancestor.hasMedia = true;
          return;
        }
      }
      entry.picture = parent.picture;
      if (tag === "picture") { entry.picture = []; return; }
      if (tag === "source" && entry.picture) { entry.picture.push(attributes); return; }
      if (parent.code) {
        if (tag === "code") {
          const attrs = cleanAttributes(tag, attributes, baseUrl);
          if (attrs.class) parent.code.language = attrs.class.replace(/^(language-|lang-)/, "");
        }
        if (tag === "br") appendCode(parent.code, "\n");
        return;
      }
      if (["iframe", "audio", "video"].includes(tag)) {
        entry.blocked = true;
        entry.media = { id: nextId++, parent: parent.id, kind: tag, url: mediaUrl(attributes.src, baseUrl), attributes, rawSources: [] };
        entry.ownsMedia = true;
        for (const ancestor of stack) ancestor.hasMedia = true;
        return;
      }
      if (!ALLOWED_TAGS.has(tag)) return;
      entry.id = nextId++;
      entry.depth += 1;
      if (tag === "a") { entry.countsLink = true; linkDepth += 1; }
      if (tag === "p") openParagraphs.push(entry);
      const attrs = cleanAttributes(tag, attributes, baseUrl, entry.picture);
      entry.attrs = attrs;
      recordChild(parent, entry);
      if (tag === "img") {
        for (const ancestor of stack) ancestor.hasMedia = true;
        const paragraph = openParagraphs.at(-1) || null;
        if (paragraph) emit({ type: "blockify", id: paragraph.id });
        if (parent.tag === "a" && parent.attrs?.href) {
          if (!parent.linkWithImage) emit({ type: "blockify", id: parent.id });
          parent.linkWithImage = true;
        }
        emit({ type: "image", id: entry.id, parent: parent.id, attrs });
        return;
      }
      if (tag === "pre") {
        entry.code = { id: entry.id, parent: nextId++, parts: [], language: "text" };
        entry.ownsCode = true;
        emit({ type: "element", id: entry.id, parent: parent.id, tag, attrs, block: true, codeBlock: true });
        emit({ type: "element", id: entry.code.parent, parent: entry.id, tag: "code", attrs: {} });
        openCodeLine(entry.code);
        return;
      }
      emit({ type: "element", id: entry.id, parent: parent.id, tag, attrs, block: BLOCK_TAGS.has(tag) });
    },
    ontext(text) {
      const parent = stack.at(-1);
      if (parent.blocked || !text) return;
      const paragraph = openParagraphs.at(-1) || null;
      let displayText = text;
      if (paragraph) {
        displayText = normalizeParagraphLeadingText(displayText, {
          started: paragraph.displayStarted,
          protectedText: paragraph.layoutProtected,
        });
        if (displayText) paragraph.displayStarted = true;
        if (!paragraph.layoutProtected && !paragraph.hasSentenceTerminal && hasSentenceTerminal(displayText)) paragraph.hasSentenceTerminal = true;
      }
      const normalized = displayText.replace(/\s+/g, " ").trim();
      if (normalized) {
        const insideLink = linkDepth > 0;
        for (let index = 1; index < stack.length; index += 1) {
          const entry = stack[index];
          if (entry.blocked) continue;
          entry.textLength += normalized.length;
          if (insideLink) entry.linkTextLength += normalized.length;
          if (entry.textPreview.length < 192) {
            const joined = entry.textPreview ? `${entry.textPreview} ${normalized}` : normalized;
            entry.textPreview = joined.length > 192 ? joined.slice(0, 192) : joined;
          }
        }
      }
      if (parent.code) { appendCode(parent.code, text); return; }
      if (!parent.literalText) {
        const combined = textTail + displayText;
        const preserveBreaks = shouldPreserveTextBreaks(combined, parent.layoutProtected, normalization);
        // Hold at most three code units across entities and tokenizer chunks.
        // Flush at markup boundaries so differently styled text is not rewritten.
        const tailCode = combined.charCodeAt(combined.length - 1);
        textTail = tailCode === 0x20e3 || tailCode === 0xfe0f || (tailCode >= 0x30 && tailCode <= 0x39) ||
          tailCode === 0x23 || tailCode === 0x2a
          ? combined.match(/[0-9#*](?:\ufe0f\u20e3?|\u20e3\ufe0f?)?$/u)?.[0] || ""
          : "";
        textParent = parent.id;
        textPreserveBreaks = preserveBreaks;
        emitDisplayText(parent.id, combined.slice(0, combined.length - textTail.length), preserveBreaks);
        return;
      }
      // Text callbacks may span tokenizer chunks (entities/raw text). Split them
      // as well, including huge articles containing one uninterrupted text node.
      for (let index = 0; index < displayText.length; index += INPUT_CHUNK) {
        emit({ type: "text", parent: parent.id, text: displayText.slice(index, index + INPUT_CHUNK) });
      }
    },
    onclosetag() {
      flushText();
      const entry = stack.pop();
      if (openParagraphs.at(-1) === entry) openParagraphs.pop();
      if (entry.countsLink) linkDepth -= 1;
      finishChildRecord(entry);
      semanticizeChildren(entry);
      if (entry.code && !entry.ownsCode && /^(p|div|h[1-6])$/.test(entry.tag) && !entry.blocked) appendCode(entry.code, "\n");
      if (entry.ownsMedia) {
        const { attributes, rawSources, ...media } = entry.media;
        if (media.kind !== "audio") media.posterSources = mediaPosterSources(attributes, baseUrl);
        if (["audio", "video"].includes(media.kind)) {
          media.sources = mediaSourceCandidates(attributes, rawSources, baseUrl);
          media.url = media.sources[0]?.url || null;
        }
        emit({ type: "media", ...media });
      }
      if (entry.ownsCode) emit({ type: "code", id: entry.id, code: entry.code.parts.join(""), language: entry.code.language });
      if (entry.linkWithImage) emit({ type: "imageLink", parent: entry.id, id: nextId++, href: entry.attrs.href });
      const presentation = paragraphPresentation({
        tag: entry.tag,
        protectedText: entry.layoutProtected,
        hasSentence: entry.hasSentenceTerminal,
        role: entry.attrs?.["data-reading-role"],
        text: entry.textPreview,
        textLength: entry.textLength,
        linkTextLength: entry.linkTextLength,
      });
      if (entry.id && presentation) emit({ type: "paragraphStyle", id: entry.id, ...presentation });
      if (entry.id && shouldRemoveStandaloneNoise({
        tag: entry.tag, text: entry.textPreview, textLength: entry.textLength,
        hasMedia: entry.hasMedia, plan: normalization,
      })) {
        emit({ type: "remove", id: entry.id, preserveBoundary: !BLOCK_TAGS.has(entry.tag) });
      }
    },
    onend() { flushText(); },
  }, { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true, xmlMode: false });
  return {
    analysis,
    normalization,
    next() {
      const start = performance.now();
      const nodeLimit = smallSource ? SMALL_BATCH_NODES : BATCH_NODES;
      const textLimit = smallSource ? SMALL_BATCH_TEXT : BATCH_TEXT;
      const timeLimit = smallSource ? SMALL_BATCH_MS : 8;
      while (!ended && pending.length < nodeLimit && queuedText < textLimit && performance.now() - start < timeLimit) {
        if (offset < source.length) {
          const end = smallSource ? source.length : Math.min(source.length, offset + INPUT_CHUNK);
          parser.write(source.slice(offset, end));
          offset = end;
        } else { parser.end(); ended = true; }
      }
      const operations = pending.splice(0, nodeLimit);
      for (const operation of operations) queuedText -= operation.text?.length || 0;
      return { operations, done: ended && pending.length === 0 };
    },
  };
}
