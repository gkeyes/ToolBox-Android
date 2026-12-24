import test from "node:test";
import assert from "node:assert/strict";
import { planCandidates } from "../src/toolbox/backlog/candidates.mjs";

const together = (pages, a, b) => pages.some(page => page.includes(a) && page.includes(b));

function verify(pages, rows, changed) {
  const ids = new Set(rows.map(row => row.id));
  const count = new Map();
  for (const page of pages) {
    assert.ok(page.length >= 2 && page.length <= ids.size);
    assert.equal(new Set(page).size, page.length);
    if (changed) assert.ok(page.some(id => changed.has(id)));
    for (const id of page) {
      assert.ok(ids.has(id));
      count.set(id, (count.get(id) || 0) + 1);
      assert.ok(count.get(id) <= 3);
    }
  }
  return count.size;
}

test("global Chinese, English, preview and canonical URL candidates; no isolated rows", async () => {
  const rows = [
    { id: 1, title: "嫦娥六号成功带回月球背面样品", published_at: "2024-01-01" },
    { id: 5, titleText: "NASA launches Europa Clipper mission" },
    { id: 6, title: "图片", url: "https://example.org/article?id=43&utm_source=rss#story" },
    { id: 9, title: "无人驾驶新规", previewText: "旧金山自动驾驶出租车暂停运营" },
    { id: 10, title: "NASA revisits Apollo history" },
    { id: 11, title: "旧书市集", url: "https://example.org/article?id=44" },
    { id: 12, title: "图片" },
    { id: 10101, title: "月球背面样品抵达地球！嫦娥六号任务完成", published_at: "2025-02-01" },
    { id: 10102, title: "Europa Clipper heads to Jupiter" },
    { id: 10103, title: "摄影展", url: "https://example.org/article?id=43" },
    { id: 10104, title: "自动驾驶出租车暂停运营，谁来担责？" },
  ];
  const pages = await planCandidates(rows);
  assert.deepEqual(await planCandidates(rows), pages);
  assert.equal(verify(pages, rows), 8);
  for (const [a, b] of [[1, 10101], [5, 10102], [6, 10103], [9, 10104]]) assert.ok(together(pages, a, b));
});

test("only changed articles query the old representatives and singles", async () => {
  const rows = [
    { id: 1, title: "实验室发现超导新材料" }, { id: 2, title: "火星探测器着陆" },
    { id: 3, title: "火星探测器着陆" }, { id: 4, title: "新型电池研发", url: "https://a.example/34" },
    { id: 5, title: "超导新材料在实验室问世", url: "https://a.example/34" },
  ];
  const changed = new Set([5]);
  const pages = await planCandidates(rows, { changed });
  assert.equal(verify(pages, rows, changed), 3);
  assert.ok(together(pages, 1, 5) && together(pages, 4, 5));
  assert.deepEqual(await planCandidates(rows, { changed: new Set() }), []);
  assert.deepEqual(await planCandidates(rows, { changed: new Set([1]) }), [[1, 5]]);
});

test("hot exact story stays connected across pages without unbounded repetition", async () => {
  const rows = Array.from({ length: 1500 }, (_, i) => ({ id: i + 1, title: "月球基地建设计划正式公布" }));
  const pages = await planCandidates(rows, { limit: 128 });
  assert.equal(verify(pages, rows), rows.length);
  assert.ok(pages.every(page => page.length <= 128));
  assert.equal(pages.length, 12);
  for (let i = 1; i < pages.length; i++) assert.ok(pages[i].some(id => pages[i - 1].includes(id)));
});

test("each changed representative can still reach existing matches after another hit its visit limit", async () => {
  const rows = Array.from({length: 20}, (_, i) => ({id: i + 1, title: "月球基地建设计划正式公布"}));
  const changed = new Set([19,20]);
  const pages = await planCandidates(rows, {changed, limit: 4});
  assert.ok(pages.every(page => page.length <= 4));
  assert.ok(verify(pages, rows, changed) > 10);
  assert.ok(pages.some(page => page.includes(20) && page.some(id => id > 9 && id < 19)));
});

test("a small inbox of eight differently worded reports still yields candidates", async () => {
  const rows = Array.from({ length: 8 }, (_, i) => ({ id: i + 1, title: `站点${i}：海岸线城际周六加开末班车，详见第${i}期` }));
  assert.equal(verify(await planCandidates(rows), rows), 8);
});

test("source labels on a syndicated story do not break the bridge", async () => {
  const rows = Array.from({ length: 420 }, (_, i) => ({
    id: i + 1, title: `【来源${i}】嫦娥六号成功带回月球背面样品 - 媒体${i}`,
  }));
  const pages = await planCandidates(rows, { policy: { unit: "utf8", budget: 16000 } });
  assert.equal(verify(pages, rows), rows.length);
  assert.ok(pages.length >= 2 && pages.some(page => page.length > 128));
  for (let i = 1; i < pages.length; i++) assert.ok(pages[i].some(id => pages[i - 1].includes(id)));
});

test("generic topic or a shared subscription footer alone is insufficient", async () => {
  const rows = ["人工智能芯片", "人工智能治理", "健康饮食", "设计指南"].map((title, i) => ({
    id: i + 1, title, bodyDigest: "shared-footer",
    previewText: "订阅本专栏了解更多行业动态和精彩内容。感谢各位长期关注和支持！",
  }));
  assert.deepEqual(await planCandidates(rows), []);
});

test("supports pre-abort, event loop cancellation and fails closed for invalid IDs", async () => {
  const controller = new AbortController();
  const rows = Array.from({ length: 2000 }, (_, i) => ({ id: i + 1, title: "Latest news" }));
  setTimeout(() => controller.abort(), 0);
  await assert.rejects(planCandidates(rows, { signal: controller.signal }), { name: "AbortError" });
  await assert.rejects(planCandidates([], { signal: controller.signal }), { name: "AbortError" });
  await assert.rejects(planCandidates([{ id: 1 }, { id: 1 }]));
  await assert.rejects(planCandidates([{ id: 1 }, { id: "2" }]));
});

test("20k synthetic rows: ignore frequent templates, pack remote pairs in bounded calls", async t => {
  const rows = Array.from({ length: 20000 }, (_, i) => ({
    id: i * 7 + 1, title: `今日科技快讯 AI daily news ${i}`,
    previewText: "订阅本专栏了解更多行业动态，点击阅读原文", bodyDigest: "empty",
    feedId: i % 31, source: "Synthetic", url: `https://example.org/item/${i}`,
  }));
  for (let i = 0; i < 3000; i++) {
    rows[i].title = `Rocket${i} Satellite${i} reaches orbit`;
    rows[i + 17000].title = `Satellite${i} in space aboard Rocket${i}`;
  }
  const start = performance.now();
  let last = -1;
  const pages = await planCandidates(rows, { policy: { unit: "utf8", budget: 900000 }, onProgress(done, total) {
    assert.equal(total, rows.length);
    assert.ok(done >= last && done <= total);
    last = done;
  } });
  t.diagnostic(`${pages.length} batches in ${Math.round(performance.now() - start)} ms`);
  assert.equal(last, rows.length);
  assert.equal(verify(pages, rows), 6000);
  assert.equal(pages.length, 1);
  for (let i = 0; i < 3000; i++) assert.ok(together(pages, rows[i].id, rows[i + 17000].id));
});
