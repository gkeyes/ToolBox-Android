import test from "node:test";
import assert from "node:assert/strict";
import { analyzeArticle, chooseBestArticleCandidate, scoreArticle } from "../src/reading/analyze.mjs";
import { createNormalizationPlan, semanticizeElement, shouldPreserveTextBreaks } from "../src/reading/normalize.mjs";
import { createReadingParser } from "../src/reading/parser.js";
import { adaptArticleSource } from "../src/reading/adapters/index.mjs";
import { createReadingPipeline } from "../src/reading/pipeline.mjs";

function operationsFor(html){
  const parser=createReadingParser(html,"https://example.test/post");
  const operations=[];
  for(;;){const batch=parser.next();operations.push(...batch.operations);if(batch.done)return {operations,analysis:parser.analysis,normalization:parser.normalization};}
}

test("first-pass word count uses body text, block boundaries and mixed scripts", () => {
  const html = `<p>阅&#x8bfb;𠮷，Next<b>Fl</b>ux中文 &amp; cafe&#x301; 2026！</p><p>new<br>line</p>
    <p><em>广告</em></p><script>skip me</script><video>fallback</video><img alt="not body text">`;
  const { parser } = createReadingPipeline({ html });
  assert.equal(parser.analysis.wordCount, 10);
  assert.equal(createReadingParser('<img alt="caption"><iframe>fallback</iframe>').analysis.wordCount, 0);
});

test("first-pass word count keeps Han range boundaries and mixed script parity", () => {
  const legacyWordCount = (text) => {
    const scripts = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
    const wordChar = /[\p{L}\p{N}]/u;
    const combining = /\p{M}/u;
    let count = 0, inWord = false;
    for (const character of text) {
      const code = character.codePointAt(0);
      if (code < 0x80) {
        if ((code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)) {
          if (!inWord) count++;
          inWord = true;
        } else inWord = false;
        continue;
      }
      const kind = scripts.test(character) ? 1 : wordChar.test(character) ? 2 : combining.test(character) ? 3 : 0;
      if (kind === 1) { count++; inWord = false; }
      else if (kind === 2) { if (!inWord) count++; inWord = true; }
      else if (kind !== 3) inWord = false;
    }
    return count;
  };
  const words = (html) => analyzeArticle(html, { countWords: true }).wordCount;
  const textWords = (text) => words(`<p>${text}</p>`);
  const cases = [
    ["", 0],
    ["，。！？…—", 0],
    ["😀🎉", 0],
    ["\u3400", 1],
    ["\u4dbf", 1],
    ["\u4e00", 1],
    ["\u9fff", 1],
    ["\u3400\u4dbf\u4dc0\u4e00\u9fff", 4],
    ["\u9fff\ua000", 2],
    ["\u{20000}\u{20bb7}", 2],
    ["一鿿㐀䶿", 4],
    ["あア한", 3],
    ["A一B", 3],
    ["A㐀B", 3],
    ["A䷀B", 2],
    ["e\u0301", 1],
    ["a\u0301b", 1],
    ["Привет", 1],
    ["汉字A𠮷，e\u0301😀あア한", 8],
  ];
  for (const [text, expected] of cases) {
    assert.equal(textWords(text), expected, JSON.stringify(text));
    assert.equal(textWords(text), legacyWordCount(text), `legacy parity ${JSON.stringify(text)}`);
  }
  assert.equal(analyzeArticle("", { countWords: true }).wordCount, 0);
  assert.equal(words("<p>一<b>鿿</b>㐀</p>"), 3);
  assert.equal(words("<p>一<b>鿿</b>㐀</p>"), legacyWordCount("一鿿㐀"));
});

test("WordPress lazy YouTube embeds become one safe inline media node", () => {
  const id = "c2w8iDQNxLs";
  const html = `<p>前文</p><figure class="wp-block-embed-youtube"><div class="wp-block-embed__wrapper"><div class="rll-youtube-player" data-src="https://www.youtube.com/embed/${id}?feature=oembed" data-id="${id}"></div></div></figure><p>后文</p>`;
  const lazy = operationsFor(html).operations.filter((operation) => operation.type === "media");
  assert.equal(lazy.length, 1);
  assert.equal(lazy[0].kind, "iframe");
  assert.equal(lazy[0].url, `https://www.youtube.com/embed/${id}`);
  const withNoScript = operationsFor(`${html}<noscript><iframe src="https://www.youtube.com/embed/${id}?feature=oembed"></iframe></noscript>`)
    .operations.filter((operation) => operation.type === "media");
  assert.equal(withNoScript.length, 1);
  assert.ok(withNoScript[0].url.startsWith(`https://www.youtube.com/embed/${id}`));
});

test("the header only clamps when the displayed body contains the complete title", () => {
  const title = "🖼️ tinybrain：从中文语料训练 A & B";
  const htmlTitle = "🖼️ <b>tiny</b>brain：从中文语料训练 A&nbsp; &amp; B";
  const repeats = (html, baseUrl = "https://example.test/") =>
    createReadingPipeline({ html, baseUrl, title }).parser.analysis.titleInBody;
  assert.equal(repeats(`<p>开头。</p><h2>${htmlTitle}</h2>`), true);
  assert.equal(repeats("<p>🖼️ tinybrain：从中文语料训练</p>"), false);
  for (const html of ["", `<img alt="${title}">`, `<script>${title}</script>`,
    `<details><p>${htmlTitle}</p></details>`, `<video>${htmlTitle}</video>`]) {
    assert.equal(repeats(html), false);
  }
  // The Telegram adapter removes the repeated opening line before rendering.
  assert.equal(repeats(`<p>${htmlTitle}<br><br>免费开源的中文模型训练项目。</p>`, "https://t.me/example/1"), false);
});

test("the header recognizes a long truncated feed title in the displayed opening", () => {
  const prefix = "红果 800 部短剧的剧名里，最多用到的词与婚恋离合有关，排第一的竟是“重生”，里边没有直接出现钱、官、";
  const continuation = "考。看来国人还是最重感情的，而且幻想来世，对功名利禄，在心理深处反而视为过眼云烟[允悲][允悲]。";
  const opening = `<p>红果&nbsp;<strong>800</strong> ${prefix.slice("红果 800 ".length)}${continuation}</p>`;
  const analysis = (title, html = opening) => createReadingPipeline({
    html, title, baseUrl: "https://weibo.com/123/456",
  }).parser.analysis;
  const count = analysis("").wordCount;
  for (const ellipsis of ["...", " ...", "…", "……"]) {
    const result = analysis(`${prefix}${ellipsis}`);
    assert.equal(result.titleInBody, true, `suffix ${ellipsis}`);
    assert.equal(result.wordCount, count);
  }
  const title = `${prefix}...`;
  assert.equal(analysis("红果 800 部短剧...").titleInBody, true);
  assert.equal(analysis(title, "<p>红果 800 部短剧的剧名里，重生题材往往强调个人选择。</p>").titleInBody, false);
  assert.equal(analysis(title, `<p>${prefix}。 </p>`).titleInBody, false);
  assert.equal(analysis(title, `<p>先读另一段导语。</p>${opening}`).titleInBody, false);
  assert.equal(analysis(title, `<details>${opening}</details><p>同一话题的另一篇文章。</p>`).titleInBody, false);
  assert.equal(analysis(title, `<p>${prefix}</p><p>${continuation}</p>`).titleInBody, true);
  assert.equal(analysis(title, `<p>${prefix}</p><p hidden>${continuation}</p>`).titleInBody, false);
  assert.equal(analysis(title, `<p>${prefix.slice(0, 26)}</p><p>${prefix.slice(26)}${continuation}</p>`).titleInBody, false);
});

const telegramUrl = "https://t.me/example/123";
const telegramTitleStart = "去欧洲旅游回来的中国人，发现一个扎心真相：很多西方发达国家，已停留在过去的荣光里，陷入全方位停";
const telegramOpening = `${telegramTitleStart}滞，只剩松弛的外壳撑着门面。`;
const telegramSecond = "很多人对欧洲的印象，还停留在高楼林立、科技领先、基建完善的固有认知里。";
const telegramBody = `<p>${telegramOpening}<br><br>${telegramSecond}</p>`;

test("Telegram titles match the visible opening despite a picture badge and punctuation spacing", () => {
  const titles = [
    `🖼 ${telegramTitleStart}...`,
    `🖼️ ${telegramTitleStart}…`,
    `🖼️ ${telegramTitleStart.replaceAll("，", " , ").replace("：", " : ")}...`,
  ];
  const expectedWordCount = pipelineOperations({ html: telegramBody, baseUrl: telegramUrl }).analysis.wordCount;
  for (const title of titles) {
    const parsed = pipelineOperations({ html: telegramBody, baseUrl: telegramUrl, title });
    assert.equal(parsed.adapter, "telegram");
    assert.equal(parsed.analysis.titleInBody, true, title);
    assert.equal(parsed.analysis.wordCount, expectedWordCount);
    assert.deepEqual(renderedParagraphs(parsed.operations).map(({ text }) => text), [telegramOpening, telegramSecond]);
  }

  const decoratedBody = `<p>🖼️ ${telegramOpening}<br><br>${telegramSecond}</p>`;
  const parsed = pipelineOperations({ html: decoratedBody, baseUrl: telegramUrl, title: titles[1] });
  assert.equal(parsed.analysis.titleInBody, true);
  assert.equal(renderedParagraphs(parsed.operations)[0].text, `🖼️ ${telegramOpening}`);

  const complete = pipelineOperations({
    html: "<p>开幕时间：周六上午。</p>", baseUrl: telegramUrl, title: "🖼 开幕时间 : 周六上午。",
  });
  assert.equal(complete.analysis.titleInBody, true);
  const completeChinese = pipelineOperations({ html: telegramBody, baseUrl: telegramUrl, title: "🖼 去欧洲旅游" });
  assert.equal(completeChinese.analysis.titleInBody, true);
});

test("Telegram title matching preserves unique words and rejects non-Telegram or unavailable openings", () => {
  const title = `🖼️ ${telegramTitleStart}...`;
  const matches = (html, headline = title, baseUrl = telegramUrl) =>
    createReadingPipeline({ html, title: headline, baseUrl }).parser.analysis.titleInBody;
  assert.equal(matches(telegramBody, title, "https://example.test/post"), false);
  assert.equal(matches(`<p>${telegramOpening.replace("很多", "许多")}</p>`), false);
  assert.equal(matches(`<p>先读与标题不同的导语。</p>${telegramBody}`), false);
  assert.equal(matches(`<p hidden>${telegramOpening}</p><p>${telegramSecond}</p>`), false);
  assert.equal(matches("<p>从中文语料开始训练一个小模型，直到可以在本地推理。</p>",
    "🖼️ tinybrain：从中文语料开始训练一个小模型，直到可以在本地推理"), false);
  assert.equal(matches("<p>比赛将于 10：30 开始，届时开放直播。</p>", "🖼️ 比赛将于 10:30 开始..."), false);
  assert.equal(matches("<p>参数 foo，bar 默认为启用，下面说明配置。</p>", "🖼️ 参数 foo,bar 默认为启用..."), false);
  assert.equal(matches("<p>v1.2.3 已上线，发布说明如下。</p>", "🖼️ v1.2"), false);
  assert.equal(matches("<p>foo-bar 新型号已发布。</p>", "🖼️ foo"), false);
  assert.equal(matches("<p>C#X 项目发布了新版本。</p>", "🖼️ C#"), false);

  // A title removed by the adapter cannot justify clamping.
  const parsed = pipelineOperations({
    html: `<p>${telegramOpening}<br><br>${telegramSecond}</p>`, baseUrl: telegramUrl,
    title: `🖼️ ${telegramOpening.replace("：", ":")}`,
  });
  assert.equal(parsed.changed, true);
  assert.equal(parsed.analysis.titleInBody, false);
  assert.deepEqual(renderedParagraphs(parsed.operations).map(({ text }) => text), [telegramSecond]);
});

test("a truncated Telegram title with one Latin word requires a word boundary", () => {
  const title = "🖼 AI...";
  const matches = (html) => createReadingPipeline({ html, title, baseUrl: telegramUrl }).parser.analysis.titleInBody;
  assert.equal(matches("<p>AIOS 是新的操作系统。</p>"), false);
  assert.equal(matches("<p><b>AI</b>OS 是新的操作系统。</p>"), false);
  assert.equal(matches("<p><b>AI</b> 助手今天发布。</p>"), true);
});

test("structured content scores above flattened content",()=>{
  const structured=Array.from({length:8},(_,i)=>`<p>第${i+1}段 ${"正文".repeat(45)}</p>`).join("");
  const flat=`<div>${"正文".repeat(360)}</div>`;
  assert.ok(scoreArticle(structured)>scoreArticle(flat));
  assert.equal(analyzeArticle(structured).paragraphs,8);
});

test("candidate evaluator prefers semantic completeness and rejects severe truncation",()=>{
  const good=Array.from({length:10},(_,i)=>`<p>段落${i} ${"正文".repeat(35)}</p>`).join("");
  const flat=`<div>${"正文".repeat(380)}</div>`;
  const result=chooseBestArticleCandidate([{source:"miniflux",content:flat},{source:"defuddle",content:good}]);
  assert.equal(result.selected.source,"defuddle");
  assert.ok(result.selected.score>0);
});

test("display normalization only restores real source newlines",()=>{
  const sparse=Array.from({length:7},(_,i)=>`第${i+1}段 ${"正文".repeat(45)}`).join("\n");
  const analysis=analyzeArticle(`<div>${sparse}</div>`);
  const plan=createNormalizationPlan(analysis);
  assert.equal(plan.restoreSourceBreaks,true);
  assert.equal(shouldPreserveTextBreaks("第一行\n第二行",false,plan),true);
  assert.equal(shouldPreserveTextBreaks("第一行\n第二行",true,plan),false);
});

test("parser keeps lazy images usable and source-less images inert",()=>{
  const transparent="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
  const parsed=operationsFor(`<p><img src="${transparent}" data-src="/full.jpg" alt="lazy"><img srcset="/small.jpg 320w, /large.jpg 1280w"><img alt="missing"></p>`);
  const images=parsed.operations.filter(op=>op.type==="image");
  assert.equal(images.length,3);
  assert.equal(images[0].attrs["data-image-source"],"https://example.test/full.jpg");
  assert.equal(images[1].attrs["data-image-source"],"https://example.test/large.jpg");
  assert.deepEqual(images[2].attrs,{alt:"missing"});
});

test("video parser retains MP4 alternatives when the first source is an HLS playlist",()=>{
  const parsed=operationsFor('<video controls><source src="https://media.invalid/master.m3u8" type="application/x-mpegurl"><source src="/movie.mp4" type="video/mp4"></video>');
  const media=parsed.operations.find(op=>op.type==="media");
  assert.equal(media.url,"https://example.test/movie.mp4");
  assert.deepEqual(media.sources,[{url:"https://example.test/movie.mp4",type:"video/mp4"},{url:"https://media.invalid/master.m3u8",type:"application/x-mpegurl"}]);
});

test("video parser keeps multiple safe direct sources and excludes credentials or executable URLs",()=>{
  const parsed=operationsFor('<video src="/first.mp4"><source src="javascript:alert(1)" type="video/mp4"><source src="https://u:p@bad.invalid/a.mp4"><source src="/backup.webm" type="video/webm"><source src="/first.mp4" type="video/mp4"></video>');
  const media=parsed.operations.find(op=>op.type==="media");
  assert.deepEqual(media.sources,[{url:"https://example.test/first.mp4",type:""},{url:"https://example.test/backup.webm",type:"video/webm"}]);
});

test("video posters retain safe relative and lazy alternatives without treating them as video sources",()=>{
  const parsed=operationsFor('<video src="/movie.mp4" poster="/cover.jpg" data-poster="/backup.jpg" data-lazy-poster="https://images.example.test/large.webp"></video>');
  const media=parsed.operations.find(op=>op.type==="media");
  assert.deepEqual(media.posterSources,["https://example.test/cover.jpg","https://example.test/backup.jpg","https://images.example.test/large.webp"]);
  assert.deepEqual(media.sources,[{url:"https://example.test/movie.mp4",type:""}]);
});

test("video posters exclude executable, credential-bearing and insecure addresses",()=>{
  const parsed=operationsFor('<video src="/movie.mp4" poster="javascript:alert(1)" data-poster="https://u:p@bad.invalid/cover.jpg" data-lazy-poster="http://bad.invalid/cover.jpg"></video>');
  assert.deepEqual(parsed.operations.find(op=>op.type==="media").posterSources,[]);
});

test("audio parser retains lazy HLS and direct audio sources for the same playback path",()=>{
  const parsed=operationsFor('<audio data-src="/radio.m3u8"><source src="/backup.mp3" type="audio/mpeg"></audio>');
  const media=parsed.operations.find(op=>op.type==="media");
  assert.equal(media.kind,"audio");
  assert.deepEqual(media.sources,[{url:"https://example.test/backup.mp3",type:"audio/mpeg"},{url:"https://example.test/radio.m3u8",type:""}]);
});

test("parser removes exact standalone ad labels but leaves normal prose",()=>{
  const parsed=operationsFor("<p>正文。</p><p>广告</p><p>这篇文章讨论广告行业。</p>");
  assert.ok(parsed.operations.some(op=>op.type==="remove"));
  assert.equal(parsed.operations.filter(op=>op.type==="remove").length,1);
});

// 2.1.x merged src/reading/reading.css and typography.css into src/ui/v2.css.
// Extraction still emits markers; only the reader surface (.copy) styles them.
test("reading presentation stays separate from extraction logic",async()=>{
  const {readFile}=await import("node:fs/promises");
  const css=await readFile(new URL("../src/ui/v2.css",import.meta.url),"utf8");
  assert.match(css,/\.copy \.article-preserve-breaks\s*\{/);
  assert.match(css,/\.copy :is\(h1, h2, h3, h4, p, li, blockquote, figcaption\) \{[^}]*line-break:\s*strict/s);
});


test("many nested divs do not disguise one dominant flattened article block",()=>{
  const html=`<div><div><div><div>${"正文".repeat(260)}</div></div></div></div>`;
  const metrics=analyzeArticle(html);
  assert.equal(metrics.largestBlockRatio,1);
  assert.equal(metrics.structureSparse,true);
  assert.ok(scoreArticle(metrics)<30);
});


test("sanitizer-flattened root text is detected and penalized",()=>{
  const flat='<h1>标题</h1>'+('正文内容'.repeat(70))+'<b>分组甲</b>项目一项目二项目三<b>分组乙</b>项目四项目五'+'<p>作者信息</p>';
  const structured='<div><h1>标题</h1><p>'+('正文内容'.repeat(70))+'</p><div><b>分组甲</b></div><div>项目一</div><div>项目二</div><div>项目三</div><div><b>分组乙</b></div><div>项目四</div><div>项目五</div><p>作者信息</p></div>';
  const flatMetrics=analyzeArticle(flat);
  assert.equal(flatMetrics.flattenedRootText,true);
  assert.ok(flatMetrics.topLevelTextRatio>.32);
  assert.ok(scoreArticle(flat)<scoreArticle(structured));
  const chosen=chooseBestArticleCandidate([{source:"miniflux",content:flat},{source:"defuddle-source-dom",content:structured}]);
  assert.equal(chosen.selected.source,"defuddle-source-dom");
});

test("semanticization infers hierarchy from generic structure instead of article words",()=>{
  const siblings=[
    {tag:"div",text:"普通导语。",textLength:5,childElements:[]},
    {tag:"div",text:"阶段 A",textLength:4,childElements:[{tag:"strong",text:"阶段 A",textLength:4}]},
    {tag:"div",text:"项目甲",textLength:3,childElements:[]},
    {tag:"div",text:"项目乙",textLength:3,childElements:[]},
  ];
  const heading=semanticizeElement({
    ...siblings[1],parentTag:"div",parentChildElements:siblings,siblingIndex:1,
  });
  assert.equal(heading?.tag,"h3");
  assert.equal(heading?.role,"semantic-section");
  const line=semanticizeElement({
    ...siblings[2],parentTag:"div",parentChildElements:siblings,siblingIndex:2,
  });
  assert.equal(line?.role,"semantic-line");
  const lead=semanticizeElement({
    ...siblings[0],parentTag:"div",parentChildElements:siblings,siblingIndex:0,
  });
  assert.equal(lead,null);
  assert.equal(semanticizeElement({
    tag:"span",parentTag:"p",text:"这是普通正文",textLength:6,
    parentChildElements:[{tag:"span"},{tag:"span"}],siblingIndex:0,
  }),null);
});

// Legacy v2.1.x note: the old typography.css rules for [data-semantic-role]
// were dropped when reading styles moved into src/ui/v2.css. The renderer still
// emits data-semantic-role (covered above); only the dedicated CSS rule is gone.
test("semantic hierarchy has dedicated presentation rules", { skip: "legacy typography.css retired; v2.css styles semantic nodes by tag" }, async()=>{
  const {readFile}=await import("node:fs/promises");
  const css=await readFile(new URL("../src/ui/v2.css",import.meta.url),"utf8");
  assert.match(css,/data-semantic-role="semantic-section"/);
  assert.match(css,/data-semantic-role="semantic-line"/);
  assert.match(css,/display:\s*block\s*!important/);
});


test("parser wires structural hierarchy into production operations after sibling discovery",()=>{
  const parsed=operationsFor("<div><div>普通导语。</div><div><strong>阶段 A</strong></div><div>项目甲</div><div>项目乙</div><div><b>阶段 B</b></div><div>项目丙</div></div>");
  const semantic=parsed.operations.filter(op=>op.type==="blockify"&&op.role);
  assert.deepEqual(semantic.map(op=>[op.tag,op.role]),[
    ["h3","semantic-section"],
    ["div","semantic-line"],
    ["div","semantic-line"],
    ["h3","semantic-section"],
    ["div","semantic-line"],
  ]);
  assert.ok(semantic[0]?.id);
});

test("scraper outerHTML semantic containers keep hierarchy inference",()=>{
  const html='<article class="article-content font-normal"><div>普通导语。</div><div><strong>阶段 A</strong></div><div>项目甲</div><div>项目乙</div><div><b>阶段 B</b></div><div>项目丙</div></article>';
  const parsed=operationsFor(html);
  const semantic=parsed.operations.filter(op=>op.type==="blockify"&&op.role);
  assert.deepEqual(semantic.map(op=>[op.tag,op.role]),[
    ["h3","semantic-section"],
    ["div","semantic-line"],
    ["div","semantic-line"],
    ["h3","semantic-section"],
    ["div","semantic-line"],
  ]);
  assert.ok(parsed.operations.some(op=>op.type==="element"&&op.tag==="article"));
});

test("section and main wrappers are structural containers too",()=>{
  for(const wrapper of ["section","main"]){
    const parsed=operationsFor(`<${wrapper}><div><strong>分组</strong></div><div>条目甲</div><div>条目乙</div></${wrapper}>`);
    assert.ok(parsed.operations.some(op=>op.type==="blockify"&&op.role==="semantic-section"));
    assert.ok(parsed.operations.some(op=>op.type==="blockify"&&op.role==="semantic-line"));
  }
});

test("parser semanticization stays conservative for normal paragraph inline text",()=>{
  const parsed=operationsFor("<p><span>这是普通正文</span><span>继续正文。</span></p>");
  assert.equal(parsed.operations.filter(op=>op.type==="blockify"&&op.role).length,0);
});


test("ordinary paragraphs discard source indentation before presentation styling",()=>{
  const parsed=operationsFor("<p>    普通空格</p><p>&nbsp;&nbsp;不换行空格</p><p>　　全角空格</p>");
  const text=parsed.operations.filter(op=>op.type==="text").map(op=>op.text).join("|");
  assert.equal(text,"普通空格|不换行空格|全角空格");
});

test("protected structural paragraphs retain source whitespace",()=>{
  const parsed=operationsFor("<blockquote><p>  引用保留</p></blockquote><ul><li><p>  列表保留</p></li></ul>");
  const text=parsed.operations.filter(op=>op.type==="text").map(op=>op.text).join("|");
  assert.match(text,/  引用保留/);
  assert.match(text,/  列表保留/);
});


test("only sentence-like ordinary paragraphs receive the two-em indent marker",()=>{
  const parsed=operationsFor("<p>这是完整正文。</p><p>第二段正文！</p><p>English sentence.</p><p>作者：某某</p><p>2026-09-27</p><p>短说明</p>");
  const paragraphIds=parsed.operations.filter(op=>op.type==="element"&&op.tag==="p").map(op=>op.id);
  const indented=new Set(parsed.operations.filter(op=>op.type==="paragraphStyle"&&op.indent).map(op=>op.id));
  assert.equal(indented.size,3);
  assert.deepEqual(paragraphIds.map(id=>indented.has(id)),[true,true,true,false,false,false]);
});

// Legacy v2.1.x note: typography.css moved into src/ui/v2.css. The new reader
// sets `.copy p { text-indent: 0 }` and no longer ships the [data-reading-indent]
// opt-in rule, while the renderer still emits the marker (covered above).
test("paragraph indentation presentation is opt-in rather than global", { skip: "legacy typography.css retired; v2.css has no [data-reading-indent] rule" }, async()=>{
  const {readFile}=await import("node:fs/promises");
  const css=await readFile(new URL("../src/ui/v2.css",import.meta.url),"utf8");
  assert.match(css,/p\[data-reading-indent\][^{]*\{[^}]*text-indent:\s*2em/s);
  assert.match(css,/\.copy p\s*\{[^}]*text-indent:\s*0/s);
});


function pipelineOperations({html,baseUrl,title}){
  const pipeline=createReadingPipeline({html,baseUrl,title});
  const operations=[];
  for(;;){
    const batch=pipeline.parser.next();
    operations.push(...batch.operations);
    if(batch.done)return {operations,adapter:pipeline.adapter,changed:pipeline.changed,analysis:pipeline.parser.analysis};
  }
}

function renderedParagraphs(operations){
  const elements=new Map(operations.filter(op=>op.type==="element").map(op=>[op.id,op]));
  const paragraphs=operations.filter(op=>op.type==="element"&&op.tag==="p")
    .map(op=>({id:op.id,text:"",breaks:0,role:op.attrs["data-reading-role"]||null,indent:false}));
  const byId=new Map(paragraphs.map(paragraph=>[paragraph.id,paragraph]));
  const parentParagraph=(id)=>{
    while(id){
      const element=elements.get(id);
      if(!element)return null;
      if(element.tag==="p")return byId.get(id);
      id=element.parent;
    }
    return null;
  };
  for(const op of operations){
    if(op.type==="paragraphStyle"&&op.indent)byId.get(op.id).indent=true;
    if(op.type==="text"){
      const paragraph=parentParagraph(op.parent);
      if(paragraph)paragraph.text+=op.text;
    }
    if(op.type==="element"&&op.tag==="br"){
      const paragraph=parentParagraph(op.parent);
      if(paragraph)paragraph.breaks++;
    }
  }
  return paragraphs;
}

test("Telegram adapter converts br-separated message blocks into canonical paragraphs",()=>{
  const title='中国启动“太空之弦”计算星座建设';
  const html='<p><strong>'+title+'</strong><br><br>在第五届全球数字贸易博览会期间，项目正式启动。<br><br>—— 澎湃新闻</p>';
  const adapted=adaptArticleSource({html,baseUrl:"https://t.me/example/123",title});
  assert.equal(adapted.adapter,"telegram");
  assert.equal(adapted.changed,true);
  assert.equal(analyzeArticle(adapted.html).paragraphs,2);
  const visible=operationsFor(adapted.html).operations.filter(op=>op.type==="text").map(op=>op.text).join("");
  assert.doesNotMatch(visible,/太空之弦/);
  assert.match(visible,/在第五届全球数字贸易博览会期间，项目正式启动。/);
  assert.match(visible,/—— 澎湃新闻/);
});

test("Telegram canonical paragraphs reuse generic paragraph semantics",()=>{
  const title="重复标题";
  const parsed=pipelineOperations({
    html:"<p><strong>重复标题</strong><br><br>这是完整正文。<br><br>—— 来源</p>",
    baseUrl:"https://t.me/example/456",
    title,
  });
  assert.equal(parsed.adapter,"telegram");
  const paragraphs=parsed.operations.filter(op=>op.type==="element"&&op.tag==="p").map(op=>op.id);
  const indented=new Set(parsed.operations.filter(op=>op.type==="paragraphStyle"&&op.indent).map(op=>op.id));
  assert.deepEqual(paragraphs.map(id=>indented.has(id)),[true,false]);
});

test("Telegram Miniflux line breaks separate prose after a repeated emoji title",()=>{
  const parsed=pipelineOperations({
    html:'<p>太窒息了。<br>为什么这些人这么任性，<br>后来才知道原因。<br><br><a href="https://t.me/channel">频道链接</a></p>',
    baseUrl:"https://t.me/channel/123",
    title:"🖼 太窒息了。",
  });
  const paragraphs=renderedParagraphs(parsed.operations);
  assert.deepEqual(paragraphs.map(({text,indent,breaks})=>[text,indent,breaks]),[
    ["为什么这些人这么任性，后来才知道原因。",true,0],
    ["频道链接",false,0],
  ]);
});

test("Telegram sentence breaks become paragraphs while list rows stay unindented",()=>{
  const parsed=pipelineOperations({
    html:"<p>重复标题。<br>第一段结束。<br>第二段也结束。<br>🔍 检索资讯。<br>📊 整理资料。<br><br>来源：频道</p>",
    baseUrl:"https://t.me/channel/456",
    title:"🎬 重复标题。",
  });
  const paragraphs=renderedParagraphs(parsed.operations);
  assert.deepEqual(paragraphs.map(({text,indent,role})=>[text,indent,role]),[
    ["第一段结束。",true,null],
    ["第二段也结束。",true,null],
    ["🔍 检索资讯。",false,"list"],
    ["📊 整理资料。",false,"list"],
    ["来源：频道",false,"meta"],
  ]);
});

test("Telegram preserves uncertain rows and removes a repeated title underline",()=>{
  const parsed=pipelineOperations({
    html:"<p>文章标题<br>======<br>甲：资料<br>乙：补充</p>",
    baseUrl:"https://t.me/channel/789",
    title:"文章标题",
  });
  const paragraphs=renderedParagraphs(parsed.operations);
  assert.equal(paragraphs.length,1);
  assert.equal(paragraphs[0].text,"甲：资料乙：补充");
  assert.equal(paragraphs[0].breaks,1);
  assert.equal(paragraphs[0].indent,false);
});

test("editorial metadata stays aligned while ordinary linked prose indents",()=>{
  const parsed=operationsFor('<p>某某对本文有报道贡献。</p><p><a href="https://example.test/en">点击查看本文英文版。</a></p><p><a href="https://example.test/byline">某某</a>是报社记者，负责科技报道。</p><p>正文引用<a href="https://example.test/ref">资料</a>后继续说明。</p>');
  assert.deepEqual(renderedParagraphs(parsed.operations).map(({indent})=>indent),[false,false,false,true]);
});

test("generic sources bypass site adapters unchanged",()=>{
  const html="<p><strong>标题</strong><br><br>正文。</p>";
  const adapted=adaptArticleSource({html,baseUrl:"https://example.test/post",title:"标题"});
  assert.equal(adapted.adapter,"generic");
  assert.equal(adapted.changed,false);
  assert.equal(adapted.html,html);
});
