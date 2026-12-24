// A small, replaceable ToolBox document per account. No credentials, prompts,
// article text, titles, errors, reasoning or in-progress output are serialized.
export const SUMMARY_LIFETIME = 24 * 60 * 60 * 1000;
export const SUMMARY_LIMIT = 24;
const MAX_BYTES = 160 * 1024;
const encoder = new TextEncoder();

async function digest(value) {
  const bytes = encoder.encode(JSON.stringify(value));
  const hash = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

export const summaryAccountKey = auth => auth?.serverUrl && auth.userId
  ? JSON.stringify([auth.serverUrl, String(auth.userId)]) : "";
export const summarySourceKey = article => digest([
  String(article.id), article.feedId, article.url, article.title, article.content,
]);

// Enqueue *before* hashing the account key: a delayed completed write must
// never overtake logout or another article's read/modify/write transaction.
let tail = Promise.resolve();
function serial(account, work) {
  const result = tail.then(async () => {
    if (!account) throw new Error("Missing summary account");
    const key = `nextflux.summary.v1.${await digest(account)}`;
    const storage = globalThis.window?.ToolBox?.storage ?? globalThis.ToolBox?.storage;
    return work(storage, key);
  });
  tail = result.catch(() => {});
  return result;
}

export const flushSummaryCache = () => tail;
export const clearSummaryCache = account => serial(account, (storage, key) => storage.remove(key));

function entries(document, key) {
  if (document == null) return [];
  if (document.key !== key || !Array.isArray(document.items)) throw new Error("Invalid summary cache");
  const now = Date.now();
  const result = [];
  for (const item of document.items) {
    if (!item || typeof item.id !== "string" || !/^\d+$/.test(item.id) ||
      typeof item.source !== "string" || !/^[a-f0-9]{64}$/.test(item.source) ||
      !Number.isSafeInteger(item.at) || item.at > now || now - item.at >= SUMMARY_LIFETIME ||
      !(item.summary === null || (typeof item.summary === "string" && item.summary.trim()))) continue;
    const { id, source, at, summary } = item;
    result.push({ id, source, at, summary });
    if (result.length === SUMMARY_LIMIT) break;
  }
  return result;
}

export function readSummaryCache(account, id, source) {
  return serial(account, async (storage, key) => {
    const document = await storage.get(key);
    const items = entries(document, key);
    if (document && items.length !== document.items.length) await storage.set(key, { key, items });
    const article = items.filter(item => item.id === id);
    return { hit: article.find(item => item.source === source), changed: article.length > 0 };
  });
}

// A null summary is a replay guard, written before contacting the provider.
// Only a successful, nonempty onDone may replace it with a completed result.
export function writeSummaryCache(account, id, source, summary) {
  return serial(account, async (storage, key) => {
    const previous = entries(await storage.get(key), key);
    const items = [{ id, source, at: Date.now(), summary }];
    const bytes = value => encoder.encode(JSON.stringify(value)).byteLength;
    let remaining = MAX_BYTES - bytes({ key, items });
    if (remaining < 0) throw new Error("Summary too large to cache");
    for (const item of previous) {
      if (item.source === source) continue;
      remaining -= bytes(item) + 1; // array separator
      if (remaining < 0 || items.length === SUMMARY_LIMIT) break;
      items.push(item);
    }
    await storage.set(key, { key, items });
  });
}
