// Shared checks for the NextFlux CSS design audit (P1).
//
// The baseline is a transition ledger: existing literal values, !important
// declarations and duplicate class definitions are allowed by count/file set;
// anything new fails. Regenerate it with scripts/update-design-audit.mjs only
// when a refactor intentionally removes or rewrites legacy rules.

import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import postcss from "postcss";

export const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const ALLOWLIST_PATH = join(PROJECT_ROOT, "test/design-audit.allowlist.json");
export const TOKEN_FILE = "src/design/tokens.css";

const CSS_WIDE = new Set(["inherit", "initial", "unset", "revert", "revert-layer"]);
const COLOR_KEYWORDS = new Set(["transparent", "currentcolor", "none"]);
const GUARDED = {
  "font-size": "text",
  "border-radius": "radius",
  "z-index": "z",
  "transition-duration": "dur",
};
// A raw length inside a guarded value is a literal even when wrapped in calc().
const RAW_UNIT = /\d(?:\.\d+)?(?:px|rem|em|%|vh|vw|dvh|dvw|svh|lvh|ch|ex|pt|pc|cm|mm|in|deg|s|ms)\b/i;
const COLOR_PROPERTIES = new Set([
  "color", "background", "background-color", "background-image", "border", "border-color",
  "border-top-color", "border-right-color", "border-bottom-color", "border-left-color",
  "outline", "outline-color", "box-shadow", "text-shadow", "fill", "stroke",
  "caret-color", "accent-color", "column-rule-color", "text-decoration-color",
  "text-emphasis-color", "scrollbar-color", "flood-color", "lighting-color", "stop-color",
]);
const COLOR_FUNCTION = /\b(?:rgba?|hsla?|hwb|oklch|oklab|lch|lab|color)\(/i;
const HEX_COLOR = /#[0-9a-fA-F]{3,8}\b/;
const NAMED_COLORS = new Set((
  "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown " +
  "burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan " +
  "darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid " +
  "darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet " +
  "deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro " +
  "ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki " +
  "lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow " +
  "lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray " +
  "lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine " +
  "mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise " +
  "mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab " +
  "orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru " +
  "pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown " +
  "seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan " +
  "teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen"
).split(/\s+/));

export function cssFiles(root = PROJECT_ROOT) {
  const files = [];
  const visit = (directory) => {
    for (const name of readdirSync(directory)) {
      const path = join(directory, name);
      if (statSync(path).isDirectory()) visit(path);
      else if (name.endsWith(".css")) {
        const rel = relative(root, path).split(sep).join("/");
        if (rel.startsWith("src/")) files.push(rel);
      }
    }
  };
  visit(join(root, "src"));
  return files.sort();
}

export const posix = (path) => path.split(sep).join("/");
export const normalizeValue = (value) => String(value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
const cleanSelector = (selector) => selector.replace(/\/\*[\s\S]*?\*\//g, "");
// A class inside :not() is an exclusion, not an owner of the rule. Remove it
// so component files can say `.switch:not(.nf-set-row)` without claiming the
// shared row class.
function ownedSelector(selector) {
  let result = cleanSelector(selector);
  let previous;
  do {
    previous = result;
    result = result.replace(/:not\((?:[^()]|\([^()]*\))*\)/g, "");
  } while (result !== previous);
  return result;
}

function hasNamedColor(value) {
  // `var(--ds-tone-purple)` mentions "purple" in a token name, not as a
  // colour keyword. Strip token references and urls before scanning.
  const cleaned = value.replace(/var\([^)]*\)/gi, " ").replace(/url\([^)]*\)/gi, " ");
  for (const match of cleaned.matchAll(/[a-zA-Z]+/g)) {
    const word = match[0].toLowerCase();
    if (NAMED_COLORS.has(word) && !COLOR_KEYWORDS.has(word)) return true;
  }
  return false;
}

export function literalViolation(prop, value) {
  const property = prop.toLowerCase();
  const raw = String(value ?? "").trim();
  const normalized = normalizeValue(raw);
  if (GUARDED[property]) {
    if (CSS_WIDE.has(normalized)) return null;
    if (property === "z-index" && normalized === "auto") return null;
    // Component-internal stacking inside an isolation context is explicitly
    // allowed by the spec (§4.1): only -1..3 stay as raw integers.
    if (property === "z-index" && /^-?\d+$/.test(normalized) && Number(normalized) >= -3 && Number(normalized) <= 3) return null;
    // Removing a radius (e.g. a full-width row inside a group) is a reset.
    if (property === "border-radius" && normalized === "0") return null;
    // Guarded values must be built from --ds-* tokens. calc()/min()/max()/
    // clamp() and private scale multipliers are fine; raw lengths are not.
    const family = GUARDED[property];
    const hasToken = new RegExp(`var\\(\\s*--ds-${family}-`, "i").test(raw);
    const hasRawUnit = RAW_UNIT.test(raw);
    return hasToken && !hasRawUnit ? null : { category: property, value: normalized };
  }
  if (COLOR_PROPERTIES.has(property) || property.startsWith("--")) {
    if (COLOR_KEYWORDS.has(normalized) || CSS_WIDE.has(normalized)) return null;
    if (HEX_COLOR.test(raw) || COLOR_FUNCTION.test(raw) || hasNamedColor(raw)) {
      return { category: "color", value: normalized };
    }
  }
  return null;
}

function parse(file) {
  return postcss.parse(readFileSync(join(PROJECT_ROOT, file), "utf8"), { from: join(PROJECT_ROOT, file) });
}

export function analyze() {
  const duplicates = new Map();
  const literals = {};
  const important = {};
  for (const file of cssFiles()) {
    const root = parse(file);
    root.walkRules((rule) => {
      const parent = rule.parent;
      if (parent?.type === "atrule" && /keyframes$/i.test(parent.name)) return;
      for (const selector of rule.selectors) {
        for (const match of ownedSelector(selector).matchAll(/\.(-?[_a-zA-Z][_a-zA-Z0-9-]*)/g)) {
          if (!duplicates.has(match[1])) duplicates.set(match[1], new Set());
          duplicates.get(match[1]).add(file);
        }
      }
    });
    if (file === TOKEN_FILE) continue;
    root.walkDecls((decl) => {
      const value = normalizeValue(decl.value);
      const literal = literalViolation(decl.prop, decl.value);
      if (literal) {
        literals[file] ??= {};
        literals[file][literal.category] ??= {};
        literals[file][literal.category][value] = (literals[file][literal.category][value] ?? 0) + 1;
      }
      if (decl.important) {
        important[file] ??= {};
        important[file][decl.prop.toLowerCase()] ??= {};
        important[file][decl.prop.toLowerCase()][value] = (important[file][decl.prop.toLowerCase()][value] ?? 0) + 1;
      }
    });
  }
  const duplicateClasses = {};
  for (const [name, files] of [...duplicates].sort(([a], [b]) => a.localeCompare(b))) {
    if (files.size > 1) duplicateClasses[name] = [...files].sort();
  }
  return { duplicates: duplicateClasses, literals, important };
}

export function loadAllowlist(path = ALLOWLIST_PATH) {
  if (!existsSync(path)) return { duplicates: {}, literals: {}, important: {} };
  return JSON.parse(readFileSync(path, "utf8"));
}

export function saveAllowlist(data, path = ALLOWLIST_PATH) {
  writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
}

export function compareToAllowlist(actual, allowed) {
  const violations = [];
  for (const [name, files] of Object.entries(actual.duplicates)) {
    const permitted = allowed.duplicates?.[name];
    if (!permitted) {
      violations.push(`duplicate class .${name}: ${files.join(", ")}`);
      continue;
    }
    const extra = files.filter((file) => !permitted.includes(file));
    if (extra.length) violations.push(`duplicate class .${name} gained files: ${extra.join(", ")}`);
  }
  for (const kind of ["literals", "important"]) {
    for (const [file, groups] of Object.entries(actual[kind])) {
      for (const [category, values] of Object.entries(groups)) {
        for (const [value, count] of Object.entries(values)) {
          const limit = allowed[kind]?.[file]?.[category]?.[value] ?? 0;
          if (count > limit) violations.push(`${kind} ${file}: ${category}: ${value} (${count} > allowance ${limit})`);
        }
      }
    }
  }
  return violations;
}
