// 窗口分级断点（DESIGN_SPEC §2.8）。CSS 媒体查询与 JS 共用这两个数字。
export const WINDOW_MEDIUM_MIN = 600;
export const WINDOW_EXPANDED_MIN = 840;

export function windowClassForWidth(width) {
  if (width >= WINDOW_EXPANDED_MIN) return "expanded";
  if (width >= WINDOW_MEDIUM_MIN) return "medium";
  return "compact";
}
