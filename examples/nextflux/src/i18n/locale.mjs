export function resolveLocale(language) {
  const prefix = String(language || "zh").trim().toLowerCase().split(/[-_]/)[0];
  return new Map([["zh", "zh-CN"], ["tr", "tr-TR"], ["fr", "fr-FR"]]).get(prefix) || "en-US";
}
