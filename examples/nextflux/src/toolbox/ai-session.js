// OpenCode Go asks each client to send a stable session ID per conversation so
// the gateway can route requests and reuse prompt caches. The ID is owned by
// NextFlux, not issued by the service, and must stay unrelated to local
// account, device or API-key data.
const OPEN_CODE_ORIGIN = "https://opencode.ai";
const OPEN_CODE_SESSION_HEADER = "X-OpenCode-Session";
const SESSION_PREFIX = "nf_";
let fallbackCounter = 0;

function randomPart() {
  if (globalThis.crypto?.getRandomValues) {
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  }
  fallbackCounter = (fallbackCounter + 1) % 0x100000000;
  return `${Date.now().toString(36)}${fallbackCounter.toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

// Session metadata is only sent to the official OpenCode inference endpoints.
// Custom OpenAI-compatible proxies keep their current request shape and must
// supply their own origin-bound session context if they need one.
export function createAiSessionContext(baseUrl) {
  let url;
  try { url = new URL(baseUrl); } catch { return undefined; }
  if (url.protocol !== "https:" || url.origin !== OPEN_CODE_ORIGIN) return undefined;
  if (!/^\/(?:inference|zen)\//.test(url.pathname)) return undefined;
  return {
    origin: url.origin,
    headerName: OPEN_CODE_SESSION_HEADER,
    id: SESSION_PREFIX + randomPart(),
  };
}
