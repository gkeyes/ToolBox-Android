import test from "node:test";
import assert from "node:assert/strict";
import { assemble, decision, eligible, frozenRows, makePlan, checkedPlan, checkedResult, reviewBatches } from "../src/toolbox/backlog/engine.mjs";
import { createBacklogJournal, forgetBacklog } from "../src/toolbox/backlog/storage.mjs";
import { fingerprint } from "../src/toolbox/today/projection.mjs";
import { backlogLimits, mergeToday, Truncated } from "../src/toolbox/today/merge.mjs";
import { boardInputPolicy, measureMessages } from "../src/toolbox/ai-context.mjs";
import { progressiveMerge } from "../src/toolbox/backlog/progressive.mjs";

const row = (id, title = "海岸线城际周六加开两班夜车") => ({ id, feedId: 8, title, status: "unread", previewText: "正文预览 https://private.test" });
const fp = rows => Object.fromEntries(rows.map(r => [r.id, fingerprint(r)]));
const planFor = (rows, batches) => checkedPlan({ full: true, batches, fingerprints: fp(rows), changed: rows.length });
const storage = () => ({
  data: new Map(),
  async get(key) { return structuredClone(this.data.get(key) ?? null); },
  async getMany(keys) {
    const values = await Promise.all(keys.map(key => this.get(key)));
    assert.ok(Buffer.byteLength(JSON.stringify(values)) < 1024 * 1024);
    return values;
  },
  async keys() { return [...this.data.keys()]; },
  async apply({ set = [], remove = [] }) {
    assert.ok(Buffer.byteLength(JSON.stringify({ set, remove })) < 1024 * 1024);
    if (this.fail?.(set)) throw new Error("disk full");
    for (const { key, value } of set) this.data.set(key, structuredClone(value));
    for (const key of remove) this.data.delete(key);
    if (this.lost) { this.lost = false; throw new Error("lost ack"); }
  },
});

test("Today and an adaptive unread plan both fit 143 titleText rows into a single 1M request", async () => {
  const policy = boardInputPolicy({ aiContextWindow: "1000000" });
  const rows = Array.from({ length: 143 }, (_, i) => ({ ...row(i + 1, "raw title"), titleText: `【站点${i}】海岸线城际周六加开两班夜车` }));
  const plan = await makePlan(rows, null, true, { policy });
  assert.equal(plan.batches.length, 1);
  const selected = plan.batches[0].map(id => rows[id - 1]);
  assert.equal(selected.length, rows.length);
  for (const [merge, input] of [[mergeToday, rows], [progressiveMerge, selected]]) {
    let requests = 0;
    const groups = await merge(input, { policy, stream(messages, options) {
      requests++;
      assert.equal(options.size, 143);
      assert.equal(options.phase, "titles");
      assert.ok(!Object.hasOwn(options, "maxOutputTokens"));
      assert.ok(measureMessages(messages, policy) <= policy.budget);
      assert.deepEqual(JSON.parse(messages[1].content).articles, input.map((r, i) => ({ n:i+1, title:r.titleText })));
      options.onChunk("[[143,1]]");
    } });
    assert.equal(requests, 1);
    assert.deepEqual(groups, [{ title: input.at(-1).titleText, members:[input.at(-1).id,input[0].id] }]);
    assert.deepEqual(await reviewBatches(plan, [decision(input, groups)], input, null, { policy }), []);
  }
});

test("adaptive plans pack escaped titles to the actual budget, with connected edges and no second split", async () => {
  const rows = Array.from({length: 1500}, (_, i) => ({ ...row(i+1, `【站点${i}】海岸线城际周六加开两班夜车` + '\\"'.repeat(i%30)) }));
  const policy = { unit: "utf8", budget: 32000 };
  const plan = await makePlan(rows, null, true, { policy });
  assert.ok(plan.batches.length > 1 && plan.batches.every(b => b.length > 128 || b === plan.batches.at(-1)));
  assert.equal(new Set(plan.batches.flat()).size, rows.length);
  for (const [index, ids] of plan.batches.entries()) {
    if (index) assert.ok(ids.some(id => plan.batches[index - 1].includes(id)));
    let requests = 0;
    await progressiveMerge(ids.map(id => rows[id - 1]), { policy, stream(messages, options) {
      requests++;
      assert.equal(options.size, ids.length);
      const used = measureMessages(messages, policy);
      assert.ok(used <= policy.budget);
      if (index < plan.batches.length - 1) assert.ok(used > policy.budget - 500);
      options.onChunk("[]");
    } });
    assert.equal(requests,1);
  }
});

test("long decisions and excerpt checkpoints are chunked and recovered atomically, including lost acknowledgement", async () => {
  const rows = Array.from({length: 33000}, (_, i) => row(1_000_000_000_000_000 + i));
  const sent = rows.map(r => r.id);
  const matches = Array.from({length: rows.length / 2}, (_, i) => [sent[2*i],sent[2*i+1]]);
  const plan = planFor(rows, [sent]);
  const partial = { sent, matches: [], pending: matches, width: 80, sizes: [sent.length] };
  const entry = { sent, matches };
  assert.ok(Buffer.byteLength(JSON.stringify(entry)) > 1024*1024);
  const disk = storage(), open = () => createBacklogJournal(disk, "large-journal");
  const journal = open(); await journal.load(); await journal.start(plan);
  await journal.checkpoint(plan, 0, partial);
  const resumed = open();
  assert.deepEqual((await resumed.load()).partial, partial);
  disk.fail = set => set.some(entry => entry.key.endsWith(".root"));
  await assert.rejects(resumed.append(plan, 0, entry), /disk full/);
  disk.fail = null;
  const failed = await open().load();
  assert.deepEqual(failed.partial, partial);
  assert.deepEqual(failed.decisions, []);
  disk.fail = set => { disk.lost = set.some(item => item.key.endsWith(".root")); };
  await resumed.append(plan, 0, entry);
  disk.fail = null;
  const finished = open(), saved = await finished.load();
  assert.equal(saved.partial, null);
  assert.deepEqual(saved.decisions, [entry]);
  await finished.discard();
  assert.equal(disk.data.size, 1);
});

test("backlog handles explicit output limits separately from context without trusting a truncated valid array", async () => {
  const rows = Array.from({ length: 128 }, (_, i) => row(i + 1, `稿件 ${i + 1}`));
  const limits = backlogLimits();
  const seen = [];
  const groups = await mergeToday(rows, { limits, stream(messages, o) {
    assert.ok(!Object.hasOwn(o, "maxOutputTokens"));
    seen.push([o.size, o.retry]);
    if (seen.length === 1) { o.onChunk("[[1,2]]"); return { finishReason: "length" }; }
    if (seen.length === 2) { o.onChunk("[[1,"); return { finishReason: "length" }; }
    o.onChunk(seen.length === 3 ? "[[3,4]]" : "[]");
    return { finishReason: "stop" };
  } });
  assert.deepEqual(seen, [[128,undefined], [64,"split"], [32,"split"], [32,undefined], [32,undefined], [32,undefined]]);
  assert.deepEqual(groups, [{ title: "稿件 3", members: [3,4] }]);
  assert.deepEqual(limits, { items: 32 });
  const context = backlogLimits();
  let n = 0;
  await mergeToday(rows, { limits: context, stream(_, o) {
    if (!n++) throw Object.assign(new Error("input"), { code: "CONTEXT_LENGTH_EXCEEDED" });
    assert.ok(!Object.hasOwn(o, "maxOutputTokens"));
    assert.ok(o.size <= 64);
    o.onChunk("[]"); return { finishReason: "stop" };
  } });
  assert.deepEqual(context, { items: 64 });
});

test("persistent truncation is bounded; unrelated transport and format errors are never retried", async () => {
  const rows = Array.from({ length: 128 }, (_, i) => row(i + 1));
  for (const cause of ["length", "RATE_LIMITED", "NETWORK_TIMEOUT", "INCOMPLETE_STREAM", "content_filter", "format", "abort"]) {
    let n = 0;
    const c = new AbortController();
    await assert.rejects(mergeToday(rows, { signal: c.signal, limits: backlogLimits(), stream(_, o) {
      n++;
      if (cause === "abort") { c.abort(); return { finishReason: "length" }; }
      if (cause === "format") { o.onChunk("[[1,2]] private text"); assert.equal(o.previewOutput(), ""); return { finishReason: "stop" }; }
      if (cause === "length" || cause === "content_filter") return { finishReason: cause };
      throw Object.assign(new Error(cause), { code: cause });
    } }), error => (error instanceof Truncated) === (cause === "length"));
    assert.equal(n, cause === "length" ? 4 : 1);
  }
});

test("a 1/149 checkpoint reopens without replay, and a truncated second batch never overwrites it", async () => {
  const rows = Array.from({ length: 24917 }, (_, i) => row(100001 + i));
  const batches = Array.from({ length: 149 }, (_, i) => Array.from({ length: 128 }, (_, j) => 100001 + ((128 * i + j) % 10982)));
  const plan = planFor(rows, batches);
  assert.equal(new Set(batches.flat()).size, 10982);
  const disk = storage(), open = () => createBacklogJournal(disk, "simulated-upgrade");
  const old = open(); await old.load(); await old.start(plan);
  await old.append(plan, 0, { sent: batches[0], matches: [batches[0].slice(0,2)] });
  const journal = open();
  const saved = await journal.load();
  assert.equal(saved.decisions.length, 1);
  assert.equal(saved.plan.batches.length, 149);
  const input = saved.plan.batches[saved.decisions.length].map(id => rows[id - 100001]);
  await assert.rejects(mergeToday(input, { limits: backlogLimits(), stream: () => ({ finishReason: "length" }) }), Truncated);
  const restored = open(); assert.deepEqual((await restored.load()).decisions, saved.decisions);
  const groups = await mergeToday(input, { limits: { items: 32 }, stream(_, o) {
    assert.ok(o.size <= 32); o.onChunk("[]"); return { finishReason: "stop" };
  } });
  await restored.append(saved.plan, 1, decision(input, groups));
  const resumed = await open().load();
  assert.equal(resumed.decisions.length, 2);
  assert.deepEqual(resumed.decisions[1].sent, batches[1]);
  assert.deepEqual(resumed.decisions[0], saved.decisions[0]);
});

test("resume a review suffix without replacing original entries or storing model text", async () => {
  const input = [row(1), row(2), row(3), row(4)];
  const plan = planFor(input, [[1,2],[3,4]]);
  const disk = storage(), open = () => createBacklogJournal(disk, "suffix");
  const j = open(); await j.load(); await j.start(plan);
  const first = { sent:[1,2], matches:[[2,1]] };
  const next = { sent:[3,4], matches:[[3,4]] };
  await j.append(plan, 0, first);
  await assert.rejects(j.extend(plan, [[2,3]]));
  await j.append(plan, 1, next);
  const extended = await j.extend(plan, [[2,3]]);
  const partial = { sent:[2,3], sizes:[2], matches:[], pending:[[2,3]], width:80 };
  await j.checkpoint(extended, 2, { ...partial, text:"secret content" });
  const restart = open(), saved = await restart.load();
  assert.deepEqual(saved.decisions, [first, next]);
  assert.deepEqual(saved.partial, partial);
  assert.deepEqual(saved.plan, extended);
  assert.equal(saved.plan.reviewFrom, 2);
  assert.doesNotMatch(JSON.stringify([...disk.data]), /海岸线|private|secret/);
  await assert.rejects(restart.extend(extended, [[2,3]]));
  await restart.append(extended, 2, {sent:[2,3], matches:[[2,3]]});
  const finished = await open().load();
  assert.equal(finished.partial, null);
  const result = assemble(extended, finished.decisions, input);
  assert.equal(result.groups[0].members.length, 4);
  await restart.save(result, true, true);
  const published = await open().load();
  assert.equal(published.plan, null); assert.equal(published.partial, null);
  assert.deepEqual(published.result, result);
  assert.equal(disk.data.size, 2);
});

test("an old cursor keeps its first decision; reads during the resumed run preserve excerpts and review", async () => {
  const rows = [row(1), row(2), row(3), row(4), row(5), row(6)];
  const plan = planFor(rows, [[1, 2], [3, 4, 5, 6]]);
  const disk = storage(), open = () => createBacklogJournal(disk, "resume-through-reads");
  const old = open();
  await old.load();
  await old.start(plan);
  const first = { sent: [1, 2], matches: [[1, 2]] };
  await old.append(plan, 0, first);
  const partial = { sent: [3, 4], sizes: [2], matches: [], pending: [[3, 4]], width: 80 };
  await old.checkpoint(plan, 1, partial);

  const journal = open(), saved = await journal.load();
  // 5 was already read at confirmation; 6 was edited after confirmation.
  const scope = new Set([1, 2, 3, 4, 6]);
  const now = [rows[0], rows[1], Object.freeze({ ...rows[2], status: "read", starred: 1 }),
    rows[3], rows[4], { ...rows[5], previewText: "更正稿" }, row(7)];
  const frozen = frozenRows(now, saved.plan, scope);
  assert.deepEqual(frozen.map(r => r.id), [1, 2, 3, 4]);
  assert.equal(now[2].status, "read");
  assert.equal(now[2].starred, 1);
  const input = eligible(frozen.slice(2), saved.plan);
  const phases = [];
  const groups = await progressiveMerge(input, { resume: saved.partial, stream(_, options) {
    phases.push(options.phase);
    options.onChunk("[[1,2]]");
  } });
  assert.deepEqual(phases, ["brief"]);
  await journal.append(saved.plan, saved.decisions.length, decision(input, groups));
  const resumed = await open().load();
  assert.deepEqual(resumed.decisions, [first, { sent: [3, 4], matches: [[3, 4]] }]);
  assert.deepEqual(new Set((await reviewBatches(plan, resumed.decisions, frozen)).flat()), new Set([1, 3]));
  const published = assemble(plan, resumed.decisions, now.filter(r => scope.has(r.id)));
  assert.deepEqual(published.groups.map(group => group.members), [[1, 2]]);
  assert.deepEqual(Object.keys(published.fingerprints), ["1", "2", "4"]);
  assert.equal((await makePlan(now.filter(r => r.status === "unread"), published, false)).changed, 3);
  assert.doesNotMatch(JSON.stringify([...disk.data]), /海岸线|正文预览|private|更正稿/);
});

test("full scan, compact AI output, local representative and smaller-ID incremental matches", async () => {
  const rows = [row(100), row(401, "海岸线城际周六加开两班夜车（转载）"), row(600, "岛屿野鸟保护新技术")];
  const plan = await makePlan(rows, null, true);
  assert.equal(plan.batches.length, 1);
  const input = eligible(rows.slice(0, 2), plan);
  const groups = await mergeToday(input, { stream: (messages, { onChunk }) => {
    assert.doesNotMatch(messages[1].content, /https:|401|100|600/);
    onChunk("[[2,1]]"); return { finishReason: "stop" };
  } });
  const log = decision(input, groups);
  const initial = assemble(plan, [log], rows);
  assert.deepEqual(initial.groups, [{ title: rows[1].title, members: [401, 100] }]);
  assert.deepEqual((await makePlan(rows, initial, false)).batches, []);
  const current = [...rows, row(7, rows[1].title), row(18, rows[2].title)];
  const next = await makePlan(current, initial, false);
  assert.equal(next.changed, 2);
  assert.deepEqual(new Set(next.batches.flat()), new Set([7, 401, 18, 600]));
  const result = assemble(next, [{ sent: next.batches[0], matches: [[7, 401], [18, 600]] }], current, initial);
  assert.deepEqual(result.groups.map(g => g.members), [[401, 100, 7], [18, 600]]);
  assert.deepEqual(eligible(rows, next, initial), []);
});

test("bridges across batches do not override a direct conflicting decision", () => {
  const rows = [row(1), row(2), row(3), row(4)];
  const plan = planFor(rows, [[1, 2, 3], [2, 3, 4]]);
  const result = assemble(plan, [{ sent: [1, 2, 3], matches: [[1, 2]] }, { sent: [2, 3, 4], matches: [[2, 3]] }], rows);
  assert.ok(result.groups.every(group => !(group.members.includes(1) && group.members.includes(3))));
  const linked = planFor(rows, [[1, 2], [2, 3], [3, 4]]);
  const joined = assemble(linked, linked.batches.map(sent => ({ sent, matches: [sent] })), rows);
  assert.deepEqual(new Set(joined.groups[0].members), new Set([1, 2, 3, 4]));
  assert.throws(() => assemble(linked, [], rows));
});

test("edited, removed, read, out-of-snapshot or detached rows never leak into the result", async () => {
  const rows = [row(1), row(2), row(3), row(4), row(5)];
  const sent = rows.map(r => r.id);
  const plan = planFor(rows, [sent]);
  const now = [row(1, "更正"), { ...row(2), status: "read" }, row(4), row(5), row(6)];
  const result = assemble(plan, [{ sent, matches: [sent] }], now);
  assert.deepEqual(result.groups[0].members, [4, 5]);
  assert.deepEqual(Object.keys(result.fingerprints), ["4", "5"]);
  const next = await makePlan(rows, result, false);
  assert.equal(next.changed, 3);
  const split = { ...result, groups: [], detached: [4, 5] };
  assert.deepEqual(eligible(now, plan, split), []);
  assert.equal(assemble(plan, [{ sent, matches: [sent] }], now, split).groups.length, 0);
  assert.throws(() => assemble(plan, [{ sent, matches: [[1, 6]] }], rows));
  assert.throws(() => assemble(plan, [{ sent, matches: [[1, 2], [2, 3]] }], rows));
  assert.throws(() => checkedPlan({ ...plan, batches: [[1, 1]] }));
  assert.throws(() => checkedResult({ ...result, detached: [4] }));
});

test("20k stamps, atomic log resume, lost ACK, interrupted publish, isolation and recovery", async () => {
  const disk = storage();
  const rows = Array.from({ length: 20000 }, (_, i) => row(100000 + i));
  const plan = planFor(rows, [[100000, 119999], [100001, 119998]]);
  const account = () => createBacklogJournal(disk, "reader-1");
  const a = account();
  await a.load();
  const old = { groups: [], fingerprints: fp(rows.slice(0, 50)), detached: [] };
  await a.save(old, true, true);
  await a.start(plan);
  assert.ok(disk.data.size > 10);
  const size = disk.data.size;
  const decisions = plan.batches.map(sent => ({ sent, matches: [sent] }));
  disk.lost = true;
  await a.append(plan, 0, decisions[0]);
  assert.equal(disk.data.size, size + 1);
  disk.fail = set => set.some(entry => entry.key.endsWith(".root"));
  await assert.rejects(a.append(plan, 1, decisions[1]));
  const b = account();
  const restored = await b.load();
  assert.deepEqual(restored.decisions, decisions.slice(0, 1));
  assert.deepEqual(restored.result, old);
  assert.deepEqual(restored.plan, plan);
  assert.ok(!JSON.stringify([...disk.data]).includes("正文预览"));
  disk.fail = null;
  await b.append(plan, 1, decisions[1]);
  const result = assemble(plan, decisions, rows);
  disk.fail = set => set.some(entry => entry.key.endsWith(".root"));
  await assert.rejects(b.save(result, true, true));
  disk.fail = null;
  const c = account();
  assert.deepEqual((await c.load()).result, old);
  await c.save(result, true, true);
  const done = await account().load();
  assert.deepEqual(done.result, result);
  assert.equal(done.plan, null);
  const other = createBacklogJournal(disk, "reader-2");
  assert.equal((await other.load()).result, null);
  await other.save(old, false, true);
  await forgetBacklog(disk, "reader-1");
  assert.deepEqual((await other.load()).result, old);
  const part = [...disk.data.keys()].find(key => key.endsWith(".0"));
  disk.data.set(part, "damaged");
  await assert.rejects(other.load());
  await forgetBacklog(disk, "reader-2");
  assert.equal(disk.data.size, 0);
});
