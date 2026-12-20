import { createHighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import latte from "shiki/themes/catppuccin-latte.mjs";
import githubDark from "shiki/themes/github-dark.mjs";

// Static import paths let Vite omit unused grammars from offline packages.
const bundledLanguages = {
  javascript: () => import("shiki/langs/javascript.mjs"),
  typescript: () => import("shiki/langs/typescript.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  java: () => import("shiki/langs/java.mjs"),
  kotlin: () => import("shiki/langs/kotlin.mjs"),
  swift: () => import("shiki/langs/swift.mjs"),
  c: () => import("shiki/langs/c.mjs"),
  cpp: () => import("shiki/langs/cpp.mjs"),
  csharp: () => import("shiki/langs/csharp.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  ruby: () => import("shiki/langs/ruby.mjs"),
  php: () => import("shiki/langs/php.mjs"),
  dart: () => import("shiki/langs/dart.mjs"),
  lua: () => import("shiki/langs/lua.mjs"),
  scala: () => import("shiki/langs/scala.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  shellscript: () => import("shiki/langs/shellscript.mjs"),
  powershell: () => import("shiki/langs/powershell.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  jsonc: () => import("shiki/langs/jsonc.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
  toml: () => import("shiki/langs/toml.mjs"),
  xml: () => import("shiki/langs/xml.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  scss: () => import("shiki/langs/scss.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
  dockerfile: () => import("shiki/langs/dockerfile.mjs"),
  nginx: () => import("shiki/langs/nginx.mjs"),
  ini: () => import("shiki/langs/ini.mjs"),
  graphql: () => import("shiki/langs/graphql.mjs"),
  vue: () => import("shiki/langs/vue.mjs"),
  regexp: () => import("shiki/langs/regexp.mjs"),
};
const aliases = {
  js: "javascript", ts: "typescript", py: "python", rb: "ruby", rs: "rust",
  kt: "kotlin", sh: "shellscript", bash: "shellscript", shell: "shellscript",
  zsh: "shellscript", yml: "yaml", cs: "csharp", "c#": "csharp", "c++": "cpp",
  docker: "dockerfile", ps1: "powershell", gql: "graphql",
};

// Reuse one fine-grained highlighter per reading session; languages remain lazy.
// https://shiki.style/guide/best-performance
let highlighterPromise;
self.addEventListener("message", async ({ data }) => {
  if (data.type !== "highlight:run") return;
  try {
    highlighterPromise ||= createHighlighterCore({ themes: [latte, githubDark], langs: [], engine: createJavaScriptRegexEngine({ forgiving: true }) });
    const highlighter = await highlighterPromise;
    const key = String(data.language).toLowerCase();
    const name = Object.hasOwn(aliases, key) ? aliases[key] : key;
    const lang = Object.hasOwn(bundledLanguages, name) ? name : "text";
    if (lang !== "text" && !highlighter.getLoadedLanguages().includes(lang)) await highlighter.loadLanguage(bundledLanguages[lang]);
    const html = highlighter.codeToHtml(data.code, { lang, themes: { light: "catppuccin-latte", dark: "github-dark" } }).replace('class="shiki', 'class="overflow-x-auto pt-12 shiki');
    self.postMessage({ type: "highlight:result", id: data.id, html });
  } catch { self.postMessage({ type: "highlight:error", id: data.id }); }
});
