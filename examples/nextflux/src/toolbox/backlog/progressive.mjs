import { boardInputPolicy, validInputPolicy } from "../ai-context.mjs";
import { MergeError, validId } from "../today/groups.mjs";
import { fingerprint } from "../today/projection.mjs";
import { assemble, checkedStage, decision, reviewBatches } from "./engine.mjs";
import { backlogLimits, check, localHeadline, plain, readGroups, requestFormat, Truncated } from "./protocol.mjs";

const capacityError = error => error instanceof Truncated || error?.code === "CONTEXT_LENGTH_EXCEEDED";
const tooLarge = () => new MergeError("本次比对超出输入容量。");

// Keep suspect sets intact; if even a single set is too large, share a
// representative so its story can reconnect without overriding separations.
function partition(sets) {
  if (sets.length > 1) {
    const middle = Math.ceil(sets.length / 2);
    return [sets.slice(0, middle), sets.slice(middle)];
  }
  const ids = sets[0], middle = Math.ceil(ids.length / 2);
  return [[ids.slice(0, middle)], [[ids[0], ...ids.slice(middle)]]];
}

async function mapConcurrent(list, limit, fn) {
  const width = Math.max(1, Math.min(limit, list.length));
  if (width === 1) {
    const out = [];
    for (let i = 0; i < list.length; i += 1) out.push(await fn(list[i], i));
    return out;
  }
  const out = new Array(list.length);
  let next = 0;
  const workers = Array.from({ length: width }, async () => {
    while (next < list.length) {
      const index = next++;
      out[index] = await fn(list[index], index);
    }
  });
  await Promise.all(workers);
  return out;
}

export async function progressiveMerge(rows, { stream, language, policy = boardInputPolicy(), signal,
  limits = backlogLimits(), review = false, resume, saveStage, beforeSend, concurrency = 1 } = {}) {
  check(signal);
  const parallel = Number.isInteger(concurrency) && concurrency > 1 ? Math.min(4, concurrency) : 1;
  const byId = new Map();
  for (const row of rows) {
    if (!validId(row?.id) || row.status !== "unread" || byId.has(row.id)) throw new MergeError("合并文章范围无效。");
    byId.set(row.id, row);
  }
  if (!validInputPolicy(policy) || (limits.items !== Infinity && (!Number.isSafeInteger(limits.items) || limits.items < 2))) {
    throw new MergeError("整理范围或容量无效。");
  }
  if (rows.length < 2) return [];
  const all = [...byId.keys()];
  const sizes = [], records = [];
  const excerpts = new Map();
  let reductions = 0, ceiling = limits.items;
  function excerpt(id) {
    if (!excerpts.has(id)) {
      const text = plain(byId.get(id).previewText, 300);
      // Do not retain a separate array of hundreds of characters per story.
      excerpts.set(id, { text, length: Array.from(text).length });
    }
    return excerpts.get(id);
  }
  const group = ids => ({ title: localHeadline(byId.get(ids[0])), members: ids });
  const localPlan = (entries, input) => ({ full: true, batches: entries.map(e => e.sent),
    fingerprints: Object.fromEntries(input.map(r => [r.id, fingerprint(r)])) });

  async function ask(items, request, width, isReview, retry) {
    const phase = width ? (width <= 80 ? "brief" : "detail") : (isReview ? "reviewTitles" : "titles");
    check(signal);
    beforeSend?.(items);
    const answer = await readGroups({ items, request }, stream, signal, isReview, retry, phase);
    const matches = [], pending = [];
    for (const { members, uncertain } of answer) {
      const parts = members.map(n => items[n - 1]);
      if (parts.some(p => p.article.g !== parts[0].article.g)) throw new MergeError("模型混合了不同的待核实组，本批未保存。");
      if (uncertain && width >= 160) continue;
      (uncertain ? pending : matches).push(parts.map(p => p.id));
    }
    return { matches, pending };
  }

  async function advance(matches, uncertain, width, canSave, isReview, previous = 0) {
    check(signal);
    // Never resend a short or missing excerpt as if it contained new evidence.
    const pending = uncertain.filter(ids => ids.some(id => excerpt(id).length > previous));
    if (!pending.length) return matches.map(group);
    if (canSave && saveStage) await saveStage({ sent: all, matches, pending, width, sizes });
    const extra = await compare(pending, width, isReview, canSave, matches);
    return [...matches.map(group), ...extra];
  }

  async function compare(sets, width, isReview, canSave, prior = [], retry) {
    check(signal);
    const ids = sets.flat();
    const split = async forced => {
      const halves = partition(sets);
      const runHalf = async half => {
        const groups = await compare(half, width, isReview, false, [], forced ? "split" : undefined);
        // Disjoint sets cannot reconnect. Avoid rebuilding an entire plan per pair.
        return sets.length > 1 ? groups : decision(half[0].map(id => byId.get(id)), groups);
      };
      const parts = sets.length > 1 && parallel > 1
        ? await mapConcurrent(halves, parallel, runHalf)
        : [await runHalf(halves[0]), await runHalf(halves[1])];
      if (sets.length > 1) return parts.flat();
      const input = ids.map(id => byId.get(id));
      return assemble(localPlan(parts, input), parts, input).groups;
    };
    if (ids.length > ceiling) return split(false);
    const { messages, room, cost } = requestFormat(policy, language, isReview, width);
    const items = [];
    let used = 0;
    build: for (const [i, set] of sets.entries()) {
      for (const id of set) {
        const { text, length } = excerpt(id);
        const preview = length <= width ? text : Array.from(text).slice(0, width).join("");
        const article = { n: items.length + 1, title: localHeadline(byId.get(id)), g: i + 1, preview };
        used += cost(article);
        if (used > room) break build;
        items.push({ article, id });
      }
    }
    const overflow = used > room;
    let answer;
    try {
      if (overflow) throw tooLarge();
      answer = await ask(items, messages(items.map(item => item.article)), width, isReview, retry);
    } catch (error) {
      check(signal);
      if (!overflow && !capacityError(error)) throw error;
      if (width === 300 || width === 80) {
        const shorter = width === 300 ? 160 : 40;
        if (ids.some(id => excerpt(id).length > shorter)) {
          return compare(sets, shorter, isReview, canSave, prior, "shorten");
        }
      }
      if (ids.length < 3 || (!overflow && reductions++ >= 3)) throw error;
      return split(!overflow);
    }
    const { pending, matches } = answer;
    if (!pending.length) return matches.map(group);
    // Previous matches are for the checkpoint only, never sent for rechecking.
    const groups = await advance([...prior, ...matches], pending, 300, canSave, isReview, width);
    return groups.slice(prior.length);
  }

  async function titles(ids, isReview, firstPass) {
    const { messages, room, cost } = requestFormat(policy, language, isReview);
    const settled = [], undecided = [], localRecords = [];
    // When multiple independent title pages exist and concurrency is enabled,
    // send them in parallel while assembling results in deterministic page order.
    if (firstPass && parallel > 1) {
      const planned = [];
      for (let pos = 0; pos < ids.length;) {
        const pageIds = [];
        let used = 0;
        while (pos + pageIds.length < ids.length && pageIds.length < ceiling) {
          const id = ids[pos + pageIds.length];
          const article = { n: pageIds.length + 1, title: localHeadline(byId.get(id)) };
          used += cost(article);
          if (used > room) break;
          pageIds.push(id);
        }
        const size = pageIds.length;
        if (!size || (size < 2 && ids.length - pos >= 2)) throw tooLarge();
        planned.push(pageIds);
        pos += size;
      }
      if (planned.length >= 2) {
        const runPage = async (pageIds, isFirstPage, retry) => {
          if (pageIds.length <= 1) return [{ size: pageIds.length, matches: [], pending: [] }];
          const items = pageIds.map((id, idx) => ({ id, article: { n: idx + 1, title: localHeadline(byId.get(id)) } }));
          const request = messages(items.map(item => item.article));
          try {
            const answer = await ask(items, request, 0, isReview, retry);
            return [{ size: items.length, matches: answer.matches, pending: answer.pending }];
          } catch (error) {
            check(signal);
            if (!capacityError(error) || pageIds.length < 4 || reductions++ >= 3) throw error;
            const half = Math.ceil(pageIds.length / 2);
            ceiling = Math.min(ceiling, half);
            if (isFirstPage) limits.items = ceiling;
            const halves = [pageIds.slice(0, half), pageIds.slice(half)];
            const sub = await mapConcurrent(halves, parallel, (part, idx) => runPage(part, isFirstPage && idx === 0, "split"));
            return sub.flat();
          }
        };
        const results = (await mapConcurrent(planned, parallel, (pageIds, idx) => runPage(pageIds, idx === 0))).flat();
        for (const entry of results) {
          sizes.push(entry.size);
          for (const ids of entry.matches) settled.push(ids);
          for (const ids of entry.pending) undecided.push(ids);
        }
        return advance(settled, undecided, 80, true, isReview);
      }
    }

    let retry;
    for (let pos = 0; pos < ids.length;) {
      check(signal);
      const items = [];
      let used = 0;
      while (pos + items.length < ids.length && items.length < ceiling) {
        const id = ids[pos + items.length];
        const article = { n: items.length + 1, title: localHeadline(byId.get(id)) };
        used += cost(article);
        if (used > room) break;
        items.push({ id, article });
      }
      const size = items.length;
      if (!size || (size < 2 && ids.length - pos >= 2)) throw tooLarge();
      let answer = { matches: [], pending: [] };
      if (size > 1) {
        const request = messages(items.map(item => item.article));
        try {
          answer = await ask(items, request, 0, isReview, retry);
        } catch (error) {
          check(signal);
          // Never retry ambiguous failures, or resend a truncated page unchanged.
          if (!capacityError(error) || size < 4 || reductions++ >= 3) throw error;
          ceiling = Math.ceil(size / 2);
          // A failure on a small tail or local review must not shrink every
          // subsequent journal batch for the rest of the run.
          if (firstPass && !pos) limits.items = ceiling;
          retry = "split";
          continue;
        }
      }
      retry = undefined;
      if (firstPass) {
        sizes.push(size);
        for (const ids of answer.matches) settled.push(ids);
        for (const ids of answer.pending) undecided.push(ids);
      } else {
        const groups = await advance(answer.matches, answer.pending, 80, false, true);
        localRecords.push(decision(items.map(item => byId.get(item.id)), groups));
      }
      pos += size;
    }
    // Finish every title page before any excerpt and preserve page boundaries.
    if (firstPass) return advance(settled, undecided, 80, true, isReview);
    return localRecords;
  }

  let initial;
  if (resume && resume.sent.length === all.length && all.every((id, i) => id === resume.sent[i])) {
    const saved = checkedStage(resume, all);
    for (const size of saved.sizes) sizes.push(size);
    const extra = await compare(saved.pending, saved.width, review, true, saved.matches);
    initial = [...saved.matches.map(group), ...extra];
  } else initial = await titles(all, review, true);
  check(signal);
  if (sizes.length < 2) return initial;
  let cursor = 0;
  const pages = new Map();
  for (const length of sizes) {
    const record = { sent: all.slice(cursor, cursor + length), matches: [] };
    records.push(record);
    for (const id of record.sent) pages.set(id, record);
    cursor += length;
  }
  for (const { members } of initial) pages.get(members[0]).matches.push(members);
  // Transport boundaries are not the search radius. Only cross-check plausible
  // links between representatives which never appeared in the same request.
  const plan = localPlan(records, rows);
  const batches = await reviewBatches(plan, records, rows, null,
    { signal, policy, language, limit: ceiling, local: true });
  if (!batches.length) return initial;
  const reviewResults = await mapConcurrent(batches, parallel, batch => titles(batch, true, false));
  for (const batchRecords of reviewResults) records.push(...batchRecords);
  check(signal);
  return assemble({ ...plan, batches: records.map(r => r.sent) }, records, rows).groups;
}
