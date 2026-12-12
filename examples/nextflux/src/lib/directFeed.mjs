import { safeContentUrl } from "../toolbox/content.js";

// Direct import accepts one absolute feed URL. Discovery still accepts site
// names and search terms, and is only started by the separate Search action.
export function directFeed(value) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!/^https?:\/\/[^/?#\\]/i.test(text) || /[\s\\]/u.test(text)) return null;
  const href = safeContentUrl(text);
  if (!href) return null;
  const url = new URL(href);
  url.hash = "";
  // Mirror RSS Scout's warning, including encoded names. Never reserialize
  // the query through URLSearchParams: that could change signed URLs.
  const sensitive = [...url.searchParams.keys()].some(name =>
    /^(?:key|code|token|api_key|apikey|access_token|password|auth|secret|signature|sig)$/i.test(name));
  return { href: url.href, host: url.host, sensitive };
}
