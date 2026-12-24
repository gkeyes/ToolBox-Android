import { duplicateTitle, duplicateUrl } from "../dedupe.mjs";
import { validId } from "../today/groups.mjs";
import { boardInputPolicy, validInputPolicy } from "../ai-context.mjs";
import { localHeadline, requestFormat } from "./protocol.mjs";

const STOP = new Set(("the and for from with that this how why what are new has have will into about after over its says " +
  "news daily update latest breaking report read more click here subscribe today highlights roundup " +
  "快讯 最新 今日 每日 新闻 资讯 速报 发布 宣布 正式 推出 点击 阅读 原文 查看 更多 详情 关注 转发 转载").split(" "));

function link(row) {
  const raw = duplicateUrl(row);
  if (!/^https?:\/\//i.test(raw)) return "";
  try {
    const url = new URL(raw);
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_.*|fbclid|gclid)$/i.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    return url.pathname === "/" && !url.search ? "" : url.href;
  } catch { return ""; }
}

function normalize(text) {
  return typeof text === "string" ? text.slice(0, 240).normalize("NFKC").toLowerCase()
    .replace(/https?:\/\/\S+/g, " ").replace(/点击阅读原文|每日新闻|今日头条|最新消息|更多详情/g, " ") : "";
}

// Keep words (including model numbers) and overlapping Han bigrams. Distinct
// terms only: repetition inside one article must not inflate its score.
function terms(text, limit) {
  const result = new Set();
  for (const word of text.replace(/人工智能|科技资讯/g, " ").match(/\p{Script=Han}+|[\p{Script=Latin}\d]+/gu) || []) {
    if (/^\p{Script=Han}/u.test(word)) {
      for (let i = 1; i < word.length && result.size < limit; i++) {
        const pair = word.slice(i - 1, i + 1);
        if (!STOP.has(pair)) result.add(pair);
      }
    } else if (word.length > 1 && !STOP.has(word) && !/^\d+$/.test(word)) result.add(word);
    if (result.size >= limit) break;
  }
  return result;
}

// A singleton posting is just an integer; negative postings denote previews.
// Drop very frequent terms altogether instead of comparing a prefix of the
// corpus. Exact keys have separate, linear chains even for very large stories.
function post(index, term, value, cap) {
  const list = index.get(term);
  if (list === undefined) index.set(term, value);
  else if (typeof list === "number") index.set(term, [list, value]);
  else if (list?.length >= cap) index.set(term, null);
  else list?.push(value);
}

// Pack candidate edges, not inferred groups. Multiple independent pairs can
// share one prompt. A boundary edge repeats a representative in the next one.
function packer(rows, limit, allowPair, { room, cost }) {
  const batches = [], visits = new Map();
  let batch = [], used = 0;
  const weight = (i, n) => cost({ n, title: localHeadline(rows[i]) });
  function add(i) {
    const seen = visits.get(i) || [];
    if (seen.at(-1) === batch) return;
    seen.push(batch);
    visits.set(i, seen);
    batch.push(rows[i].id);
  }
  function pair(a, b) {
    if (allowPair && !allowPair(rows[a].id, rows[b].id)) return;
    const left = visits.get(a) || [], right = visits.get(b) || [];
    if (left.some(page => right.includes(page))) return;
    let n = batch.length;
    let extra = left.at(-1) !== batch ? weight(a, ++n) : 0;
    if (right.at(-1) !== batch) extra += weight(b, ++n);
    const full = n > limit || used + extra > room;
    if (left.length >= 3 && (full || left.at(-1) !== batch)) return false;
    if (right.length >= 3 && (full || right.at(-1) !== batch)) return;
    if (full) {
      batch = [];
      used = 0;
      extra = weight(a, 1) + weight(b, 2);
      if (extra > room) throw new RangeError("Candidate pair exceeds input budget");
    }
    if (!batch.length) batches.push(batch);
    used += extra;
    add(a);
    add(b);
  }
  return { batches, pair };
}

export async function planCandidates(rows, { changed, signal, onProgress, limit = Infinity, allowPair,
  policy = boardInputPolicy(), language, review = false } = {}) {
  if ((!Number.isSafeInteger(limit) && limit !== Infinity) || limit < 2 || !validInputPolicy(policy)) throw new RangeError("Invalid candidate page size");
  const n = rows.length;
  function check() {
    if (signal?.aborted) throw signal.reason ?? new DOMException("已取消整理", "AbortError");
  }
  function report(done) {
    onProgress?.(done, n);
    check();
  }
  check();
  if (n < 2 || changed?.size === 0) {
    report(n);
    return [];
  }
  const postings = new Map(), exact = new Map(), queries = [], ids = new Set();
  const cap = Math.min(48, Math.max(3, Math.ceil(n / 40)));
  const { batches, pair } = packer(rows, limit, allowPair, requestFormat(policy, language, review));
  report(0);
  const pause = () => new Promise(resolve => setTimeout(resolve, 0));
  for (let i = 0; i < n; i++) {
    if (i && i % 256 === 0) {
      report(Math.floor(i / 2));
      await pause();
      check();
    }
    const row = rows[i];
    if (!validId(row?.id) || ids.has(row.id)) throw new Error("整理文章编号无效或重复。");
    ids.add(row.id);
    const active = !changed || changed.has(row.id);
    const title = normalize(duplicateTitle(row));
    const preview = normalize(row.previewText);
    const words = terms(title, 48);
    const summary = terms(preview, 24);
    // A small inbox may be dominated by a single event. Keep title evidence
    // for several rewrites, without also admitting common preview footers.
    for (const term of words) post(postings, term, i + 1, Math.max(12, cap));
    for (const term of summary) if (!words.has(term)) post(postings, term, -i - 1, cap);

    const url = link(row);
    const headline = title.replace(/[^\p{L}\p{N}]/gu, "");
    const keys = [];
    if (url) keys.push(`u:${url}`);
    if (headline.length >= 4 && words.size) keys.push(`t:${headline}`);
    // A syndicated headline may carry a different source label on every feed.
    // Keep the full key too; the stripped variant requires a substantial core.
    const core = title.replace(/^(?:【[^】]{1,24}】|\[[^\]]{1,24}\])\s*/, "")
      .replace(/\s+[-|–—]\s+.{1,32}$/, "").replace(/[^\p{L}\p{N}]/gu, "");
    if (core !== headline && core.length >= 10 && words.size >= 4) keys.push(`t:${core}`);
    // Empty bodies and subscription footers may have identical hashes.
    if (row.bodyDigest && preview.trim().length >= 24 && summary.size >= 5) keys.push(`b:${row.bodyDigest}`);
    for (const key of keys) {
      let bucket = exact.get(key);
      if (!bucket) exact.set(key, bucket = { old: [], cursor: 0, last: -1, size: 0 });
      bucket.size++;
      if (!active) bucket.old.push(i);
    }
    if (active) queries.push({ i, keys, words, summary });
  }

  for (let q = 0; q < queries.length; q++) {
    if (q % 128 === 0) {
      report(Math.floor(n * (1 + q / queries.length) / 2));
      if (n >= 128) await pause();
      check();
    }
    const { i, keys, words, summary } = queries[q];
    for (const key of keys) {
      const bucket = exact.get(key);
      if (key.startsWith("b:") && bucket.size > cap) continue;
      if (bucket.last >= 0) pair(i, bucket.last);
      bucket.last = i;
      // Consume old representatives only once per key, never old vs old. If
      // this changed item reached its visit bound, leave the rest for the next.
      while (bucket.cursor < bucket.old.length) {
        if (pair(i, bucket.old[bucket.cursor]) === false) break;
        bucket.cursor++;
      }
    }
    const scores = new Map();
    function vote(term, inTitle) {
      const list = postings.get(term);
      if (!Array.isArray(list)) return;
      for (const p of list) {
        const j = Math.abs(p) - 1;
        if (j === i || (j > i && (!changed || changed.has(rows[j].id)))) continue;
        // Two shared title words, three Han bigrams, or a longer phrase
        // in a preview. A single shared entity is never sufficient.
        const weight = inTitle && p > 0 ? (/^\p{Script=Han}/u.test(term) ? 4 : 6) : inTitle || p > 0 ? 3 : 2;
        scores.set(j, (scores.get(j) || 0) + weight);
      }
    }
    for (const term of words) vote(term, true);
    for (const term of summary) if (!words.has(term)) vote(term, false);
    const best = [...scores].filter(([, score]) => score >= 12)
      .sort((a, b) => b[1] - a[1] || b[0] - a[0]).slice(0, 6);
    for (const [j] of best) pair(i, j);
  }
  report(n);
  return batches;
}
