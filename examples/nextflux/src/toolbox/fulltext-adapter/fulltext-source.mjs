import { fetchWebDocument } from "../../reading/extractors/source.mjs";
const STRUCTURE_DROP = "script,style,noscript,template,svg,canvas,iframe,object,embed,form,input,textarea,select,button";
const fail = (code, message) => Object.assign(new Error(message), { code });

function safeToken(value) {
  return typeof value === "string" && value.length <= 48 && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(value) && !/[0-9a-f]{10,}/i.test(value);
}
function hint(el) {
  const tag = el.tagName.toLowerCase();
  if (safeToken(el.id)) return `${tag}#${CSS.escape(el.id)}`;
  const classes = [...el.classList].filter(safeToken).slice(0, 3);
  return tag + classes.map(v => "." + CSS.escape(v)).join("");
}
export function inspectSelector(html, selector) {
  if (typeof selector !== "string" || !selector.trim() || selector.length > 800 || /[\r\n{}]/.test(selector)) throw fail("INVALID_RULE", "AI 返回的采集规则无效。");
  const doc = new DOMParser().parseFromString(html, "text/html");
  let nodes; try { nodes = [...doc.querySelectorAll(selector)]; } catch { throw fail("INVALID_RULE", "AI 返回的 CSS 选择器无法解析。"); }
  const text = nodes.map(n => n.textContent || "").join(" ").replace(/\s+/g, " ").trim();
  return {
    matches: nodes.length,
    textChars: text.length,
    paragraphs: nodes.reduce((n, el) => n + el.querySelectorAll("p").length, 0),
    breaks: nodes.reduce((n, el) => n + el.querySelectorAll("br").length, 0),
    listItems: nodes.reduce((n, el) => n + el.querySelectorAll("li").length, 0),
    headings: nodes.reduce((n, el) => n + el.querySelectorAll("h1,h2,h3,h4,h5,h6").length, 0),
    figures: nodes.reduce((n, el) => n + el.querySelectorAll("figure").length, 0),
    captions: nodes.reduce((n, el) => n + el.querySelectorAll("figcaption").length, 0),
    images: nodes.reduce((n, el) => n + el.querySelectorAll("img").length, 0),
  };
}
export function summarizeHtmlStructure(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll(STRUCTURE_DROP).forEach(node => node.remove());
  // Accumulate counters in one traversal, not seven subtree scans and a
  // textContent allocation per candidate. Keep only the best row per selector.
  const best = new Map();
  const fields = ["textChars", "p", "br", "li", "headings", "figure", "figcaption", "img"];
  let index = 0;
  function visit(el) {
    const row = { index: index++, textChars: 0, p: 0, br: 0, li: 0, headings: 0, figure: 0, figcaption: 0, img: 0 };
    for (let child = el.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 3) row.textChars += child.data.replace(/\s+/g, " ").trim().length;
      if (child.nodeType !== 1) continue;
      const sub = visit(child);
      for (const field of fields) row[field] += sub[field];
      const name = child.localName;
      if (/^h[1-6]$/.test(name)) row.headings++;
      else if (fields.includes(name) && name !== "textChars") row[name]++;
    }
    if (row.textChars >= 120 && el.matches("article,main,[role=main],section,div")) {
      const key = hint(el);
      if (!best.has(key) || row.textChars >= best.get(key).textChars) best.set(key, row);
    }
    return row;
  }
  visit(doc.body);
  const lines = [...best].sort(([,a], [,b]) => b.textChars - a.textChars || a.index - b.index)
    .map(([key, r]) => `${key} | text=${r.textChars} | p=${r.p} | br=${r.br} | li=${r.li} | headings=${r.headings} | figure=${r.figure} | caption=${r.figcaption} | img=${r.img}`);
  const title = (doc.querySelector("title")?.textContent || "").replace(/\s+/g, " ").trim().slice(0, 180);
  return `PAGE_TITLE: ${title}\nCANDIDATE_CONTAINERS:\n` + lines.join("\n");
}
export async function fetchSourceSnapshot(url, network = () => globalThis.window?.ToolBox?.network) {
  const source = await fetchWebDocument(url, network);
  return { ...source, structure: summarizeHtmlStructure(source.html) };
}
