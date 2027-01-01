const MIME_EXTENSIONS = new Map([
  ["video/mp4", ".mp4"], ["video/webm", ".webm"], ["video/quicktime", ".mov"],
  ["video/x-matroska", ".mkv"], ["video/ogg", ".ogv"], ["video/mp2t", ".ts"],
  ["audio/mpeg", ".mp3"], ["audio/mp4", ".m4a"], ["audio/aac", ".aac"],
  ["audio/ogg", ".ogg"], ["audio/wav", ".wav"], ["audio/flac", ".flac"],
  ["audio/webm", ".webm"],
]);

export function mediaDownloadName(url, mimeType, kind = "video") {
  let name = "";
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      const last = parsed.pathname.split("/").filter(Boolean).pop() || "";
      try { name = decodeURIComponent(last); } catch { name = last; }
    }
  } catch { /* An invalid source still gets a safe fallback name. */ }
  name = name
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .replace(/^\.+/, "")
    .trim();
  if (!name) name = kind === "audio" ? "audio" : "video";
  const type = String(mimeType || "").split(";")[0].trim().toLowerCase();
  const extension = MIME_EXTENSIONS.get(type);
  if (extension && !name.toLowerCase().endsWith(extension)) name += extension;
  if (name.length > 120) {
    const suffix = extension && name.toLowerCase().endsWith(extension) ? extension : "";
    name = name.slice(0, 120 - suffix.length) + suffix;
  }
  return name;
}

export function mediaDownloadError(error) {
  switch (error?.code) {
    case "PERMISSION_DENIED":
      return "请在 ToolBox 权限中允许保存文件后重试。";
    case "NOT_DECLARED":
      return "当前工具包未声明保存文件权限，请重新导入最新版本。";
    case "SESSION_ENDED":
      return "当前页面已结束，请重新打开后再下载。";
    case "BUSY":
      return "系统文件窗口尚未结束，请稍后重试。";
    case "NOT_FOUND":
      return "无法写入所选位置，请重新选择。";
    case "CANCELLED":
      return "已取消下载。";
    case "FILE_TOO_LARGE":
      return "媒体超过 150 MB 保存上限，请使用外部浏览器打开下载。";
    default:
      return typeof error?.message === "string" && error.message ? error.message : "下载失败，请重试。";
  }
}
