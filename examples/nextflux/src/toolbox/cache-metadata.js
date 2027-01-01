import { Parser } from "htmlparser2";
import { imageSourceCandidates } from "./content.js";
import { smallImage, smallSource } from "../reading/inlineImage.mjs";

// 2: the cover skips tracking pixels, icons and other tiny images.
// 3: those rules look at whole folder and file names and every source.
// 4: exclude SVG/icon enclosures and tiny enclosure/body sources.
export const ARTICLE_METADATA_VERSION = 4;
export const currentArticleMetadata = (row) => row?.metadataVersion === ARTICLE_METADATA_VERSION && Array.isArray(row.coverSources);

// Keep the list's cleanTitle/extractTextFromHtml semantics without creating DOM nodes.
const OMIT_TEXT = new Set(["script", "style", "iframe", "object", "embed", "svg", "math", "template"]);
const OMIT_IMAGES = new Set(["script", "style", "iframe", "template"]);
const WHITESPACE = /\s+/g;
const PREVIEW_LENGTH = 300;

export function cachedBodyText(html, limit) {
  return parseMetadata(html, limit).text;
}

function parseMetadata(html, textLimit, findImage = false, baseUrl) {
  // Flatten once. Character-by-character concatenation otherwise leaves a
  // chain of cons strings alive for every preview in the worker index.
  const parts = [""];
  let length = 0;
  // Work in bounded chunks even for full articles with many short words.
  const chunks = [];
  function append(value, start, end) {
    if (end <= start || length >= textLimit) return;
    if (pendingSpace) {
      parts.push(" ");
      pendingSpace = false;
      if (++length >= textLimit) return;
    }
    const stop = Math.min(end, start + textLimit - length);
    parts.push(value.slice(start, stop));
    length += stop - start;
    if (parts.length >= 1024) {
      chunks.push(parts.join(""));
      parts.length = 1;
    }
  }
  let pendingSpace = false;
  let omittedTextDepth = 0;
  let omittedImageDepth = 0;
  let imageSources = [];
  const pictures = [];

  const parser = new Parser({
    onopentag(name, attributes) {
      if (OMIT_TEXT.has(name)) omittedTextDepth += 1;
      if (OMIT_IMAGES.has(name)) omittedImageDepth += 1;
      if (findImage && !omittedImageDepth && !imageSources.length) {
        if (name === "picture") pictures.push([]);
        if (name === "source" && pictures.length) pictures.at(-1).push(attributes);
        if (name === "img" && !smallImage(attributes)) imageSources = imageSourceCandidates(attributes, baseUrl, pictures.at(-1)).filter((source) => !smallSource(source));
      }
    },
    onclosetag(name) {
      if (name === "picture") pictures.pop();
      if (OMIT_TEXT.has(name)) omittedTextDepth -= 1;
      if (OMIT_IMAGES.has(name)) omittedImageDepth -= 1;
    },
    ontext(value) {
      if (omittedTextDepth || length >= textLimit) return;
      // Limit each search to the remaining preview when a text node is huge.
      // Entity callbacks may split words or whitespace across multiple calls.
      let start = 0;
      while (start < value.length && length < textLimit) {
        const end = Math.min(value.length, start + Math.max(512, textLimit - length));
        const block = value.slice(start, end);
        WHITESPACE.lastIndex = 0;
        let cursor = 0;
        let match;
        while (length < textLimit && (match = WHITESPACE.exec(block))) {
          append(block, cursor, match.index);
          pendingSpace = length > 0;
          cursor = WHITESPACE.lastIndex;
        }
        append(block, cursor, block.length);
        start = end;
      }
    },
  }, { xmlMode: false, decodeEntities: true });

  parser.end(html ? String(html) : "");
  const tail = parts.join("");
  return { text: chunks.length ? [...chunks, tail].join("") : tail, imageSources };
}

/**
 * Derive list-only fields in a static module Worker. Does not mutate the article,
 * create DOM nodes, execute article markup or load any of its resources.
 * previewText keeps the existing cleanText.slice(0, 300) UTF-16 length semantics.
 */
export function deriveArticleMetadata(article) {
  const { text: titleText } = parseMetadata(article?.title, Infinity);
  const content = article?.content;
  const enclosure = content && Array.isArray(article?.enclosures)
    ? article.enclosures.find((item) => typeof item?.mime_type === "string" && /^image\/(?!svg\+xml|x-icon|vnd\.microsoft\.icon)/i.test(item.mime_type))
    : null;
  const { text: previewText, imageSources } = parseMetadata(content, PREVIEW_LENGTH, true, article?.url);
  const candidates = [enclosure?.url, ...imageSources].filter((source) => typeof source === "string" && source && !smallSource(source));
  const coverSources = content ? imageSourceCandidates({
    "data-image-candidates": JSON.stringify(candidates),
  }, article?.url) : [];

  return {
    titleText,
    previewText,
    coverUrl: coverSources[0] || null,
    coverSources,
    metadataVersion: ARTICLE_METADATA_VERSION,
  };
}
