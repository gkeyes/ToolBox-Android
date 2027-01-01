// Miniflux icon responses carry "image/png;base64,..." in data (no data: prefix).
// Accept image data URLs (case-insensitive scheme), the Miniflux MIME prefix,
// and bare base64 fixtures, rejecting non-image or empty payloads.
const IMAGE_MIME = /^image\/[a-z0-9.+-]+$/i;
const DATA_IMAGE = /^image\/[a-z0-9.+-]+(?:;[^,]*)?,/i;
const MIME_BASE64_PREFIX = /^image\/[a-z0-9.+-]+;base64,/i;

function hasPayload(value) {
  const comma = value.indexOf(",");
  return comma >= 0 && value.slice(comma + 1).trim().length > 0;
}

export function feedIconUrl(icon) {
  const raw = typeof icon?.data === "string" ? icon.data.trim() : "";
  if (!raw) return null;
  if (/^data:/i.test(raw)) {
    const body = raw.slice(5).trim();
    if (!DATA_IMAGE.test(body) || !hasPayload(body)) return null;
    return `data:${body}`;
  }
  if (MIME_BASE64_PREFIX.test(raw)) {
    const payload = raw.slice(raw.indexOf(",") + 1).trim();
    if (!payload) return null;
    return `data:${raw}`;
  }
  const mimeRaw = typeof icon?.mime_type === "string" ? icon.mime_type.trim() : "";
  const mime = IMAGE_MIME.test(mimeRaw) ? mimeRaw.toLowerCase() : "image/png";
  return `data:${mime};base64,${raw}`;
}
