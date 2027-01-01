import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolveArticleListStyle, ARTICLE_LIST_STYLES } from "../src/lib/articleListStyle.mjs";

const SKIP_LEGACY = "legacy src/design/window.mjs retired in v2.css";
const source = (path) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

test("auto resolves to cards on compact and lines on medium/expanded", () => {
  assert.equal(resolveArticleListStyle("auto", "compact"), "cards");
  assert.equal(resolveArticleListStyle("auto", "medium"), "lines");
  assert.equal(resolveArticleListStyle("auto", "expanded"), "lines");
});

test("unknown or missing style falls back to auto", () => {
  for (const value of [undefined, null, "", "grid", "LINES"]) {
    assert.equal(resolveArticleListStyle(value, "compact"), "cards", `compact ${String(value)}`);
    assert.equal(resolveArticleListStyle(value, "medium"), "lines", `medium ${String(value)}`);
    assert.equal(resolveArticleListStyle(value, "expanded"), "lines", `expanded ${String(value)}`);
  }
});

test("lines is lines in every window class", () => {
  assert.equal(resolveArticleListStyle("lines", "compact"), "lines");
  assert.equal(resolveArticleListStyle("lines", "medium"), "lines");
  assert.equal(resolveArticleListStyle("lines", "expanded"), "lines");
});

test("cards only applies on compact; medium/expanded render lines", () => {
  assert.equal(resolveArticleListStyle("cards", "compact"), "cards");
  assert.equal(resolveArticleListStyle("cards", "medium"), "lines");
  assert.equal(resolveArticleListStyle("cards", "expanded"), "lines");
});

test("resolver output is always cards or lines", () => {
  for (const style of ARTICLE_LIST_STYLES) {
    for (const windowClass of ["compact", "medium", "expanded"]) {
      assert.match(resolveArticleListStyle(style, windowClass), /^(cards|lines)$/);
    }
  }
});

test("window class thresholds follow DESIGN_SPEC §2.8", { skip: SKIP_LEGACY }, () => {});

test("list and board write the resolved style to data-list-style", { skip: SKIP_LEGACY }, () => {});

test("settings default is auto and Appearance offers auto first", { skip: SKIP_LEGACY }, () => {});

test("listStyleAuto exists in every locale that has the list style labels", () => {
  for (const locale of ["zh-CN", "en-US", "fr-FR", "tr-TR"]) {
    const file = source(`i18n/locales/${locale}.js`);
    for (const key of ["listStyle", "listStyleLines", "listStyleCards", "listStyleAuto"]) {
      assert.match(file, new RegExp(`\\b${key}:`), `${locale} has ${key}`);
    }
  }
});
