import { checkedGroups, validId } from "./groups.mjs";
import { checkedStage } from "../backlog/engine.mjs";

// One replaceable document per account, not a history. Serialize operations
// before hashing the key so a queued sign-out cannot lose a race to a save.
const queues = new WeakMap();
const invalid = () => new Error("今日合并缓存格式无效。");
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const instant = day => Number.isSafeInteger(day) && day >= 0;

async function enqueue(storage, account, work) {
  if (typeof account !== "string" || !account.trim() || account.length > 4096) throw invalid();
  const previous = queues.get(storage) ?? Promise.resolve();
  const next = previous.then(async () => {
    const bytes = new TextEncoder().encode(JSON.stringify(account));
    const hash = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    const key = "nextflux.today.v1." + [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, "0")).join("");
    return work(key);
  });
  queues.set(storage, next.then(() => {}, () => {}));
  return next;
}

// {} is an interruption marker written before the first paid request. Do not
// silently replay it on startup, even if there is no completed stage yet.
function checkpoint(value, detached) {
  if (!record(value)) throw invalid();
  if (value.stage == null) return {};
  if (typeof value.scope !== "string" || !/^[a-f0-9]{64}$/.test(value.scope) || !record(value.fingerprints)) throw invalid();
  const fingerprints = {};
  for (const [key, stamp] of Object.entries(value.fingerprints)) {
    const id = Number(key);
    if (!validId(id) || String(id) !== key || detached.has(id) || typeof stamp !== "string" || !/^[a-f0-9]{16}$/.test(stamp)) throw invalid();
    fingerprints[id] = stamp;
  }
  const ids = Object.keys(fingerprints).map(Number);
  const stage = checkedStage(value.stage, ids);
  if (stage.sent.length !== ids.length) throw invalid();
  return { scope: value.scope, fingerprints, stage };
}

// Whitelist fields on both paths; neither raw metadata nor service responses
// may be persisted here. Fingerprints also cover ungrouped originals.
function snapshot(value, restoring = false) {
  if (!record(value) || !record(value.fingerprints) || !Array.isArray(value.detached)) throw invalid();
  const fingerprints = {};
  for (const [key, fingerprint] of Object.entries(value.fingerprints)) {
    if (!validId(Number(key)) || key !== String(Number(key)) || typeof fingerprint !== "string" ||
        !/^[\w-]{1,128}$/.test(fingerprint)) throw invalid();
    fingerprints[key] = fingerprint;
  }
  const detached = new Set();
  for (const id of value.detached) {
    if (!validId(id) || detached.has(id)) throw invalid();
    detached.add(id);
  }
  const groups = checkedGroups(value.groups, id => !detached.has(id) && Object.hasOwn(fingerprints, id));
  const result = { groups, detached: [...detached], fingerprints };
  if (Object.hasOwn(value, "pending")) {
    try { result.pending = checkpoint(value.pending, detached); }
    catch (error) {
      if (!restoring) throw error;
      // A bad checkpoint must neither erase the last good result nor launch
      // another automatic request.
      result.pending = {};
    }
  }
  return result;
}

export async function loadTodayCache(storage, account, day) {
  if (!instant(day)) throw invalid();
  return enqueue(storage, account, async key => {
    const saved = await storage.get(key);
    if (saved == null) return null;
    if (saved.key === key && instant(saved.day)) {
      if (saved.day > day) return null; // A stale reader must not evict a newer day.
      if (saved.day === day) {
        try { return snapshot(saved, true); }
        catch { /* Fall back to originals on corrupt local data. */ }
      }
    }
    await storage.remove(key);
    return null;
  });
}

export async function saveTodayCache(storage, account, day, value, live = () => true) {
  if (!instant(day)) throw invalid();
  const data = snapshot(value);
  return enqueue(storage, account, async key => {
    const previous = await storage.get(key);
    if (previous?.key === key && instant(previous.day) && previous.day > day) throw invalid();
    if (!live()) return;
    await storage.set(key, { key, day, ...data });
    // Cancellation can land inside the native write. The per-storage queue
    // keeps later readers, retries and logout behind this rollback.
    if (!live()) {
      if (previous == null) await storage.remove(key);
      else await storage.set(key, previous);
    }
  });
}

export function clearTodayCache(storage, account) {
  return enqueue(storage, account, key => storage.remove(key));
}
