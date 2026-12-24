import test from "node:test";
import assert from "node:assert/strict";
import { progressiveMerge } from "../src/toolbox/backlog/progressive.mjs";
import { expandPreclusters, normalizeCanonicalUrl, normalizeCoreTitle, preclusterRows } from "../src/toolbox/today/precluster.mjs";
import { assemble, checkedStage, checkedPlan, reviewBatches, withReview } from "../src/toolbox/backlog/engine.mjs";
import { fingerprint } from "../src/toolbox/today/projection.mjs";
import { mergeToday, Truncated } from "../src/toolbox/today/merge.mjs";
import { measureMessages } from "../src/toolbox/ai-context.mjs";

const rows = count => Array.from({ length: count }, (_, i) => ({ id: 810001 + i, title: `稿${i + 1}`,
  status: "unread", source: "私有来源", content: "全文只在缓存", url: "https://private.test",
  previewText: "https://secret.test/ 不外发链接 " + "正文".repeat(800) }));
function model(answers, calls = []) {
  return (messages, o) => {
    const { articles } = JSON.parse(messages[1].content);
    assert.deepEqual(articles.map(a => a.n), Array.from({ length: o.size }, (_, i) => i + 1));
    assert.doesNotMatch(messages[1].content, /https?:|private|secret|全文只在缓存|私有来源|8100/);
    assert.ok(!Object.hasOwn(o, "maxOutputTokens"));
    calls.push({ articles, phase: o.phase, retry: o.retry });
    const next = typeof answers === "function" ? answers(articles, o, messages) : answers.shift();
    if (next instanceof Error) throw next;
    if (typeof next === "object") return next;
    assert.equal(typeof next, "string");
    o.onChunk(next); return { finishReason: "stop" };
  };
}
const ids = result => result.map(group => group.members);

test("a supplied budget above 1M fits a dense 16k-title run; previews stay local and bounded across chunks", async () => {
  const input = Array.from({length: 16000}, (_, i) => ({id: i + 1, titleText: "文".repeat(20) + i, status: "unread"}));
  const policy = {unit: "utf8", budget: 2000000};
  let requests = 0;
  const groups = await progressiveMerge(input, { policy, stream(messages, options) {
    requests++;
    assert.equal(options.size, input.length);
    const bytes = measureMessages(messages, policy);
    assert.ok(bytes > 1000000 && bytes <= policy.budget);
    options.onChunk("[");
    for (let i = 0; i < input.length; i += 2) {
      options.onChunk(`${i ? "," : ""}[${i + 2},`);
      options.onChunk(`${i + 1}]`);
      assert.equal(options.previewTitle(), input[i + 1].titleText);
      assert.ok(options.previewOutput().length <= 64);
    }
    options.onChunk("]");
    assert.match(options.previewOutput(), /^….*\[16000,15999\]\]$/);
  } });
  assert.equal(requests, 1);
  assert.equal(groups.length, input.length / 2);
  assert.deepEqual(groups.at(-1).members, [16000,15999]);
});

test("143 titles: only the four uncertain ones get 80 chars; only two get 300", async () => {
  const calls = [], saved = [];
  const result = await progressiveMerge(rows(143), { saveStage: x => saved.push(x),
    stream: model(["[[2,1],[0,3,4],[0,5,6]]", "[[1,2],[0,4,3]]", "[[1,2]]"], calls) });
  assert.deepEqual(calls.map(c => [c.phase, c.articles.length]), [["titles",143],["brief",4],["detail",2]]);
  assert.ok(calls[0].articles.every(a => Object.keys(a).join() === "n,title"));
  assert.deepEqual(calls[1].articles.map(a => [a.title, a.g, a.preview.length]), [["稿3",1,80],["稿4",1,80],["稿5",2,80],["稿6",2,80]]);
  assert.deepEqual(calls[2].articles.map(a => [a.title, a.preview.length]), [["稿6",300],["稿5",300]]);
  assert.deepEqual(ids(result), [[810002,810001],[810003,810004],[810006,810005]]);
  assert.deepEqual(saved.map(s => s.width), [80, 300]);
  assert.doesNotMatch(JSON.stringify(saved), /正文|稿|private|secret|preview/);
  for (const [i, resume] of saved.entries()) {
    const again = [];
    const stream = model(["[[1,2],[0,4,3]]", "[[1,2]]"].slice(i), again);
    assert.deepEqual(await progressiveMerge(rows(143), { resume, stream }), result);
    assert.deepEqual(again, calls.slice(i + 1));
  }
});

test("settled, rejected, unavailable and exhausted evidence do not create new requests", async () => {
  for (const [previewText, answers, count] of [["长".repeat(300),["[]"],1],["",["[[0,2,1]]"],1],
    ["短文",["[[0,1,2]]","[[0,2,1]]"],2],["长".repeat(400),["[[0,2,1]]","[[0,1,2]]","[[0,2,1]]"],3]]) {
    const calls = [];
    assert.deepEqual(await progressiveMerge(rows(2).map(r => ({ ...r, previewText })), { stream: model(answers, calls) }), []);
    assert.equal(calls.length, count);
  }
});

test("uncertain sets cannot leak across groups, overlap or forge an ordinal, including in Today", async () => {
  for (const invalid of ["[[0,1]]", "[[0,0,1,2]]", "[[1,0,2]]", "[[0,1,2],[2,3]]", "[[0,1,5]]", "[[0,1,2.0]]"]) {
    await assert.rejects(progressiveMerge(rows(4), { stream: model([invalid]) }));
  }
  await assert.rejects(progressiveMerge(rows(4), { stream: model(["[[0,1,2],[0,3,4]]", "[[1,3]]"]) }), /混合/);
  assert.equal(mergeToday, progressiveMerge);
  assert.deepEqual(await mergeToday(rows(2), { stream: model(["[[0,1,2]]", "[]"]) }), []);
  assert.throws(() => checkedStage({ sent: [1,2,3], matches: [[1,2]], pending: [[2,3]], width: 80 }, [1,2,3]));
});

test("shorten excerpts before splitting; never promote a truncated answer", async () => {
  const calls = [], context = Object.assign(new Error(), { code: "CONTEXT_LENGTH_EXCEEDED" });
  const result = await progressiveMerge(rows(2), { stream: model(["[[0,1,2]]",context,"[[0,1,2]]",
    { finishReason:"length" }, "[[2,1]]"], calls) });
  assert.deepEqual(calls.map(c => c.articles[0].preview?.length), [undefined,80,40,300,160]);
  assert.deepEqual(calls.map(c => c.retry), [undefined,undefined,"shorten",undefined,"shorten"]);
  assert.deepEqual(ids(result), [[810002,810001]]);
  const sizes = [];
  await assert.rejects(progressiveMerge(rows(128), { stream(_, o) {
    sizes.push(o.size); o.onChunk("[[1,2]]"); return { finishReason:"length" };
  } }), Truncated);
  assert.deepEqual(sizes, [128,64,32,16]);
});

test("small 16-title windows still cross-check a related pair 127 places apart", async () => {
  const input = rows(128).map(r => ({ ...r, previewText: "" }));
  input[0].title = "月背样品返回地球，嫦娥六号成功着陆";
  input.at(-1).title = "嫦娥六号成功着陆并带回月背样品";
  const calls = [];
  const result = await progressiveMerge(input, { limits: {items:16},
    stream: model((a,o) => o.review ? "[[1,2]]" : "[]", calls) });
  assert.deepEqual(calls.map(c => c.articles.length), [...Array(8).fill(16),2]);
  assert.equal(calls.at(-1).phase, "reviewTitles");
  assert.deepEqual(new Set(result[0].members), new Set([810001,810128]));
});

test("request caps are enforced on escaped JSON; uncertain multi-page groups retain a common anchor", async () => {
  const policy = { unit: "utf8", budget: 4096 };
  const input = rows(32).map(r => ({ ...r, previewText: "文".repeat(300) }));
  const result = await progressiveMerge(input, { policy, stream: model((a, o, messages) => {
    assert.ok(measureMessages(messages, policy) <= 4096);
    const ns = a.map(x => x.n);
    return JSON.stringify([o.phase === "titles" ? [0,...ns] : ns]);
  }) });
  assert.equal(result.length, 1);
  assert.deepEqual(new Set(result[0].members), new Set(input.map(r => r.id)));
});

test("global check compares only new links across representatives, not their original groups", async () => {
  const input = rows(6).map((r, i) => ({ ...r, id: i + 1, title: i < 4 ? "月球基地建设计划正式公布" : `独${i}` }));
  const plan = checkedPlan({ batches: [[1,2,5],[3,4,6]], full: true, changed: 6,
    fingerprints: Object.fromEntries(input.map(r => [r.id, fingerprint(r)])) });
  const records = plan.batches.map(sent => ({ sent, matches: [sent.slice(0,2)] }));
  const review = await reviewBatches(plan, records, input);
  assert.equal(review.length,1);
  assert.deepEqual(new Set(review[0]), new Set([1,3]));
  const extended = withReview(plan, review);
  assert.throws(() => withReview(extended, review));
  const result = assemble(extended, [...records, { sent:review[0], matches:[[3,1]] }], input);
  assert.deepEqual(new Set(result.groups[0].members), new Set([1,2,3,4]));
  assert.equal(result.groups.length,1);
});

test("split title pages finish first; a resumed excerpt does not repeat them or omit a far match", async () => {
  const input = rows(65).map((r,i) => ({ ...r, previewText: `正文${i}`, title: [4,64].includes(i) ? "深空飞船返回月背样品" : r.title }));
  const calls = [];
  let resume;
  await assert.rejects(progressiveMerge(input, { limits: {items:32}, saveStage: stage => { resume = stage; },
    stream: model(["[[0,1,2]]", "[[3,4]]", new Error("offline")], calls) }), /offline/);
  assert.deepEqual(calls.map(c => c.phase), ["titles","titles","brief"]);
  assert.deepEqual(resume.sizes, [32,32,1]);
  assert.throws(() => checkedStage({ ...resume, sizes:[1,64] }, resume.sent));
  const restarted = [];
  const result = await progressiveMerge(input, { resume, stream: model(["[[2,1]]", "[[1,2]]"], restarted) });
  assert.deepEqual(restarted.map(c => c.phase), ["brief", "reviewTitles"]);
  const members = ids(result).map(g => g.sort().join()).sort();
  assert.deepEqual(members, ["810001,810002","810005,810065","810035,810036"]);
});

test("scope changes invalidate the partial stage and transport failures do not trigger more billable calls", async () => {
  const calls = [];
  const resume = { sent: [810001,810002,810003], matches: [], pending: [[810001,810003]], width: 80 };
  await progressiveMerge(rows(2), { resume, stream: model(["[]"], calls) });
  assert.equal(calls[0].phase,"titles");
  for (const error of [new Error("timeout"), { finishReason:"content_filter" }, "[[1,2]] unexpected"]) {
    const trace = [];
    await assert.rejects(progressiveMerge(rows(2), { stream: model(["[[0,1,2]]",error], trace) }));
    assert.equal(trace.length, 2);
  }
});

test("bounded concurrency accelerates multi-page merge while preserving deterministic order", async () => {
  const input = rows(64).map((r, i) => ({
    ...r,
    title: i === 0 || i === 1 ? "月背样品返回地球任务完成" : i === 32 || i === 33 ? "深海探测潜器刷新下潜纪录" : `独立快讯 ${i + 1}`,
    previewText: "",
  }));
  let inFlight = 0;
  let maxInFlight = 0;
  const result = await progressiveMerge(input, {
    limits: { items: 16 },
    concurrency: 3,
    async stream(messages, options) {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 15));
      try {
        const { articles } = JSON.parse(messages[1].content);
        const byTitle = new Map();
        for (const a of articles) {
          if (!byTitle.has(a.title)) byTitle.set(a.title, []);
          byTitle.get(a.title).push(a.n);
        }
        const groups = [...byTitle.values()].filter((g) => g.length >= 2);
        options.onChunk(JSON.stringify(groups));
        return { finishReason: "stop" };
      } finally {
        inFlight -= 1;
      }
    },
  });
  assert.ok(maxInFlight >= 2, `expected concurrent pages, got maxInFlight=${maxInFlight}`);
  assert.deepEqual(ids(result), [[810001, 810002], [810033, 810034]]);
});

test("deterministic pre-clustering collapses exact URL, syndicated title, and bodyDigest duplicates", () => {
  assert.equal(
    normalizeCanonicalUrl("https://News.Example.com/post/42/?utm_source=rss&b=2&a=1&fbclid=xyz#top"),
    "news.example.com/post/42?a=1&b=2",
  );
  assert.equal(normalizeCanonicalUrl("https://example.com/"), "");
  assert.equal(
    normalizeCoreTitle("【36氪】OpenAI 发布新一代推理模型 - 科技日报"),
    normalizeCoreTitle("OpenAI 发布新一代推理模型（转载）"),
  );
  assert.equal(normalizeCoreTitle("早报"), "");

  const input = [
    { id: 1, title: "【36氪】海岸线城际周六起增开夜间班次", url: "https://a.test/story/1?utm_source=rss", bodyDigest: "d1", previewText: "一".repeat(30) },
    { id: 2, title: "不同标题但链接相同", url: "https://a.test/story/1#section", bodyDigest: "d2", previewText: "二".repeat(30) },
    { id: 3, title: "海岸线城际周六起增开夜间班次（转载）", url: "https://b.test/repost/3", bodyDigest: "d3", previewText: "三".repeat(30) },
    { id: 4, title: "另一角度报道海岸线城际加开夜班车", url: "https://c.test/story/4", bodyDigest: "d4", previewText: "四".repeat(30) },
    { id: 5, title: "完全独立事件 A：火星探测器传回全景照片", url: "https://d.test/5", bodyDigest: "same-body", previewText: "五".repeat(30) },
    { id: 6, title: "完全独立事件 B：另一个标题但正文完全一致", url: "https://e.test/6", bodyDigest: "same-body", previewText: "五".repeat(30) },
    { id: 7, title: "早报", url: "https://f.test/7", bodyDigest: "empty", previewText: "" },
    { id: 8, title: "早报", url: "https://g.test/8", bodyDigest: "empty", previewText: "" },
  ];
  const { representatives, exactClusters } = preclusterRows(input);
  assert.deepEqual(representatives.map((r) => r.id), [1, 4, 5, 7, 8]);
  assert.deepEqual(exactClusters, [[1, 2, 3], [5, 6]]);

  // AI merges representative 1 with paraphrased story 4; standalone exact cluster [5, 6] is emitted directly.
  const rowsById = new Map(input.map((r) => [r.id, r]));
  const expanded = expandPreclusters([{ title: input[0].title, members: [1, 4] }], exactClusters, rowsById);
  assert.deepEqual(expanded.map((g) => g.members), [[1, 2, 3, 4], [5, 6]]);
});
