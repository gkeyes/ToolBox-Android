// 文章列表样式解析（DESIGN_SPEC §2.8「auto 列表样式解析」）。
// 纯函数，与 window class 的来源解耦，便于单测。
//
// - "auto"（及未知/缺省）：compact → cards；medium / expanded → lines
// - "lines"：所有窗口都是 lines
// - "cards"：仅 compact 生效；medium / expanded 仍按 lines 渲染
export const ARTICLE_LIST_STYLES = ["auto", "lines", "cards"];

export function resolveArticleListStyle(articleListStyle, windowClass) {
  const compact = windowClass === "compact";
  if (articleListStyle === "lines") return "lines";
  if (articleListStyle === "cards") return compact ? "cards" : "lines";
  return compact ? "cards" : "lines";
}
