import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    if (specifier === "@/api/openai.js") return {
      url: "data:text/javascript," + encodeURIComponent("export const streamChat = () => { throw new Error('unexpected default stream'); }"),
      shortCircuit: true,
    };
    return next(specifier, context);
  }
`));

const {
  createBoardFullTextReader,
  needsFullText,
  runWithConcurrency,
} = await import("../src/toolbox/board/board-fulltext.mjs");
const {
  mergeTopicsMessages,
  parseDigest,
  parseTopics,
  salvageTopics,
  streamSmartDigest,
  topicsMessages,
} = await import("../src/toolbox/board/board.mjs");
const { generateBoard } = await import("../src/toolbox/board/generate-board.js");
const { boardInputPolicy } = await import("../src/toolbox/ai-context.mjs");

test("needsFullText detects empty, short, and truncated RSS bodies while accepting full cached bodies", () => {
  assert.equal(needsFullText(""), true);
  assert.equal(needsFullText("短摘要内容"), true);
  assert.equal(needsFullText("很长的正文".repeat(120) + " 阅读全文"), true);
  assert.equal(needsFullText("Long body text ".repeat(40) + "Read more →"), true);
  assert.equal(needsFullText("很长的正文".repeat(120) + "..."), true);
  assert.equal(needsFullText("这是一段完整的正文内容，包含详细事实和背景。".repeat(25)), false);
});

test("createBoardFullTextReader uses sufficient cached body directly and fetches full text for truncated RSS", async () => {
  const fullHtml = `<article><p>${"完整抓取的正文细节与关键数据。".repeat(35)}</p></article>`;
  const cachedMap = new Map([
    [1, { id: 1, url: "https://example.test/1", content: `<p>${"已有完整缓存正文。".repeat(60)}</p>` }],
    [2, { id: 2, url: "https://example.test/2", content: "<p>简短RSS预告，点击阅读全文</p>" }],
    [3, { id: 3, url: "https://example.test/3", content: "<p>简短预告但网页抓取失败</p>" }],
  ]);
  const fetchCalls = [];
  const reader = createBoardFullTextReader({
    getCached: async (article) => cachedMap.get(article.id) || null,
    fetchFullText: async (article) => {
      fetchCalls.push(article.id);
      if (article.id === 3) throw new Error("network error");
      return { content: fullHtml };
    },
  });

  // Sufficient cached body skips network fetch.
  const r1 = await reader.readDetailed({ id: 1, url: "https://example.test/1", excerpt: "已有完整缓存正文。" }, 5000);
  assert.equal(r1.source, "cached");
  assert.ok(r1.text.length >= 400);
  assert.deepEqual(fetchCalls, []);

  // Short/truncated RSS body triggers automatic full-text fetch and caches in session.
  const r2 = await reader.readDetailed({ id: 2, url: "https://example.test/2", excerpt: "简短RSS预告" }, 5000);
  assert.equal(r2.source, "fetched");
  assert.ok(r2.text.includes("完整抓取的正文细节与关键数据"));
  assert.deepEqual(fetchCalls, [2]);

  // Second read hits session cache without another network call.
  const r2Again = await reader.readDetailed({ id: 2, url: "https://example.test/2", excerpt: "简短RSS预告" }, 5000);
  assert.equal(r2Again.source, "fetched");
  assert.deepEqual(fetchCalls, [2]);

  // Network failure gracefully falls back to cached text.
  const r3 = await reader.readDetailed({ id: 3, url: "https://example.test/3", excerpt: "简短" }, 5000);
  assert.equal(r3.text, "简短预告但网页抓取失败");
  assert.equal(r3.source, "cached");

  // Clear resets session cache.
  reader.clear();
  await reader.readDetailed({ id: 2, url: "https://example.test/2", excerpt: "简短RSS预告" }, 5000);
  assert.deepEqual(fetchCalls, [2, 3, 2]);
});

test("createBoardFullTextReader handles timeout gracefully and propagates caller abort", async () => {
  const reader = createBoardFullTextReader({
    timeoutMs: 25,
    getCached: async () => ({ id: 10, url: "https://example.test/10", content: "<p>短缓存</p>" }),
    fetchFullText: async (_article, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason || new DOMException("Aborted", "AbortError")));
    }),
  });

  // Internal timeout falls back cleanly without throwing.
  const timedOut = await reader.readDetailed({ id: 10, url: "https://example.test/10", excerpt: "" }, 1000);
  assert.equal(timedOut.text, "短缓存");

  // Caller abort throws AbortError.
  reader.clear();
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => reader.readDetailed({ id: 10, url: "https://example.test/10", excerpt: "" }, 1000, { signal: controller.signal }),
    (err) => err?.name === "AbortError",
  );
});

test("runWithConcurrency bounds parallelism and preserves item order", async () => {
  let active = 0;
  let peak = 0;
  const results = await runWithConcurrency([10, 20, 30, 40, 50, 60], 2, async (value) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 10));
    active -= 1;
    return value * 2;
  });
  assert.equal(peak, 2);
  assert.deepEqual(results, [20, 40, 60, 80, 100, 120]);
});

test("streamSmartDigest fetches full text concurrently, reports progress, and injects full body", async () => {
  const articles = [
    { id: 1, number: 1, feedTitle: "深度源", title: "重大安全漏洞", excerpt: "短摘要1", url: "https://a.test/1" },
    { id: 2, number: 2, feedTitle: "快讯源", title: "行业政策发布", excerpt: "短摘要2", url: "https://a.test/2" },
  ];
  const topics = [
    { title: "核心事件", gist: "影响广泛", summary: "两篇报道摘要", importance: 5, articles: [1, 2] },
  ];
  const progressEvents = [];
  let sentMessages = null;
  const controller = new AbortController();
  await streamSmartDigest(topics, articles, {
    policy: boardInputPolicy({ aiContextWindow: "32000" }),
    live: () => true,
    signal: controller.signal,
    readBody: async (article, _limit, { onResult } = {}) => {
      onResult?.({ source: article.id === 1 ? "fetched" : "cached" });
      return article.id === 1 ? "自动抓取到的完整技术细节：漏洞编号 CVE-2026-9999。" : "缓存里的政策全文细节。";
    },
    onProgress: (event) => progressEvents.push(event),
    stream: async (messages, { onChunk }) => {
      sentMessages = messages;
      onChunk("## 核心事件\n详细报告 [1][2]");
    },
    onChunk: () => {},
  });

  assert.ok(sentMessages[1].content.includes("CVE-2026-9999"));
  assert.ok(sentMessages[1].content.includes("缓存里的政策全文细节"));
  const fulltextDone = progressEvents.filter((e) => e.stage === "fulltext").at(-1);
  assert.equal(fulltextDone.completed, 2);
  assert.equal(fulltextDone.total, 2);
  assert.equal(fulltextDone.fetched, 1);
  assert.equal(fulltextDone.cached, 1);
  const writing = progressEvents.find((e) => e.stage === "writing");
  assert.equal(writing.total, 2);
  assert.equal(writing.fetched, 1);
  assert.equal(writing.cached, 1);
});

test("importance-based ranking puts a 1-article critical scoop ahead of a 10-article low-importance flood", () => {
  const raw = JSON.stringify({
    topics: [
      {
        title: "电商日常促销汇总",
        gist: "多家店铺例行打折",
        summary: "十篇例行促销软文。",
        importance: 2,
        importanceReason: "常规促销，信息密度低",
        category: "生活",
        signal: "watch",
        articles: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
      },
      {
        title: "国家级芯片架构重大突破",
        gist: "单篇独家披露量产时间表",
        summary: "一手独家信源确认新架构年底量产，将改变行业格局。",
        importance: 5,
        importanceReason: "影响整个产业链的一手重大突破",
        category: "技术",
        signal: "breaking",
        keyPoints: ["年底进入量产", "能效提升 40%", "已获主流厂商采用"],
        articles: [11],
      },
      {
        title: "行业监管新规征求意见",
        gist: "明确数据合规红线",
        summary: "新规将在下季度生效。",
        importance: 4,
        importanceReason: "直接影响相关企业合规成本",
        category: "政策",
        signal: "milestone",
        articles: [12, 13],
      },
    ],
  });

  const topics = parseTopics(raw, 13);
  assert.deepEqual(topics.map((t) => t.title), [
    "国家级芯片架构重大突破",
    "行业监管新规征求意见",
    "电商日常促销汇总",
  ]);
  assert.equal(topics[0].importance, 5);
  assert.equal(topics[0].signal, "breaking");
  assert.equal(topics[0].category, "技术");
  assert.deepEqual(topics[0].keyPoints, ["年底进入量产", "能效提升 40%", "已获主流厂商采用"]);
  assert.deepEqual(topics[0].articles, [11]);
});

test("topicsMessages and mergeTopicsMessages enforce importance over article count", () => {
  const tMsg = topicsMessages([{ head: "源 · 标题", excerpt: "摘要" }]);
  assert.match(tMsg[0].content, /严禁仅凭文章数量/);
  assert.match(tMsg[0].content, /importance/);

  const mMsg = mergeTopicsMessages([
    {
      title: "重大突破", gist: "独家", summary: "核心事实",
      importance: 5, importanceReason: "改变行业格局", category: "技术",
      keyPoints: ["关键数据"], articles: [1],
    },
  ]);
  assert.match(mMsg[0].content, /候选主题/);
  assert.match(mMsg[0].content, /严禁仅凭关联来源数量/);
  assert.match(mMsg[1].content, /重要度：5\/5/);
  assert.match(mMsg[1].content, /入选理由：改变行业格局/);
  assert.match(mMsg[1].content, /勿以数量论重要性/);
});

test("salvageTopics recovers structured importance metadata from truncated replies", () => {
  const truncated = `{"topics":[{"title":"关键安全预警","gist":"零日漏洞已公开","summary":"影响广泛的服务端组件。","importance":5,"importanceReason":"需立即升级修复","category":"安全","signal":"breaking","keyPoints":["影响版本 2.x","官方已发布补丁"],"articles":[1,2]},{"title":"未写完的主题","gist":"截断`;
  const salvaged = salvageTopics(truncated, 5);
  assert.equal(salvaged.length, 1);
  assert.equal(salvaged[0].title, "关键安全预警");
  assert.equal(salvaged[0].importance, 5);
  assert.equal(salvaged[0].category, "安全");
  assert.equal(salvaged[0].signal, "breaking");
  assert.deepEqual(salvaged[0].keyPoints, ["影响版本 2.x", "官方已发布补丁"]);
});

test("generateBoard checkpoints preserve and validate enriched topic metadata", async () => {
  const input = Array.from({ length: 181 }, (_, index) => ({
    id: index + 1, title: `文章 ${index + 1}`, feedTitle: "源", text: `正文 ${index + 1}`,
  }));
  let saved = null;
  let calls = 0;
  await assert.rejects(generateBoard({
    articles: input,
    onCheckpoint: async (cp) => { saved = cp; },
    stream: async (_messages, { onChunk }) => {
      calls += 1;
      if (calls === 2) throw new Error("第二批中断");
      onChunk(JSON.stringify({
        topics: [{
          title: "高价值事件", gist: "核心结论", summary: "详细摘要",
          importance: 5, importanceReason: "影响深远", category: "技术",
          signal: "milestone", keyPoints: ["要点A", "要点B"], articles: [1],
        }],
      }));
      return { finishReason: "stop" };
    },
  }), /第二批中断/);

  assert.equal(saved.topics[0].importance, 5);
  assert.equal(saved.topics[0].category, "技术");
  // Resume from checkpoint with enriched topics succeeds cleanly.
  const resumed = await generateBoard({
    articles: input,
    checkpoint: saved,
    stream: async (_messages, { onChunk }) => {
      onChunk(JSON.stringify({
        topics: [{
          title: "最终高价值事件", gist: "核心结论", summary: "最终摘要",
          importance: 5, importanceReason: "影响深远", category: "技术",
          signal: "milestone", keyPoints: ["要点A"], articles: [1],
        }],
      }));
      return { finishReason: "stop" };
    },
  });
  assert.equal(resumed.topics[0].importance, 5);
  assert.equal(resumed.topics[0].signal, "milestone");
});

test("parseDigest parses structured paragraphs, bullets, and quote blocks while preserving parts compatibility", () => {
  const text = [
    "## 重大技术发布",
    "新模型正式开源，性能大幅跃升 [1]。",
    "- 推理成本下降 60% [1]",
    "- 支持百万级上下文 [2]",
    "> 这将加速端侧 AI 应用普及 [1][99]",
  ].join("\n");

  const sections = parseDigest(text, 5, [1, 2]);
  assert.equal(sections.length, 1);
  assert.equal(sections[0].title, "重大技术发布");
  // Flat parts compatibility preserved.
  assert.ok(sections[0].parts.some((p) => p.cite === 1));
  assert.ok(sections[0].parts.some((p) => p.cite === 2));
  assert.ok(!sections[0].parts.some((p) => p.cite === 99));
  // Structured blocks parsed accurately.
  assert.deepEqual(sections[0].blocks.map((b) => b.type), ["paragraph", "bullet", "bullet", "quote"]);
  assert.deepEqual(sections[0].blocks[1].parts, [{ text: "推理成本下降 60% " }, { cite: 1 }]);
  assert.deepEqual(sections[0].blocks[3].parts, [{ text: "这将加速端侧 AI 应用普及 " }, { cite: 1 }]);
});

test("createBoardFullTextReader does not let small limit poison cache or trigger unnecessary fetch, and handles fetch:false -> fetch:true", async () => {
  const longText = "完整正文内容，包含丰富细节与数据。".repeat(40);
  let fetchCount = 0;
  const reader = createBoardFullTextReader({
    getCached: async (article) => {
      if (article.id === 1) return { id: 1, url: "https://example.test/1", content: `<p>${longText}</p>` };
      return { id: 2, url: "https://example.test/2", content: "<p>短预告...</p>" };
    },
    fetchFullText: async (article) => {
      fetchCount += 1;
      return { content: `<p>${"抓取后的完整文章内容。".repeat(30)}</p>` };
    },
  });

  // Small limit on a long cached body must NOT trigger fetch and must cache full text.
  const clipped = await reader.readDetailed({ id: 1, url: "https://example.test/1", excerpt: "完整正文" }, 120);
  assert.equal(clipped.source, "cached");
  assert.equal(clipped.text.length, 120);
  assert.equal(fetchCount, 0);

  // Subsequent read with larger limit receives full cached text, not the 120-char slice.
  const full = await reader.readDetailed({ id: 1, url: "https://example.test/1", excerpt: "完整正文" }, 2000);
  assert.equal(full.source, "cached");
  assert.ok(full.text.length >= 600);
  assert.equal(fetchCount, 0);

  // Reading with fetch:false does not block a later fetch:true call from fetching full text.
  const previewOnly = await reader.readDetailed({ id: 2, url: "https://example.test/2", excerpt: "短预告" }, 500, { fetch: false });
  assert.equal(previewOnly.text, "短预告...");
  assert.equal(fetchCount, 0);

  const fetched = await reader.readDetailed({ id: 2, url: "https://example.test/2", excerpt: "短预告" }, 500, { fetch: true });
  assert.equal(fetched.source, "fetched");
  assert.ok(fetched.text.includes("抓取后的完整文章内容"));
  assert.equal(fetchCount, 1);
});

test("createBoardFullTextReader enforces timeout even if fetchFullText ignores AbortSignal", async () => {
  const reader = createBoardFullTextReader({
    timeoutMs: 30,
    getCached: async () => ({ id: 99, url: "https://example.test/99", content: "<p>本地短缓存</p>" }),
    fetchFullText: () => new Promise(() => { /* deliberately never settles and ignores signal */ }),
  });

  const started = Date.now();
  const result = await reader.readDetailed({ id: 99, url: "https://example.test/99", excerpt: "" }, 1000);
  assert.equal(result.text, "本地短缓存");
  assert.ok(Date.now() - started < 1000);
});

test("parseTopics promotes a late critical topic even when AI returns more than MAX_TOPICS items", () => {
  const topics = [
    ...Array.from({ length: 7 }, (_, i) => ({
      title: `低价值水文 ${i + 1}`,
      gist: "常规快讯",
      summary: "多篇重复报道。",
      importance: 2,
      articles: [i * 2 + 1, i * 2 + 2],
    })),
    {
      title: "排在第八位的重磅独家",
      gist: "单篇重大突破",
      summary: "改变行业格局的核心新闻。",
      importance: 5,
      articles: [15],
    },
  ];

  const parsed = parseTopics(JSON.stringify({ topics }), 15);
  assert.equal(parsed.length, 7);
  assert.equal(parsed[0].title, "排在第八位的重磅独家");
  assert.equal(parsed[0].importance, 5);
});

test("parseTopics excess absorption drops unscored topic instead of scored topic when 其他 is present", () => {
  const topics = [
    { title: "事件1", gist: "g", summary: "s", importance: 5, articles: [1] },
    { title: "事件2", gist: "g", summary: "s", importance: 4, articles: [2] },
    { title: "事件3", gist: "g", summary: "s", importance: 4, articles: [3] },
    { title: "事件4", gist: "g", summary: "s", importance: 3, articles: [4] },
    { title: "事件5", gist: "g", summary: "s", importance: 3, articles: [5] },
    { title: "事件6", gist: "g", summary: "s", importance: 2, articles: [6] },
    { title: "无评分事件", gist: "g", summary: "s", articles: [7, 8, 9] },
    { title: "其他", gist: "", summary: "", articles: [10] },
  ];

  const parsed = parseTopics(JSON.stringify({ topics }), 10);
  assert.equal(parsed.length, 7);
  assert.ok(parsed.some((t) => t.title === "事件6"), "scored topic must be kept");
  assert.ok(!parsed.some((t) => t.title === "无评分事件"), "unscored topic should be absorbed into 其他");
  assert.equal(parsed.at(-1).title, "其他");
});

test("salvageTopics handles importance before title and rejects out-of-range importance values", () => {
  const raw = `{"topics":[{"importance":5,"title":"先写重要度的事件","gist":"重点","summary":"摘要","articles":[1]},{"title":"异常分数事件","importance":10,"gist":"重点","summary":"摘要","articles":[2]},{"title":"截断`;
  const salvaged = salvageTopics(raw, 5);
  assert.equal(salvaged.length, 2);
  assert.equal(salvaged[0].title, "先写重要度的事件");
  assert.equal(salvaged[0].importance, 5);
  assert.equal(salvaged[1].title, "异常分数事件");
  assert.equal(salvaged[1].importance, undefined);
});

test("boardViewMode preference loads from and persists to host-backed storage", async () => {
  const { initializePreferences, getPreference, setPreference, flushPreferences } = await import("../src/toolbox/preferences.js");
  const writes = [];
  await initializePreferences({
    storage: {
      async get() { return { boardViewMode: "timeline" }; },
      async set(_, value) { writes.push(value); },
      secure: { async get() { return null; }, async set() {}, async remove() {} },
    },
  });
  assert.equal(getPreference("boardViewMode"), "timeline");
  setPreference("boardViewMode", "brief");
  assert.equal(getPreference("boardViewMode"), "brief");
  await flushPreferences();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].boardViewMode, "brief");

  // Setting the same value or a non-string value must not trigger extra writes.
  setPreference("boardViewMode", "brief");
  setPreference("boardViewMode", 123);
  setPreference("boardViewMode", null);
  await flushPreferences();
  assert.equal(writes.length, 1);
  assert.equal(getPreference("boardViewMode"), "brief");
});

test("board body cache bounds retained text by bytes and promotes recent reads without truncating results", async () => {
  const reads = [];
  const reader = createBoardFullTextReader({
    maxCacheBytes: 2100,
    getCached: async ({ id }) => {
      reads.push(id);
      return { id, content: "文".repeat(id === 4 ? 2000 : 500) };
    },
  });
  for (const id of [1, 2, 1, 3, 4, 1, 2, 4]) {
    assert.equal((await reader.read({ id })).length, id === 4 ? 2000 : 500);
  }
  assert.deepEqual(reads, [1, 2, 3, 4, 2, 4]);
  reader.clear();
  await reader.read({ id: 2 });
  assert.equal(reads.length, 7);
});
