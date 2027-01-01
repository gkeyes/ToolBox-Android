import test from "node:test";
import assert from "node:assert/strict";
import { articleNumbers, arrivedAt, batchArticles, batchTopics, boardArticleIds, digestArticleNumbers, digestMessages, streamSmartDigest, expandTopics, fitArticles, mapBatchTopics, MAX_BATCH_ARTICLES, MAX_TOPICS, mergeTopicsMessages, parseDigest, parseTopics, PROMPT_BUDGET, todaysUnread, topicsMessages } from "../src/toolbox/board/board.mjs";
import { boardInputPolicy, measureMessages } from "../src/toolbox/ai-context.mjs";

test("today's unread: arrived since local midnight, visible feeds, newest first", () => {
  const now = new Date(2026, 9, 16, 13, 0);
  const at = (h, d = 16) => new Date(2026, 9, d, h, 0).toISOString();
  const rows = [
    { id: 1, feedId: 1, status: "unread", published_at: at(9), created_at: at(9) },
    { id: 2, feedId: 1, status: "read", published_at: at(10), created_at: at(10) },
    { id: 3, feedId: 2, status: "unread", published_at: at(11), created_at: at(11) },
    { id: 4, feedId: 1, status: "unread", published_at: at(20, 15), created_at: at(8) },
    { id: 5, feedId: 1, status: "unread", published_at: at(20, 15), created_at: at(21, 15) },
    { id: 6, feedId: 1, status: "unread", published_at: at(12), created_at: at(12) },
  ];
  assert.deepEqual(todaysUnread(rows, { now, isVisibleFeed: (id) => id === 1 }).map((row) => row.id), [6, 1, 4]);
});

test("a future timestamp does not make an old article today's, or sort first", () => {
  const now = new Date(2026, 9, 16, 13, 0);
  const at = (h, d = 16) => new Date(2026, 9, d, h, 0).toISOString();
  const rows = [
    { id: 1, feedId: 1, status: "unread", published_at: at(9, 17), created_at: at(9, 15) },
    { id: 2, feedId: 1, status: "unread", published_at: at(23), created_at: at(10) },
    { id: 3, feedId: 1, status: "unread", published_at: at(12), created_at: at(12) },
  ];
  assert.deepEqual(todaysUnread(rows, { now }).map((row) => row.id), [3, 2]);
  assert.equal(arrivedAt(rows[1], now.getTime()), new Date(2026, 9, 16, 10, 0).getTime());
});

test("the prompt stays within its budget on a busy day, keeping the newest articles", () => {
  const many = Array.from({ length: 400 }, (_, i) => ({ id: i + 1, feedTitle: "某个很长的订阅源名字", title: "标题".repeat(40), text: "正文".repeat(400) }));
  const { articles, skipped } = fitArticles(many);
  assert.ok(articles.length > 20 && articles.length <= 150);
  assert.equal(articles[0].id, 1);
  assert.equal(skipped, many.length - articles.length);
  const user = topicsMessages(articles)[1].content;
  assert.ok(user.length <= PROMPT_BUDGET + 600, `prompt ${user.length}`);
});

const promptSize = (messages) => messages.reduce((sum, message) => sum + message.content.length, 0);

test("long-context plans read 1000 Chinese previews together without a 150-article cap", () => {
  const all = Array.from({ length: 1000 }, (_, index) => ({
    id: index + 1, title: `今日新闻 ${index + 1}`, feedTitle: "新闻订阅",
    text: "这是一段保留上下文的新闻预览。".repeat(30),
  }));
  const policy = boardInputPolicy({ aiContextWindow: "1000000" });
  const { articles, batches } = batchArticles(all, policy);
  assert.equal(batches.length, 1);
  assert.equal(articles.length, 1000);
  assert.equal(articles.at(-1).number, 1000);
  assert.ok(articles.every((article) => article.excerpt.length >= 200), "larger inputs retain useful previews");
  for (const brief of [false, true]) assert.ok(measureMessages(topicsMessages(batches[0], { brief }), policy) <= policy.budget);
  assert.ok(all.every((article) => !Object.hasOwn(article, "number")), "preparing a plan does not mutate cached input");
});

test("model-aware batches bound complete multilingual prompts and preserve every source", () => {
  const all = Array.from({ length: 1001 }, (_, index) => ({
    id: index + 1, title: `新闻${index + 1}${"长标题😀".repeat(30)}`, feedTitle: "订阅源".repeat(20),
    text: "中文与 English 🧑🏽‍🚀 多语新闻。".repeat(80),
  }));
  for (const policy of [boardInputPolicy({ aiContextWindow: "32000" }), boardInputPolicy({ aiModel: "unknown-proxy" })]) {
    const { articles, batches } = batchArticles(all, policy);
    // The 32K window must split this fixture; the unknown-model compatibility
    // budget (256000 chars) now fits it in one batch (measured ~255812), so
    // only the per-batch budget assertions below bind both policies.
    assert.ok(policy.unit === "utf8" ? batches.length > 1 : batches.length >= 1);
    assert.deepEqual(articles.map((article) => article.id), all.map((article) => article.id));
    assert.deepEqual(articles.map((article) => article.number), all.map((_, index) => index + 1));
    assert.deepEqual(batches.flat(), articles);
    for (const batch of batches) {
      assert.ok(batch.every((article) => article.excerpt.length >= 39 && article.excerpt.length <= 280));
      for (const brief of [false, true]) assert.ok(measureMessages(topicsMessages(batch, { brief }), policy) <= policy.budget);
    }
    const candidates = Array.from({ length: 100 }, (_, index) => ({ title: `主题 ${index}`, gist: "重点".repeat(40), summary: "事实摘要".repeat(100), articles: [index + 1] }));
    const groups = batchTopics(candidates, policy);
    assert.deepEqual(groups.flat(), candidates);
    for (const group of groups) {
      for (const brief of [false, true]) assert.ok(measureMessages(mergeTopicsMessages(group, { brief }), policy) <= policy.budget);
    }
  }
  assert.throws(() => batchArticles(all, { unit: "utf8", budget: -1 }), /容量设置无效/);
});

test("unknown models keep the compatibility budget while short input is no longer split by article count", () => {
  const policy = boardInputPolicy({ aiModel: "private-alias" });
  const { batches } = batchArticles(Array.from({ length: 181 }, (_, index) => ({ id: index + 1, title: `文章 ${index}` })), policy);
  assert.equal(batches.length, 1);
  assert.equal(batches[0].length, 181);
  assert.ok(measureMessages(topicsMessages(batches[0], { brief: true }), policy) <= policy.budget);
});

test("long-context citation ranges in the middle of the input preserve their real sources", () => {
  const expected = Array.from({ length: 300 }, (_, index) => index + 501);
  assert.deepEqual(articleNumbers("501-800", 1000), expected);
  assert.deepEqual(articleNumbers("800-501", 1000), expected);
  assert.deepEqual(articleNumbers("1-99999", 1000), []);
  assert.deepEqual(articleNumbers("501-800", Infinity), [], "unknown input sizes retain a bounded expansion");
  const topics = parseTopics(JSON.stringify({ topics: [{ title: "选中的事件", gist: "重点", summary: "事实", articles: ["501-800"] }] }), 1000);
  assert.deepEqual(topics[0].articles, expected);
});

test("a day of more than 1000 articles is fully analysed in bounded requests, including brief retries", () => {
  const all = Array.from({ length: 1001 }, (_, index) => Object.freeze({
    id: 9000 + index,
    number: -1,
    feedTitle: "订阅源".repeat(30),
    title: `第${index + 1}篇：${"新闻标题".repeat(60)}`,
    text: "文章预览".repeat(300),
  }));
  const { articles, batches } = batchArticles(all);
  assert.equal(articles.length, all.length);
  assert.deepEqual(articles.map((article) => article.id), all.map((article) => article.id));
  assert.deepEqual(articles.map((article) => article.number), all.map((_, index) => index + 1));
  assert.ok(batches.length > 1);
  assert.deepEqual(batches.flat(), articles);
  for (const batch of batches) {
    assert.ok(batch.length > 0 && batch.length <= MAX_BATCH_ARTICLES);
    assert.ok(batch.every((article) => article.head && article.excerpt.length >= 40));
    for (const brief of [false, true]) {
      const messages = topicsMessages(batch, { brief });
      assert.ok(promptSize(messages) <= PROMPT_BUDGET);
      // Each independent analysis uses local indices, not the snapshot's offset.
      const numbers = [...messages[1].content.matchAll(/^\[(\d+)\] /gm)].map((match) => Number(match[1]));
      assert.deepEqual(numbers, batch.map((_, index) => index + 1));
    }
  }
  assert.equal(batches.at(-1).at(-1), articles.at(-1));
  assert.equal(articles.at(-1).number, 1001);
  assert.ok(all.every((article) => article.number === -1));
  assert.deepEqual(batchArticles([]), { articles: [], batches: [] });
});

test("local replies from later batches retain their real article identities", () => {
  const { articles, batches } = batchArticles(Array.from({ length: 450 }, (_, index) => ({ id: 10000 + index, title: `文章${index + 1}` })));
  assert.deepEqual(batches.map((batch) => batch.length), [150, 150, 150]);
  const topics = mapBatchTopics([
    { title: "第二批事件", articles: [150, 1, 1, 151, 0, -1, 1.5, "2"] },
    { title: "第二批另一个事件", articles: [150, 2] },
    { title: "无来源", articles: [900] },
  ], batches[1]);
  assert.deepEqual(topics.map((topic) => topic.articles), [[151, 300], [152]]);
  assert.deepEqual(boardArticleIds(topics, articles), [10150, 10299, 10151]);
  const last = mapBatchTopics([{ title: "最后一篇", articles: [150] }], batches[2]);
  assert.deepEqual(last[0].articles, [450]);
  assert.deepEqual(boardArticleIds(last, articles), [10449]);
});

test("large candidate sets merge in bounded levels without putting article-ID arrays in the prompt", () => {
  const candidates = Array.from({ length: 800 }, (_, index) => ({
    title: `候选${index + 1}${"很长的主题".repeat(30)}`,
    gist: "候选重点".repeat(80),
    summary: "摘要依据".repeat(200),
    articles: [900000001 + index * 2, 900000002 + index * 2],
  }));
  assert.deepEqual(batchTopics(candidates).flat(), candidates);
  assert.deepEqual(batchTopics([]), []);
  let current = candidates;
  let levels = 0;
  while (current.length > MAX_TOPICS) {
    const next = [];
    for (const batch of batchTopics(current)) {
      for (const brief of [false, true]) {
        const messages = mergeTopicsMessages(batch, { brief });
        assert.ok(promptSize(messages) <= PROMPT_BUDGET);
        assert.match(messages[0].content, /候选主题/);
        assert.doesNotMatch(messages[1].content, /90000000[12]/);
        const numbers = [...messages[1].content.matchAll(/^\[(\d+)\] /gm)].map((match) => Number(match[1]));
        assert.deepEqual(numbers, batch.map((_, index) => index + 1));
      }
      // Simulate an AI grouping its candidates; only the code expands sources.
      const reply = JSON.stringify({ topics: [{ title: "汇总", summary: "共同事件", articles: batch.map((_, index) => index + 1) }] });
      next.push(...expandTopics(parseTopics(reply, batch.length), batch));
    }
    assert.ok(next.length < current.length);
    current = next;
    levels += 1;
  }
  assert.ok(levels >= 2);
  assert.deepEqual(current.flatMap((topic) => topic.articles), candidates.flatMap((topic) => topic.articles));
});

test("only selected candidates contribute sources, with no invented or duplicate global references", () => {
  const candidates = [
    { title: "未入选", articles: [1, 2] },
    { title: "入选", articles: [500, 700] },
    { title: "另一候选", articles: [700, 900, -1, 0, 1.5, "2"] },
  ];
  const final = expandTopics([
    { title: "主题", summary: "采用第二个候选", articles: [2, 2, 1000] },
    { title: "另一主题", articles: [3, -1] },
  ], candidates);
  assert.deepEqual(final.map((topic) => topic.articles), [[500, 700], [900]]);
  assert.ok(!final.flatMap((topic) => topic.articles).some((number) => number === 1 || number === 2));
  assert.deepEqual(candidates[2].articles, [700, 900, -1, 0, 1.5, "2"]);
});

test("board read IDs are the exact final membership, never all analysed candidates", () => {
  const articles = [{ id: 41 }, { id: 42 }, { id: 41 }, { id: 0 }, { id: -3 }, { id: 1.5 }, { id: "43" }, { id: 44 }];
  const topics = [
    { articles: [1, 3, 4, 5, 6, 7, 9, 0, -1, 1.5, "2"] },
    { articles: [8, 1] },
  ];
  assert.deepEqual(boardArticleIds(topics, articles), [41, 44]);
  assert.deepEqual(boardArticleIds([], articles), []);
  assert.deepEqual(boardArticleIds(topics, []), []);
});

test("a large digest keeps every topic summary and fairly samples only included sources using global numbers", () => {
  const articles = Array.from({ length: 10001 }, (_, index) => ({
    id: 50000 + index,
    number: index + 1,
    title: `原文${index + 1}`,
    head: `${index < 2000 ? "未入选原文" : "入选原文"}${"标题".repeat(100)}`,
    excerpt: "原文预览".repeat(100),
  }));
  const topics = Array.from({ length: MAX_TOPICS }, (_, index) => {
    const from = 2001 + index * 1000;
    return {
      title: `主题${index + 1}`,
      gist: `重点${index + 1}`,
      summary: `第${index + 1}个主题的完整摘要。${"汇总事实".repeat(200)}`,
      articles: Array.from({ length: index === MAX_TOPICS - 1 ? 2001 : 1000 }, (_, offset) => from + offset),
    };
  });
  // Ensure a five-digit, very late reference is represented, not renumbered.
  topics.at(-1).articles.reverse();
  const messages = digestMessages(topics, articles);
  const numbers = digestArticleNumbers(topics, articles);
  assert.ok(promptSize(messages) <= PROMPT_BUDGET);
  assert.match(messages[0].content, /全部看板主题摘要/);
  assert.match(messages[0].content, /代表性原文/);
  for (let index = 0; index < topics.length; index++) {
    assert.match(messages[1].content, new RegExp(`第${index + 1}个主题的完整摘要`));
  }
  const included = new Set(topics.flatMap((topic) => topic.articles));
  assert.ok(numbers.length < included.size);
  assert.ok(numbers.every((number) => included.has(number)));
  assert.ok(numbers.includes(10001));
  assert.doesNotMatch(messages[1].content, /未入选原文/);
  const rawNumbers = [...messages[1].content.matchAll(/^\[(\d+)\] /gm)].map((match) => Number(match[1]));
  assert.deepEqual(rawNumbers, numbers);
  const counts = topics.map((topic) => numbers.filter((number) => topic.articles.includes(number)).length);
  assert.ok(counts.every((count) => count > 0));
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 1);
});

test("digest citations keep explicit nonconsecutive numbers and snapshots still work after their articles are read", () => {
  const articles = [
    { id: 99, number: 151, title: "来源甲", feedTitle: "甲", text: "事实甲", status: "read" },
    { id: 100, number: 1001, title: "来源乙", feedTitle: "乙", text: "事实乙", status: "read" },
  ];
  const topics = [{ title: "事件", gist: "发生了什么", summary: "甲和乙说明了事件", articles: [151, 1001] }];
  const user = digestMessages(topics, articles)[1].content;
  assert.match(user, /甲和乙说明了事件/);
  assert.match(user, /\[151\] 甲 · 来源甲\n事实甲/);
  assert.match(user, /\[1001\] 乙 · 来源乙\n事实乙/);
  assert.deepEqual(digestArticleNumbers(topics, articles), [151, 1001]);
  assert.doesNotMatch(user, /^\[1\] /m);
});

test("digest citation allowlists reject real but unused articles and accept both sets and arrays", () => {
  const text = "## 事件\n内容[1][2][3][9]";
  const cites = (sections) => sections.flatMap((section) => section.parts.filter((part) => part.cite).map((part) => part.cite));
  assert.deepEqual(cites(parseDigest(text, 10)), [1, 2, 3, 9]);
  assert.deepEqual(cites(parseDigest(text, 10, new Set([1, 3, 99]))), [1, 3]);
  assert.deepEqual(cites(parseDigest(text, 10, [1, 3])), [1, 3]);
  assert.deepEqual(cites(parseDigest(text, 10, [])), []);
});

test("preview text is used as is: code like List<T> survives", () => {
  const { articles } = fitArticles([{ id: 1, feedTitle: "博客", title: "泛型", text: "返回 List<T> 和 a &amp; b" }]);
  assert.equal(articles[0].excerpt, "返回 List<T> 和 a &amp; b");
});

test("topics: real, unique article numbers; empty topics dropped; fenced JSON accepted", () => {
  const text = "```json\n" + JSON.stringify({ topics: [
    { title: "**AI 降价**", gist: "推理成本下降", summary: "多家公司…", articles: [1, 2, 2, 9] },
    { title: "台风", gist: "明晚登陆", articles: [2, 3] },
    { title: "空", articles: [9] },
    { title: "", articles: [4] },
  ] }) + "\n```";
  const topics = parseTopics(text, 4);
  assert.deepEqual(topics.map((topic) => [topic.title, topic.articles]), [["AI 降价", [1, 2]], ["台风", [3]]]);
  assert.throws(() => parseTopics("抱歉，我无法完成", 4), /无法识别/);
  assert.throws(() => parseTopics("{\"topics\":[]}", 4), /没有归出主题/);
});

test("digest: citations become links; text parts are never empty", () => {
  const sections = parseDigest("## 台风\n明晚登陆[1][2]。[9]沿海停课[3]", 3);
  assert.equal(sections.length, 1);
  assert.deepEqual(sections[0].parts, [{ text: "明晚登陆" }, { cite: 1 }, { cite: 2 }, { text: "。" }, { text: "沿海停课" }, { cite: 3 }]);
  assert.ok(sections[0].parts.every((part) => "cite" in part || part.text.length > 0));
});

test("digest prompt carries the topic outline and the numbered articles", () => {
  const { articles } = fitArticles([{ id: 7, feedTitle: "A", title: "一", text: "x" }]);
  const [system, user] = digestMessages([{ title: "主题", gist: "重点", articles: [1] }], articles);
  assert.match(system.content, /## 主题名/);
  assert.match(user.content, /1\. 主题：重点（文章 \[1\]）/);
  assert.match(user.content, /\[1\] A · 一/);
});

test("topics: a bare JSON array and a reply with bracketed remarks are read", () => {
  const item = { title: "主题", gist: "重点", summary: "摘要", articles: [1] };
  assert.equal(parseTopics(JSON.stringify([item]), 3)[0].title, "主题");
  assert.equal(parseTopics(`好的 [1]：\n${JSON.stringify({ topics: [item] })}\n以上 {完}`, 3)[0].title, "主题");
});

test("the whole topics prompt stays within the budget", () => {
  const many = Array.from({ length: 220 }, (_, i) => ({ id: i, feedTitle: "很长的订阅源名字".repeat(4), title: "标题".repeat(60), text: "正文".repeat(400) }));
  const { articles } = fitArticles(many);
  const size = topicsMessages(articles).reduce((sum, message) => sum + message.content.length, 0);
  assert.ok(size <= PROMPT_BUDGET, `${size} > ${PROMPT_BUDGET}`);
});

test("with hideDuplicates, today's unread keeps only the newest copy of a title or URL", () => {
  const now = new Date(2026, 9, 16, 13, 0);
  const at = (h) => new Date(2026, 9, 16, h, 0).toISOString();
  const rows = [
    { id: 1, feedId: 1, status: "unread", title: "同题", url: "https://a.example/1", published_at: at(9), created_at: at(9) },
    { id: 2, feedId: 1, status: "unread", title: "同题", url: "https://a.example/2", published_at: at(11), created_at: at(11) },
    { id: 3, feedId: 1, status: "unread", title: "别的", url: "https://a.example/2", published_at: at(10), created_at: at(10) },
    { id: 4, feedId: 1, status: "unread", title: "第四", url: "https://a.example/4", published_at: at(8), created_at: at(8) },
  ];
  assert.deepEqual(todaysUnread(rows, { now, hideDuplicates: true }).map((row) => row.id), [2, 4]);
  assert.deepEqual(todaysUnread(rows, { now }).map((row) => row.id), [2, 3, 1, 4]);
});

// Replies that are not valid JSON still give their topics: a stray " inside a
// value, a trailing comma, numbers written as strings, a reply cut off mid-way.
test("parseTopics reads topics from replies that are not valid JSON", () => {
  const stray = '{"topics":[{"title":"苹果发布"新品"","gist":"一句","summary":"他说"好"。","articles":[1,2]},{"title":"B","gist":"g","summary":"s","articles":[3]}]}';
  assert.deepEqual(parseTopics(stray, 5).map((topic) => [topic.title, topic.articles]), [["苹果发布\"新品\"", [1, 2]], ["B", [3]]]);
  assert.deepEqual(parseTopics('{"topics":[{"title":"A","gist":"g","summary":"s","articles":[1,2],},]}', 5).map((topic) => topic.articles), [[1, 2]]);
  const cut = '```json\n{"topics":[{"title":"A","gist":"g","summary":"s","articles":["1","[2]"]},{"title":"B","gist":"g","summary":"s","articles":[3';
  assert.deepEqual(parseTopics(cut, 5).map((topic) => [topic.title, topic.articles]), [["A", [1, 2]]]);
  assert.throws(() => parseTopics("今天没有什么值得看的。", 5), /无法识别/);
});

test("article references keep their numbers: lists, ranges and 2.0 are not glued together", async () => {
  const { articleNumbers, parseTopics, salvageTopics } = await import("../src/toolbox/board/board.mjs");
  assert.deepEqual(articleNumbers("1-3", 9), [1, 2, 3]);
  assert.deepEqual(articleNumbers("1,2", 9), [1, 2]);
  assert.deepEqual(articleNumbers("1、2", 9), [1, 2]);
  assert.deepEqual(articleNumbers("2.0", 9), [2]);
  assert.deepEqual(articleNumbers("[4]", 9), [4]);
  assert.deepEqual(articleNumbers(2.5, 9), []);
  assert.deepEqual(articleNumbers("第三篇", 9), []);
  // A range one past the last article is trimmed, not dropped; one longer
  // than the board by more ("1-50" of 12) is junk.
  assert.deepEqual(articleNumbers("2-10", 9), [2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(articleNumbers("8-10", 9), [8, 9]);
  assert.deepEqual(articleNumbers("8-100", 9), []);
  assert.deepEqual(articleNumbers("1-50", 12), []);
  assert.deepEqual(articleNumbers("1-13", 12).length, 12);
  assert.deepEqual(articleNumbers("12-1", 12).length, 12);
  assert.deepEqual(articleNumbers("1-3", 3), [1, 2, 3]);
  // Ranges over the whole board give up only what other topics claim; no article drops off.
  for (const range of ['"1-12"', '"12-1"', '"1-13"', '"1-6","7-12"', '"1-6,7-12"']) {
    const whole = parseTopics(`{"topics":[{"title":"全部","articles":[${range}]},{"title":"台风","articles":[4,5]}]}`, 12);
    assert.deepEqual(whole.map((topic) => [topic.title, topic.articles]), [["全部", [1, 2, 3, 6, 7, 8, 9, 10, 11, 12]], ["台风", [4, 5]]], range);
  }
  // Ranges over nearly the whole board only give up what another topic claims, whichever comes first.
  for (const [reply, count, expected] of [
    ['{"topics":[{"title":"全部","articles":["1-11"]},{"title":"台风","articles":[4,5]}]}', 12, [["全部", [1, 2, 3, 6, 7, 8, 9, 10, 11]], ["台风", [4, 5]]]],
    ['{"topics":[{"title":"全部","articles":["2-12"]},{"title":"台风","articles":[4,5]}]}', 12, [["全部", [2, 3, 6, 7, 8, 9, 10, 11, 12]], ["台风", [4, 5]]]],
    ['{"topics":[{"title":"大","articles":["1-11"]},{"title":"小","articles":[11,12]}]}', 12, [["大", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]], ["小", [11, 12]]]],
    ['{"topics":[{"title":"小","articles":[11]},{"title":"大","articles":["1-11"]}]}', 12, [["小", [11]], ["大", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]]]],
    ['{"topics":[{"title":"大","articles":["1-11"]},{"title":"小","articles":[12]},{"title":"丙","articles":[3]}]}', 12, [["大", [1, 2, 4, 5, 6, 7, 8, 9, 10, 11]], ["小", [12]], ["丙", [3]]]],
    ['{"topics":[{"title":"大","articles":["1-18"]},{"title":"小","articles":["18-20"]}]}', 20, [["大", Array.from({ length: 17 }, (_, i) => i + 1)], ["小", [18, 19, 20]]]],
    ['{"topics":[{"title":"大","articles":["1-9"]},{"title":"小","articles":[9,10]}]}', 10, [["大", [1, 2, 3, 4, 5, 6, 7, 8]], ["小", [9, 10]]]],
  ]) assert.deepEqual(parseTopics(reply, count).map((topic) => [topic.title, topic.articles]), expected, reply);
  // However a whole-board topic is written, it gives up only the overlap (recheck-147 F1, F2).
  for (const range of ['"1-11",12', '"1-10",11,12', '"1-10,11,12"', '"1-12"']) {
    const whole = parseTopics(`{"topics":[{"title":"全部","articles":[${range}]},{"title":"乙","articles":[4]}]}`, 12);
    assert.deepEqual(whole.map((topic) => [topic.title, topic.articles]), [["全部", [1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12]], ["乙", [4]]], range);
  }
  assert.deepEqual(parseTopics('{"topics":[{"title":"甲","articles":[1]},{"title":"全部","articles":["1-7",8]}]}', 8).map((topic) => [topic.title, topic.articles]), [["甲", [1]], ["全部", [2, 3, 4, 5, 6, 7, 8]]]);
  // Salvaged from broken JSON, the same.
  const broken = parseTopics('{"topics":[{"title":"全部","summary":"有"引号"","articles":["1-12"]},{"title":"台风","summary":"s","articles":[4,5]}]}', 12);
  assert.deepEqual(broken.map((topic) => [topic.title, topic.articles]), [["全部", [1, 2, 3, 6, 7, 8, 9, 10, 11, 12]], ["台风", [4, 5]]]);
  // An explicit number beside such a range is kept the same way; a range over part of the board stays.
  const mixed = parseTopics('{"topics":[{"title":"全部","articles":["1-12", 3]},{"title":"台风","articles":[4,5]}]}', 12);
  assert.deepEqual(mixed.map((topic) => [topic.title, topic.articles]), [["全部", [1, 2, 3, 6, 7, 8, 9, 10, 11, 12]], ["台风", [4, 5]]]);
  const part = parseTopics('{"topics":[{"title":"前半","articles":["1-10"]},{"title":"台风","articles":[11,12]}]}', 12);
  assert.deepEqual(part.map((topic) => topic.articles.length), [10, 2]);
  // A board whose only topic is all of it keeps it, as does one listing the articles one by one.
  assert.deepEqual(parseTopics('{"topics":[{"title":"全部","articles":["1-12"]}]}', 12)[0].articles.length, 12);
  assert.deepEqual(parseTopics('{"topics":[{"title":"全部","articles":[1,2,3,4,5,6,7,8,9,10,11,12]},{"title":"乙","articles":[1]}]}', 12)[0].articles.length, 12);
  // A second topic with no real article does not count as another grouping; nor does a second catch-all.
  assert.deepEqual(parseTopics('{"topics":[{"title":"全部","articles":["1-12"]},{"title":"坏","articles":[99]}]}', 12).map((topic) => [topic.title, topic.articles.length]), [["全部", 12]]);
  assert.deepEqual(parseTopics('{"topics":[{"title":"全部","articles":["1-12"]},{"title":"又全部","articles":["1-11"]}]}', 12).map((topic) => [topic.title, topic.articles.length]), [["全部", 12]]);
  // A near-whole range beside a topic of the rest splits the board in two: both stay.
  for (const [reply, count, sizes] of [
    ['{"topics":[{"title":"大","articles":["1-11"]},{"title":"小","articles":[12]}]}', 12, [11, 1]],
    ['{"topics":[{"title":"大","articles":["1-9"]},{"title":"小","articles":[10]}]}', 10, [9, 1]],
    ['{"topics":[{"title":"大","articles":["1-18"]},{"title":"小","articles":["19-20"]}]}', 20, [18, 2]],
  ]) assert.deepEqual(parseTopics(reply, count).map((topic) => topic.articles.length), sizes, reply);
  // A rival the 7-topic cap leaves out claims nothing from the catch-all (recheck-154 N1).
  const singles = Array.from({ length: 7 }, (_, i) => `{"title":"单${i + 1}","articles":[${i + 1}]}`).join(",");
  const capped = parseTopics(`{"topics":[{"title":"全部","articles":["1-12"]},${singles}]}`, 12);
  assert.equal(capped.length, 7);
  assert.deepEqual(capped[0].articles, [7, 8, 9, 10, 11, 12]);
  assert.equal(new Set(capped.flatMap((topic) => topic.articles)).size, 12);
  // A catch-all left with under half of its articles is the rest, not 「全部」 (recheck-154 N2).
  const rest = parseTopics('{"topics":[{"title":"全部","gist":"今天的全部新闻","summary":"全部","articles":["1-12"]},{"title":"乙","articles":[1,2,3,4,5,6,7,8,9,10,11]}]}', 12);
  assert.deepEqual(rest.map((topic) => [topic.title, topic.gist, topic.articles]), [["乙", "", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]], ["其他", "", [12]]]);
  // The rest comes last, and two catch-alls left as rests are one 「其他」 (recheck-157 M1, M2).
  assert.deepEqual(parseTopics('{"topics":[{"title":"全部","articles":["1-12"]},{"title":"乙","articles":[1,2,3,4,5,6,7,8,9,10,11]}]}', 12).map((topic) => topic.title), ["乙", "其他"]);
  const two = parseTopics('{"topics":[{"title":"甲","articles":["1-11"]},{"title":"乙","articles":["2-12"]},{"title":"丙","articles":[1,2,3,4,5,6,7,8]}]}', 12);
  assert.deepEqual(two.map((topic) => [topic.title, topic.articles]), [["丙", [1, 2, 3, 4, 5, 6, 7, 8]], ["其他", [9, 10, 11, 12]]]);
  // The AI's own 「其他」 joins the rest, or goes last alone (recheck-160 O1).
  const own = parseTopics('{"topics":[{"title":"今日全部新闻","articles":["1-12"]},{"title":"A","articles":["1-5"]},{"title":"其他","gist":"零散新闻","articles":[6,7]}]}', 12);
  assert.deepEqual(own.map((topic) => [topic.title, topic.articles]), [["A", [1, 2, 3, 4, 5]], ["其他", [6, 7, 8, 9, 10, 11, 12]]]);
  const first = parseTopics('{"topics":[{"title":"其他","gist":"零散新闻","articles":[6,7]},{"title":"A","articles":[1,2,3]}]}', 12);
  assert.deepEqual(first.map((topic) => [topic.title, topic.gist]), [["A", ""], ["其他", "零散新闻"]]);
  // The merged rest is in article order (recheck-160 O2).
  const order = parseTopics('{"topics":[{"title":"甲","articles":["2-12"]},{"title":"乙","articles":["1-11"]},{"title":"丙","articles":[2,3,4,5,6,7,8,9]}]}', 12);
  assert.deepEqual(order.at(-1).articles, [1, 10, 11, 12]);
  // Two rests take one place under the cap (recheck-160 O3).
  const pairs = Array.from({ length: 7 }, (_, i) => `{"title":"对${i + 1}","articles":[${2 * i + 3},${2 * i + 4}]}`).join(",");
  const full = parseTopics(`{"topics":[{"title":"a","articles":["1-19"]},{"title":"b","articles":["2-20"]},${pairs}]}`, 20);
  assert.equal(full.length, 7);
  assert.deepEqual(full.map((topic) => topic.title), ["对1", "对2", "对3", "对4", "对5", "对6", "其他"]);
  assert.equal(new Set(full.flatMap((topic) => topic.articles)).size, 20);
  // 其它, 其他新闻 and Others are the rest too; 其他国家 is a topic (recheck-163 V1).
  const kinds = parseTopics('{"topics":[{"title":"其它新闻","articles":[12,3,9]},{"title":"A","articles":[1,2]},{"title":"Others","articles":[5]},{"title":"其他国家","articles":[4]}]}', 12);
  assert.deepEqual(kinds.map((topic) => [topic.title, topic.articles]), [["A", [1, 2]], ["其他国家", [4]], ["其他", [3, 5, 9, 12]]]);
  // A lone rest is in article order too (recheck-163 V2).
  assert.deepEqual(parseTopics('{"topics":[{"title":"其他","articles":[12,3,9]},{"title":"A","articles":[1,2]}]}', 12).at(-1).articles, [3, 9, 12]);
  // A rest after seven topics still gets a place (recheck-163 V3).
  const late = parseTopics(`{"topics":[${Array.from({ length: 7 }, (_, i) => `{"title":"对${i + 1}","articles":[${2 * i + 1},${2 * i + 2}]}`).join(",")},{"title":"全部","articles":["1-20"]}]}`, 20);
  assert.equal(late.length, 7);
  assert.equal(late.at(-1).title, "其他");
  assert.equal(new Set(late.flatMap((topic) => topic.articles)).size, 20);
  // A catch-all after seven topics fills the last place with the seventh topic's articles (recheck-165 W1).
  const tail = parseTopics(`{"topics":[${Array.from({ length: 7 }, (_, i) => `{"title":"单${i + 1}","articles":[${i + 1}]}`).join(",")},{"title":"全部","articles":["1-12"]}]}`, 12);
  assert.deepEqual(tail.map((topic) => [topic.title, topic.articles]), [["单1", [1]], ["单2", [2]], ["单3", [3]], ["单4", [4]], ["单5", [5]], ["单6", [6]], ["其他", [7, 8, 9, 10, 11, 12]]]);
  // The smaller of the last topics joins a late rest, which keeps the AI's gist (recheck-167 Y1).
  const big = parseTopics(`{"topics":[${Array.from({ length: 6 }, (_, i) => `{"title":"单${i + 1}","articles":[${i + 1}]}`).join(",")},{"title":"台风登陆","articles":[7,8,9,10,11]},{"title":"其他","gist":"零散","articles":[12]}]}`, 12);
  assert.deepEqual(big.slice(-2).map((topic) => [topic.title, topic.gist, topic.articles]), [["台风登陆", "", [7, 8, 9, 10, 11]], ["其他", "零散", [6, 12]]]);
  // A catch-all the cap cuts becomes the rest (recheck-167 Y2).
  const most = parseTopics(`{"topics":[${Array.from({ length: 7 }, (_, i) => `{"title":"单${i + 1}","articles":[${i + 1}]}`).join(",")},{"title":"全部","articles":["1-20"]}]}`, 20);
  assert.equal(most.length, 7);
  assert.equal(new Set(most.flatMap((topic) => topic.articles)).size, 20);
  // A 其他 that took in more articles than its own drops what the AI wrote (recheck-169 Z1).
  const grown = parseTopics(`{"topics":[${Array.from({ length: 5 }, (_, i) => `{"title":"单${i + 1}","articles":[${i + 1}]}`).join(",")},{"title":"双","articles":[6,7]},{"title":"台风登陆","articles":[8,9,10,11]},{"title":"其他","gist":"零散","summary":"零散消息","articles":[12]}]}`, 12);
  assert.deepEqual(grown.at(-1), { title: "其他", gist: "", summary: "", articles: [6, 7, 12] });
  // A range from the first article may cover a board of more than 100 (recheck-169 Z2).
  const long = parseTopics(`{"topics":[{"title":"甲","articles":["1-150"]}]}`, 150);
  assert.equal(long.flatMap((topic) => topic.articles).length, 150);
  // A small board may be one topic.
  assert.deepEqual(parseTopics('{"topics":[{"title":"全部","articles":["1-3"]},{"title":"乙","articles":[1]}]}', 3)[0].articles, [1, 2, 3]);
  assert.deepEqual(articleNumbers("1-14", 12), []);
  const fifty = parseTopics('{"topics":[{"title":"一到五十","articles":["1-50"]},{"title":"台风","articles":[4,5]}]}', 12);
  assert.deepEqual(fifty.map((topic) => [topic.title, topic.articles]), [["台风", [4, 5]]]);
  assert.deepEqual(articleNumbers("12-20", 9), []);
  // A range longer than 100 is junk and names nothing, so later topics keep their articles.
  assert.deepEqual(articleNumbers("1-99999", 9), []);
  assert.deepEqual(articleNumbers("1-99999999", Infinity), []);
  assert.deepEqual(articleNumbers("1-100", 120).length, 100);
  const junk = parseTopics('{"topics":[{"title":"甲","articles":["1-99999"]},{"title":"乙","articles":[2,3]}]}', 9);
  assert.deepEqual(junk.map((topic) => [topic.title, topic.articles]), [["乙", [2, 3]]]);
  // Spaces between numbers separate them; around a range dash they do not.
  assert.deepEqual(articleNumbers("1 2", 9), [1, 2]);
  assert.deepEqual(articleNumbers("第3篇 第5篇", 9), [3, 5]);
  assert.deepEqual(articleNumbers("1 - 3", 9), [1, 2, 3]);
  assert.deepEqual(articleNumbers("1〜3", 9), [1, 2, 3]);
  assert.deepEqual(articleNumbers("1−3", 9), [1, 2, 3]);
  assert.deepEqual(articleNumbers("3-1", 9), [1, 2, 3]);
  assert.deepEqual(articleNumbers("1,2-3", 9), [1, 2, 3]);
  assert.deepEqual(articleNumbers("３、４", 9), [3, 4]);
  assert.deepEqual(articleNumbers("第4篇", 9), [4]);
  assert.deepEqual(articleNumbers("[1,2]", 9), [1, 2]);
  const cut = parseTopics('{"topics":[{"title":"丁","summary":"s","articles":["1-4", 2]', 3);
  assert.deepEqual(cut.map((topic) => topic.articles), [[1, 2, 3]]);
  const bracketed = salvageTopics('{"topics":[{"title":"戊","articles":["[3]", [4], 5]} oops', 9);
  assert.deepEqual(bracketed[0].articles, [3, 4, 5]);
  const topics = parseTopics('{"topics":[{"title":"甲","articles":["1-3","5、6","2.0"]},{"title":"乙","articles":["13", 7]}]}', 9);
  assert.deepEqual(topics.map((topic) => topic.articles), [[1, 2, 3, 5, 6], [7]]);
  const salvaged = salvageTopics('{"topics":[{"title":"丙","gist":"x","summary":"s","articles":["1-2", 2.0, "4、5"]');
  assert.deepEqual(salvaged[0].articles, [1, 2, 2, 4, 5]);
  const closed = salvageTopics('{"title":"丙","gist":"he said "hi"","articles":["1-2", 3.0, "4、5"]}');
  assert.deepEqual(closed[0].articles, [1, 2, 3, 4, 5]);
});

test("a broken reply keeps each topic's own articles, at every cut point and in either key order", async () => {
  const { parseTopics } = await import("../src/toolbox/board/board.mjs");
  const topics = [["台风登陆", [1, 2]], ["AI 模型降价潮", [3, 4]], ["央行降息", [5, 6]]];
  for (const articlesFirst of [false, true]) {
    const reply = JSON.stringify({ topics: topics.map(([title, articles]) => articlesFirst
      ? { articles, title, gist: "要点", summary: "摘要" }
      : { title, gist: "要点", summary: "摘要", articles }) });
    for (let cut = 1; cut < reply.length; cut += 1) {
      let got;
      try { got = parseTopics(reply.slice(0, cut), 9); } catch { continue; }
      for (const topic of got) {
        const want = topics.find(([title]) => title === topic.title);
        assert.ok(want, `cut ${cut}: unknown topic ${topic.title}`);
        assert.ok(topic.articles.every((n) => want[1].includes(n)), `cut ${cut}, articles first ${articlesFirst}: ${topic.title} got ${topic.articles}`);
      }
    }
  }
});

test("an object-like fragment inside a summary does not split its topic", async () => {
  const { salvageTopics } = await import("../src/toolbox/board/board.mjs");
  const got = salvageTopics('{"topics":[{"title":"甲","summary":"他说 {"gist":"inner"} 然后","articles":[1,2]},{"articles":[3],"title":"乙"},{"title":"丙","articles":[4', 9);
  assert.deepEqual(got.map((topic) => [topic.title, topic.articles]), [["甲", [1, 2]], ["乙", [3]]]);
  const comma = salvageTopics('{"topics":[{"title":"甲","summary":"a, {"gist":"inner"} b","articles":[1,2]},{"title":"乙","articles":[3]} oops', 9);
  assert.deepEqual(comma.map((topic) => [topic.title, topic.articles]), [["甲", [1, 2]], ["乙", [3]]]);
});

test("a nested list inside a broken reply still salvages the topics", async () => {
  const { parseTopics } = await import("../src/toolbox/board/board.mjs");
  const got = parseTopics('{"topics":[{"title":"甲","gist":"g","summary":"s","articles":[[3],4,5]},{"title":"乙","articles":[6', 9);
  assert.deepEqual(got.map((topic) => [topic.title, topic.articles]), [["甲", [3, 4, 5]]]);
});

test("the trailing-comma repair leaves commas inside text alone", async () => {
  const { parseTopics } = await import("../src/toolbox/board/board.mjs");
  const [topic] = parseTopics('{"topics":[{"title":"甲","gist":"A, }","summary":"x, ]","articles":[1,],},]}', 3);
  assert.equal(topic.gist, "A, }");
  assert.equal(topic.summary, "x, ]");
  assert.deepEqual(topic.articles, [1]);
});

test("a cut reply's half-arrived last topic is left out, and quoted numbers in an inner list are read", async () => {
  const { parseTopics, readTopics, salvageTopics } = await import("../src/toolbox/board/board.mjs");
  const whole = '{"title":"甲","articles":[1,2],"gist":"g","summary":"s"}';
  // Title and articles in, cut before the summary: not whole.
  for (const tail of ['{"title":"乙","articles":[3],"gist":"g', '{"articles":[3],"title":"乙","gist":"g","sum', '{"title":"乙","articles":[3]']) {
    const topics = parseTopics(`{"topics":[${whole},${tail}`, 9);
    assert.deepEqual(topics.map((topic) => topic.title), ["甲"], tail);
  }
  // Its object closed: kept, even with no summary.
  assert.deepEqual(salvageTopics(`{"topics":[${whole},{"title":"乙","articles":[3]} oops`, 9).map((topic) => topic.title), ["甲", "乙"]);
  // Only the last piece can be half-arrived.
  assert.deepEqual(salvageTopics('[{"title":"甲","articles":[1]},{"title":"乙","summary":"s","articles":[2]', 9).map((topic) => topic.title), ["甲", "乙"]);
  assert.deepEqual(salvageTopics('{"topics":[{"title":"甲","summary":"s","articles":[["3"],4]}, oops', 9)[0].articles, [3, 4]);
  // A whole JSON reply is whole; a salvaged one is not.
  assert.equal(readTopics(`{"topics":[${whole}]}`, 9).whole, true);
  assert.equal(readTopics(`{"topics":[${whole},{"title":"乙"`, 9).whole, false);
});

test("smart digest shares a UTF-8 budget, reads only nominated sources once and preserves the snapshot", async () => {
  const topics = [{ articles: [1, 2, 4] }, { articles: [2, 3] }];
  const articles = [1, 2, 3, 4].map((id) => Object.freeze({ id, excerpt: "预览" + id }));
  const policy = { unit: "utf8", budget: 4096 };
  const reads = [];
  let requests = 0;
  await streamSmartDigest(topics, articles, {
    signal: new AbortController().signal, live: () => true, policy,
    readBody: async ({ id }) => {
      reads.push(id);
      if (id === 3) throw new Error("evicted");
      return id === 1 ? "预览1" + "😀".repeat(4000) : "预览2结尾";
    },
    stream: async (messages) => {
      requests++;
      assert.ok(measureMessages(messages, policy) <= policy.budget);
      const text = messages[1].content;
      assert.match(text, /😀…（节选）/u);
      assert.match(text, /预览2结尾/);
      assert.match(text, /预览3/);
      assert.doesNotMatch(text, /[\uD800-\uDFFF]/u);
    },
  });
  assert.deepEqual(reads, [1, 2, 3]);
  assert.equal(requests, 1);
  assert.equal(articles[0].excerpt, "预览1");
});

test("4M digest uses spare capacity beyond the legacy cap without expanding full-text access", async () => {
  const policy = boardInputPolicy({ aiContextWindow: "4000000" });
  assert.ok(policy.budget > 1000000);
  const articles = Array.from({ length: 1500 }, (_, i) => ({ id: i + 1, excerpt: "文".repeat(280) }));
  const topics = [{ articles: articles.map(({ id }) => id) }];
  const reads = [];
  const requests = [];
  const allowed = [];
  await streamSmartDigest(topics, articles, {
    signal: new AbortController().signal, live: () => true, policy,
    onSources: numbers => allowed.push(numbers),
    readBody: async ({ id }) => { reads.push(id); return "原文".repeat(500); },
    stream: async (messages, options) => {
      assert.ok(!Object.hasOwn(options, "maxOutputTokens"));
      assert.ok(measureMessages(messages, policy) <= policy.budget);
      requests.push(messages[1].content);
      if (requests.length === 1) {
        assert.ok(measureMessages(messages, policy) > 1000000);
        throw Object.assign(new Error("too large"), { code: "CONTEXT_LENGTH_EXCEEDED" });
      }
    },
  });
  assert.deepEqual(reads, [1, 2]);
  assert.equal(requests.length, 2);
  assert.deepEqual(allowed, [topics[0].articles, [1, 2]]);
  assert.match(requests[0], /^\[1500\] /m);
  assert.doesNotMatch(requests[1], /原文原文|\[1500\]/);
  assert.match(requests[1], /^\[2\] /m);
});

test("invalid digest budget fails before reading or streaming", async () => {
  await assert.rejects(streamSmartDigest([{ articles: [1] }], [{ id: 1 }], {
    signal: new AbortController().signal, live: () => true, policy: { unit: "utf8", budget: NaN },
    readBody: assert.fail, stream: assert.fail,
  }), /容量设置无效/);
});

test("a partial digest is never treated as complete, including after a context fallback", async () => {
  for (const fallback of [false, true]) for (const finishReason of ["length", "content_filter"]) {
    let calls = 0;
    await assert.rejects(streamSmartDigest([{ articles: [1] }], [{ id: 1, excerpt: "preview" }], {
      signal: new AbortController().signal, live: () => true, policy: boardInputPolicy({}),
      readBody: async () => "expanded preview", onChunk() {},
      stream: async (_, { onChunk }) => {
        if (++calls === 1 && fallback) throw Object.assign(new Error("limit"), { code: "CONTEXT_LENGTH_EXCEEDED" });
        onChunk("partial answer");
        return { finishReason };
      },
    }), /未保存/);
    assert.equal(calls, fallback ? 2 : 1);
  }
});

test("smart digest cancels before sending and retries only a rejected long prompt before output", async () => {
  const run = (options) => streamSmartDigest([{ articles: [1] }], [{ id: 1, excerpt: "preview" }], {
    signal: new AbortController().signal, live: () => true, policy: boardInputPolicy({}),
    readBody: async () => "preview expanded", onChunk: () => {}, ...options,
  });
  let live = true;
  await assert.rejects(run({ live: () => live, readBody: async () => { live = false; return "private"; },
    stream: assert.fail }), { name: "AbortError" });
  for (const partial of [true, false]) {
    const prompts = [];
    const request = run({ stream: async (messages, { onChunk }) => {
      prompts.push(messages[1].content);
      if (partial) onChunk("partial");
      if (prompts.length === 1) throw Object.assign(new Error("limit"), { code: "CONTEXT_LENGTH_EXCEEDED" });
    } });
    if (partial) await assert.rejects(request, /limit/);
    else await request;
    assert.equal(prompts.length, partial ? 1 : 2);
    assert.match(prompts[0], /preview expanded/);
    if (!partial) assert.doesNotMatch(prompts[1], /expanded/);
  }
});
