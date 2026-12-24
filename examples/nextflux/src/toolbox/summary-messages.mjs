import { boardInputPolicy, measureText } from "./ai-context.mjs";

export function summaryMessages(prompt, title, text, settings, onShortened) {
  const { budget, unit } = boardInputPolicy(settings);
  const header = `Please summarize this article:\n\nTitle: ${title}\n\n`;
  const remaining = budget - measureText(prompt, unit) - measureText(header, unit);
  if (remaining <= 0) throw new Error("提示词或标题过长，请缩短提示词或调整上下文容量。");
  if (measureText(text, unit) > remaining) {
    // Cut on a Unicode boundary, counting the truncation marker as input too.
    let end = 0;
    let left = remaining - measureText("…", unit);
    for (const character of text) {
      const size = character.length === 2 ? 4 : character.charCodeAt(0) < 128 ? 1 : character.charCodeAt(0) < 2048 ? 2 : 3;
      left -= unit === "utf8" ? size : character.length;
      if (left < 0) break;
      end += character.length;
    }
    if (!end) throw new Error("正文可用空间不足，请缩短提示词或调整上下文容量。");
    onShortened?.();
    text = text.slice(0, end) + "…";
  }
  return [{ role: "system", content: prompt }, { role: "user", content: header + text }];
}
