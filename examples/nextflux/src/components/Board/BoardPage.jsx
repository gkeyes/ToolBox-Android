import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { computed } from "nanostores";
import { useStore } from "@nanostores/react";
import { useLocation, useNavigate, useNavigationType, useParams } from "react-router";
import { Button, Label, ListBox, Select, Tabs, cn } from "@heroui/react";
import { BookOpen, CheckCheck, ChevronDown, Clock, LayoutGrid, List, RefreshCw, Sparkles } from "lucide-react";
import { SidebarTrigger } from "@/components/ui/sidebar.jsx";
import ArticleView from "@/components/ArticleView/ArticleView.jsx";
import CustomModal from "@/components/ui/CustomModal.jsx";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible.jsx";
import { getArticleById } from "@/db/storage.js";
import { settingsState } from "@/stores/settingsStore.js";
import { resolveArticleListStyle } from "@/lib/articleListStyle.mjs";
import { useWindowClass } from "@/hooks/use-window-class.js";
import { board, boardReadState, boardStream, canResumeBoard, digest, markBoardAsRead, openBoard, refreshBoard, showBoardReport, showTodayBoard, writeDigest } from "@/toolbox/board/boardStore.js";
import { generatePendingReport, initializeBoardHistory, markBoardReportSeen, reportHistory, retryPendingReport } from "@/toolbox/board/historyStore.js";
import { boardArticleIds, digestArticleNumbers, parseDigest } from "@/toolbox/board/board.mjs";
import { runtimeForeground } from "@/toolbox/foreground.js";
import { openInBrowser } from "@/toolbox/actions.js";
import { getPreference, setPreference } from "@/toolbox/preferences.js";
import { registerBackHandler } from "@/toolbox/systemBack.js";
import "@/toolbox/board/board.css";

// 今日看板 as a page of its own (#/board), opened from the sidebar. Its
// articles open over it at #/board/article/:id and Back returns here.
const clock = (at) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
const epoch = (value) => typeof value === "number" ? value : Date.parse(value || "");
const dateFormat = new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
const reportDate = (value) => Number.isFinite(epoch(value)) ? dateFormat.format(epoch(value)) : "--";
// Presentation only: saved titles, source references and speech stay intact.
const titleWithoutOrdinal = (title) => String(title || "")
  .replace(/^\s*(?:(?:\d\uFE0F?\u20E3)+|🔟)\s*/u, "")
  .replace(/^\s*\d{1,2}(?:[.．]\s+|[、)）]\s*)/u, "")
  .trim();

function Spinner() {
  return <span className="nf-board-spinner" aria-hidden="true" />;
}

function speechAvailable() {
  return typeof window !== "undefined" && "speechSynthesis" in window && typeof window.SpeechSynthesisUtterance === "function";
}

// The original disclosure stays directly after the preview. A long expanded
// list also offers a close action at its end, which restores focus and scroll
// to that original control rather than jumping to the next topic.
function BoardListDisclosure({ moreLabel, remaining, children }) {
  const [expanded, setExpanded] = useState(false);
  const contentId = useId();
  const trigger = useRef(null);
  const restore = useRef(false);
  useLayoutEffect(() => {
    if (expanded || !restore.current) return;
    restore.current = false;
    trigger.current?.focus({ preventScroll: true });
    trigger.current?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  }, [expanded]);
  if (remaining <= 0) return null;
  const chevron = <ChevronDown size={14} className={cn("shrink-0", expanded && "rotate-180")} aria-hidden="true" />;
  return <>
    <button ref={trigger} type="button" className="nf-board-chip is-more" aria-expanded={expanded}
      aria-controls={contentId} onClick={() => setExpanded((open) => !open)}>
      {expanded ? "收起" : moreLabel}{chevron}
    </button>
    <div id={contentId} className="nf-board-disclosure-extra" hidden={!expanded}>
      {expanded && <>
        {children()}
        {remaining > 6 && <button type="button" className="nf-board-chip is-more"
          aria-expanded="true" aria-controls={contentId}
          onClick={() => { restore.current = true; setExpanded(false); }}>
          收起列表{chevron}
        </button>}
      </>}
    </div>
  </>;
}

function ArticleChips({ ids, articles, onOpen }) {
  const chips = (numbers) => numbers.map((n) => {
    const article = articles[n - 1];
    if (!article) return null;
    return <a key={n} className="nf-board-chip" href={`#/board/article/${article.id}`} onClick={(event) => onOpen(event, article)}>
      {article.feedTitle ? `${article.feedTitle} · ` : ""}{article.title || "（无标题）"}
    </a>;
  });
  return (
    <div className="nf-board-chips">
      {chips(ids.slice(0, 2))}
      <BoardListDisclosure moreLabel={`还有 ${ids.length - 2} 篇`} remaining={ids.length - 2}>
        {() => chips(ids.slice(2))}
      </BoardListDisclosure>
    </div>
  );
}

const SIGNAL_META = {
  breaking: { label: "突发", tone: "breaking" },
  milestone: { label: "里程碑", tone: "milestone" },
  deep: { label: "深度", tone: "deep" },
  trend: { label: "趋势", tone: "trend" },
  watch: { label: "关注", tone: "watch" },
};

const IMPORTANCE_META = {
  5: { label: "必读", tone: "critical" },
  4: { label: "重要", tone: "high" },
  3: { label: "关注", tone: "medium" },
  2: { label: "一般", tone: "low" },
  1: { label: "参考", tone: "low" },
};

const VIEW_MODES = [
  { id: "editorial", label: "画报", Icon: LayoutGrid },
  { id: "brief", label: "简报", Icon: List },
  { id: "timeline", label: "脉络", Icon: Clock },
];
const VIEW_MODE_KEY = "boardViewMode";
const VALID_VIEW_MODES = new Set(VIEW_MODES.map((mode) => mode.id));

function readSavedViewMode() {
  try {
    const saved = getPreference(VIEW_MODE_KEY);
    return saved && VALID_VIEW_MODES.has(saved) ? saved : "editorial";
  } catch {
    return "editorial";
  }
}

function saveViewMode(mode) {
  try {
    setPreference(VIEW_MODE_KEY, mode);
  } catch { /* ignore storage restrictions */ }
}

function topicTimestamp(topic, articles) {
  let latest = 0;
  for (const n of topic.articles || []) {
    const article = articles[n - 1];
    if (!article) continue;
    const at = Math.max(epoch(article.published_at) || 0, epoch(article.created_at) || 0);
    if (at > latest) latest = at;
  }
  return latest;
}

function ImportanceMeter({ importance }) {
  const meta = IMPORTANCE_META[importance];
  if (!meta) return null;
  return (
    <span className={cn("nf-board-importance", `is-${meta.tone}`)} aria-label={`重要度 ${importance} 级，${meta.label}`}>
      <span className="nf-board-meter" aria-hidden="true">
        {[1, 2, 3, 4, 5].map((bar) => (
          <span key={bar} className={cn("nf-board-meter-bar", bar <= importance && "is-on")} />
        ))}
      </span>
      <span>{meta.label}</span>
    </span>
  );
}

function TopicHeading({ topic, rank, isNew }) {
  return (
    <div className="nf-board-card-head">
      <span className="nf-board-rank" data-rank={rank}>{rank}</span>
      <div className="nf-board-heading">
        <h3>{titleWithoutOrdinal(topic.title)}</h3>
        {topic.importance === 5 && <span className="nf-board-must-read" aria-label="重要度 5 级，必读">{IMPORTANCE_META[5].label}</span>}
      </div>
      {isNew && <span className="nf-board-new" aria-label="有新文章">新</span>}
      <span className="nf-board-row-count">{topic.articles.length} 篇</span>
    </div>
  );
}

function TopicMetaBadges({ topic }) {
  const signal = topic.signal ? SIGNAL_META[topic.signal] : null;
  const singleSourceScoop = (topic.importance ?? 0) >= 4 && topic.articles.length <= 2;
  const showMeter = Boolean(topic.importance && topic.importance !== 5);
  if (!showMeter && !signal && !topic.category && !singleSourceScoop) return null;
  return (
    <div className="nf-board-meta-row">
      {showMeter && <ImportanceMeter importance={topic.importance} />}
      {signal && <span className={cn("nf-board-pill", `is-signal-${signal.tone}`)}>{signal.label}</span>}
      {topic.category && <span className="nf-board-pill is-category">{topic.category}</span>}
      {singleSourceScoop && <span className="nf-board-pill is-scoop" title="按事件重要度而非文章数量入选"><Sparkles size={11} aria-hidden="true" />精选信号</span>}
    </div>
  );
}

function BoardPresentationBar({ topics, viewMode, onViewMode, selectedCategory, onSelectCategory }) {
  const categories = useMemo(() => {
    const counts = new Map();
    for (const topic of topics) {
      if (topic.category) counts.set(topic.category, (counts.get(topic.category) || 0) + 1);
    }
    return [...counts.entries()];
  }, [topics]);

  const distribution = useMemo(() => {
    let critical = 0;
    let high = 0;
    let other = 0;
    for (const topic of topics) {
      if (topic.importance === 5) critical += 1;
      else if (topic.importance === 4) high += 1;
      else if (topic.importance) other += 1;
    }
    return { critical, high, other, hasScores: critical + high + other > 0 };
  }, [topics]);

  return (
    <div className="nf-board-presentation">
      <div className="nf-board-toolbar-row">
        <div className="nf-board-view-switch" role="group" aria-label="看板视图形式">
          {VIEW_MODES.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              className={cn("nf-board-view-btn", viewMode === id && "is-active")}
              aria-pressed={viewMode === id}
              onClick={() => onViewMode(id)}
            >
              <Icon size={14} aria-hidden="true" />
              <span>{label}</span>
            </button>
          ))}
        </div>
        {distribution.hasScores && (
          <div className="nf-board-signal-stats ds-tnum" aria-label="重要度分布">
            {distribution.critical > 0 && <span className="nf-board-stat-dot is-critical">必读 {distribution.critical}</span>}
            {distribution.high > 0 && <span className="nf-board-stat-dot is-high">重要 {distribution.high}</span>}
            {distribution.other > 0 && <span className="nf-board-stat-dot is-medium">关注 {distribution.other}</span>}
          </div>
        )}
      </div>
      {categories.length >= 2 && (
        <div className="nf-board-category-bar" role="group" aria-label="按分类筛选主题">
          <button
            type="button"
            className={cn("nf-board-cat-chip", !selectedCategory && "is-active")}
            aria-pressed={!selectedCategory}
            onClick={() => onSelectCategory("")}
          >
            全部 {topics.length}
          </button>
          {categories.map(([cat, count]) => (
            <button
              key={cat}
              type="button"
              className={cn("nf-board-cat-chip", selectedCategory === cat && "is-active")}
              aria-pressed={selectedCategory === cat}
              onClick={() => onSelectCategory(selectedCategory === cat ? "" : cat)}
            >
              {cat} {count}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Topics({ state, topics, onOpen }) {
  const fresh = new Set(state.freshIds || []);
  return topics.map(({ topic, rank }) => {
    const isLead = rank === 1 && ((topic.importance ?? 0) >= 4 || Boolean(topic.keyPoints?.length || topic.importanceReason));
    const showGistCallout = Boolean(topic.gist && topic.summary && topic.gist !== topic.summary);
    return (
      <section
        key={rank}
        className={cn("nf-board-card", isLead && "is-lead")}
        data-importance={topic.importance || undefined}
      >
        <TopicHeading topic={topic} rank={rank} isNew={fresh.size > 0 && topic.articles.some((n) => fresh.has(state.articles[n - 1]?.id))} />
        <TopicMetaBadges topic={topic} />
        {showGistCallout && <p className="nf-board-gist">{topic.gist}</p>}
        {(topic.summary || topic.gist) && <p>{topic.summary || topic.gist}</p>}
        {topic.keyPoints?.length > 0 && (
          <ul className="nf-board-keypoints">
            {topic.keyPoints.map((point, idx) => <li key={idx}>{point}</li>)}
          </ul>
        )}
        {topic.importanceReason && (
          <p className="nf-board-reason">入选理由：{topic.importanceReason}</p>
        )}
        <ArticleChips key={state.reportId || state.at} ids={topic.articles} articles={state.articles} onOpen={onOpen} />
      </section>
    );
  });
}

function BriefTopicRow({ state, topic, rank, fresh, onOpen }) {
  const [expanded, setExpanded] = useState(false);
  const meta = IMPORTANCE_META[topic.importance];
  return (
    <article className="nf-board-brief-item" data-importance={topic.importance || undefined}>
      <button
        type="button"
        className="nf-board-brief-trigger"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
      >
        <span className="nf-board-rank" data-rank={rank}>{rank}</span>
        <span className="nf-board-brief-main">
          <span className="nf-board-brief-title-row">
            <strong>{titleWithoutOrdinal(topic.title)}</strong>
            {meta && <span className={cn("nf-board-brief-level", `is-${meta.tone}`)}>{meta.label}</span>}
            {topic.category && <span className="nf-board-pill is-category">{topic.category}</span>}
            {fresh.size > 0 && topic.articles.some((n) => fresh.has(state.articles[n - 1]?.id)) && <span className="nf-board-new" aria-label="有新文章">新</span>}
          </span>
          {(topic.gist || topic.summary) && <span className="nf-board-brief-gist">{topic.gist || topic.summary}</span>}
        </span>
        <span className="nf-board-brief-right">
          <span className="nf-board-row-count">{topic.articles.length} 篇</span>
          <ChevronDown size={15} className={cn("shrink-0", expanded && "rotate-180")} aria-hidden="true" />
        </span>
      </button>
      {expanded && (
        <div className="nf-board-brief-detail">
          <TopicMetaBadges topic={topic} />
          {topic.summary && <p>{topic.summary}</p>}
          {topic.keyPoints?.length > 0 && (
            <ul className="nf-board-keypoints">
              {topic.keyPoints.map((point, idx) => <li key={idx}>{point}</li>)}
            </ul>
          )}
          {topic.importanceReason && <p className="nf-board-reason">入选理由：{topic.importanceReason}</p>}
          <ArticleChips key={state.reportId || state.at} ids={topic.articles} articles={state.articles} onOpen={onOpen} />
        </div>
      )}
    </article>
  );
}

function BriefTopics({ state, topics, onOpen }) {
  const fresh = new Set(state.freshIds || []);
  const scopeKey = state.reportId || state.at || "current";
  return (
    <div className="nf-board-brief-list">
      {topics.map(({ topic, rank }) => (
        <BriefTopicRow key={`${scopeKey}-${rank}`} state={state} topic={topic} rank={rank} fresh={fresh} onOpen={onOpen} />
      ))}
    </div>
  );
}

function TimelineTopics({ state, topics, onOpen }) {
  const fresh = new Set(state.freshIds || []);
  const ordered = useMemo(() => [...topics]
    .map((entry) => ({ ...entry, at: topicTimestamp(entry.topic, state.articles) }))
    .sort((a, b) => b.at - a.at || a.rank - b.rank), [topics, state.articles]);
  const multiDay = useMemo(() => {
    if (state.historical || state.kind === "interval") return true;
    const days = new Set(ordered.filter((e) => e.at > 0).map((e) => new Date(e.at).toDateString()));
    return days.size > 1;
  }, [ordered, state.historical, state.kind]);

  return (
    <ol className="nf-board-timeline">
      {ordered.map(({ topic, rank, at }) => {
        const meta = IMPORTANCE_META[topic.importance];
        const timeLabel = at > 0
          ? (multiDay ? reportDate(at) : clock(at))
          : (state.historical ? "时间未知" : "今日");
        return (
          <li key={rank} className="nf-board-timeline-item" data-importance={topic.importance || undefined}>
            <div className="nf-board-timeline-rail" aria-hidden="true">
              <span className={cn("nf-board-timeline-dot", meta && `is-${meta.tone}`)} />
              <span className="nf-board-timeline-line" />
            </div>
            <section className="nf-board-card nf-board-timeline-card">
              <div className="nf-board-timeline-time ds-tnum">
                <span>{timeLabel}</span>
              </div>
              <TopicHeading topic={topic} rank={rank} isNew={fresh.size > 0 && topic.articles.some((n) => fresh.has(state.articles[n - 1]?.id))} />
              <TopicMetaBadges topic={topic} />
              {(topic.summary || topic.gist) && <p>{topic.summary || topic.gist}</p>}
              {topic.keyPoints?.length > 0 && (
                <ul className="nf-board-keypoints">
                  {topic.keyPoints.map((point, idx) => <li key={idx}>{point}</li>)}
                </ul>
              )}
              {topic.importanceReason && <p className="nf-board-reason">入选理由：{topic.importanceReason}</p>}
              <ArticleChips key={state.reportId || state.at} ids={topic.articles} articles={state.articles} onOpen={onOpen} />
            </section>
          </li>
        );
      })}
    </ol>
  );
}

function DigestParts({ parts, articles, onOpen }) {
  return parts.map((part, at) => {
    if ("text" in part) return part.text;
    const article = articles[part.cite - 1];
    if (!article) return null;
    return <a key={at} className="nf-board-cite" href={`#/board/article/${article.id}`} title={article.title} onClick={(event) => onOpen(event, article)}>
      {article.feedTitle || article.title || `#${part.cite}`}
    </a>;
  });
}

function DigestBlocks({ section, articles, onOpen }) {
  const blocks = section.blocks?.length ? section.blocks : [{ type: "paragraph", parts: section.parts }];
  const nodes = [];
  let bullets = [];
  const flushBullets = (key) => {
    if (!bullets.length) return;
    nodes.push(
      <ul key={`ul-${key}`} className="nf-board-digest-list">
        {bullets.map((item, idx) => (
          <li key={idx}><DigestParts parts={item.parts} articles={articles} onOpen={onOpen} /></li>
        ))}
      </ul>
    );
    bullets = [];
  };
  blocks.forEach((block, idx) => {
    if (block.type === "bullet") {
      bullets.push(block);
      return;
    }
    flushBullets(idx);
    if (block.type === "quote") {
      nodes.push(
        <blockquote key={`q-${idx}`} className="nf-board-digest-quote">
          <DigestParts parts={block.parts} articles={articles} onOpen={onOpen} />
        </blockquote>
      );
    } else {
      nodes.push(
        <p key={`p-${idx}`}>
          <DigestParts parts={block.parts} articles={articles} onOpen={onOpen} />
        </p>
      );
    }
  });
  flushBullets("end");
  return nodes;
}

function Digest({ state, onOpen }) {
  const written = useStore(digest);
  const [speaking, setSpeaking] = useState(false);
  // Only legacy reports lack the source numbers of the accepted request.
  const included = useMemo(() => new Set(written.sourceNumbers ?? digestArticleNumbers(state.topics, state.articles)),
    [written.sourceNumbers, state.topics, state.articles]);
  const sections = parseDigest(written.text, state.articles.length, included);
  const writing = written.status === "streaming";
  let ordinal = 0;
  // Opening or reopening the disclosure only reads. Generating prose is an
  // explicit action, including for today's report and after an earlier error.
  useEffect(() => () => { if (speechAvailable()) window.speechSynthesis.cancel(); }, []);
  const speak = () => {
    const synth = window.speechSynthesis;
    if (speaking) { synth.cancel(); setSpeaking(false); return; }
    const text = sections.map((section) => {
      const body = section.blocks?.length
        ? section.blocks.map((block) => block.parts.map((part) => part.text || "").join("")).join("。")
        : section.parts.map((part) => part.text || "").join("");
      return [section.title, body].filter(Boolean).join("。");
    }).join("\n");
    const utterance = new window.SpeechSynthesisUtterance(text);
    utterance.lang = "zh-CN";
    utterance.onend = () => setSpeaking(false);
    utterance.onerror = () => setSpeaking(false);
    synth.cancel();
    synth.speak(utterance);
    setSpeaking(true);
  };
  const minutes = Math.max(1, Math.round(written.text.replace(/\s+/g, "").length / 400));
  const ftProgress = written.fullTextProgress;
  const ftStats = written.fullTextStats;
  const statusLabel = written.phase === "fulltext" && ftProgress?.total
    ? `自动获取全文中（${ftProgress.completed}/${ftProgress.total} 篇${ftProgress.fetched ? `，已抓取 ${ftProgress.fetched} 篇` : ""}）…`
    : ftStats?.total
      ? `已读取 ${ftStats.total} 篇原文${ftStats.fetched ? `（自动抓取 ${ftStats.fetched} 篇）` : ""}，正在整理报告…`
      : "正在自动获取全文、整理报告…";
  return <>
    {writing && !sections.length && <p className="nf-board-status" role="status"><Spinner />{statusLabel}</p>}
    {sections.length > 0 && <article className="nf-board-card nf-board-digest">
      <p className="nf-board-digest-meta">
        来源：看板 {boardArticleIds(state.topics, state.articles).length} 篇文章及主题摘要
        {ftStats?.total > 0 && ` · 读取 ${ftStats.total} 篇原文${ftStats.fetched ? `（自动抓取 ${ftStats.fetched} 篇）` : ""}`}
        {written.status === "done" ? ` · 约 ${minutes} 分钟读完` : ""}
      </p>
      {sections.map((section, index) => {
        const number = section.title ? ++ordinal : 0;
        return (
          <section key={index}>
            {section.title && <h4><span className="nf-board-rank" data-rank={number}>{number}</span><span>{titleWithoutOrdinal(section.title)}</span></h4>}
            <DigestBlocks section={section} articles={state.articles} onOpen={onOpen} />
          </section>
        );
      })}
    </article>}
    {written.error && <p className="nf-board-inline-error" role="alert">{written.error}</p>}
    {!writing && !written.text && written.status !== "error" && <p className="nf-board-status"><BookOpen size={16} className="shrink-0" aria-hidden="true" />按主题整理重点文章全文。缓存不足时自动抓取网页全文。</p>}
    <div className="nf-board-actions">
      {speechAvailable() && written.status === "done" && <Button variant="secondary" fullWidth onPress={speak}>{speaking ? "停止朗读" : "朗读"}</Button>}
      <Button variant="secondary" fullWidth isDisabled={state.updating || writing} onPress={() => writeDigest({ again: true })}>{writing ? "正在生成完整报告…" : written.text ? "重新生成完整报告" : "生成完整报告"}</Button>
    </div>
  </>;
}

function CompleteReport({ state, onOpen }) {
  const [expanded, setExpanded] = useState(() => digest.get().status === "streaming" && digest.get().reportId === state.reportId);
  return <Collapsible className="nf-board-complete" open={expanded} onOpenChange={setExpanded}>
    <CollapsibleTrigger asChild>
      <Button variant="secondary" fullWidth className="nf-board-complete-toggle">
        完整报告<ChevronDown className={cn("size-4 shrink-0", expanded && "rotate-180")} aria-hidden="true" />
      </Button>
    </CollapsibleTrigger>
    <CollapsibleContent>
      {expanded && <div className="nf-board-complete-body"><Digest state={state} onOpen={onOpen} /></div>}
    </CollapsibleContent>
  </Collapsible>;
}

function ReadAction({ state, working, count }) {
  const read = useStore(boardReadState);
  const help = useId();
  const saving = read.status === "saving";
  const current = read.boardAt === state.at;
  return <div className="nf-board-read-action">
    <div className="nf-board-overview">
      <p className="nf-board-summary ds-tnum">
        {!state.historical && <span>分析 {state.total} 篇</span>}<span>{state.topics.length} 个主题</span><span>收录 {count} 篇</span>
      </p>
      <Button variant="ghost" className="nf-action" size="sm" aria-label={saving ? "正在标为已读…" : "看板文章一键已读"} aria-describedby={help} isDisabled={working || saving || count === 0} onPress={() => markBoardAsRead()}>
        {saving ? <Spinner /> : <CheckCheck size={16} aria-hidden="true" />}{saving ? "处理中" : `标记 ${count} 篇已读`}
      </Button>
    </div>
    {state.cut && <p className="nf-board-inline-error">AI 回答中断，仅显示完整主题。</p>}
    <p id={help} className="nf-board-read-help sr-only">仅处理看板收录的 {count} 篇，其余未读保留。</p>
    {current && read.status === "done" && <p className="nf-board-read-result" role="status">
      {read.count > 0 ? `已将 ${read.count} 篇看板文章标为已读。` : "看板文章均已读。"}
    </p>}
    {current && read.status === "error" && <p className="nf-board-inline-error" role="alert">
      {read.count > 0 ? `已完成 ${read.count} 篇。` : ""}{read.error}
    </p>}
  </div>;
}

function automaticProgress(job) {
  const progress = job?.progress || {};
  const stage = progress.stage || job?.stage;
  if (job?.restartRequired) return "AI 或筛选设置已变。重新分析会把本期所选文章发给当前 AI 服务，可能计费。";
  if (job?.stage === "complete" && job.status !== "running") return "报告已生成，恢复保存不会再请求 AI。";
  if (job?.status === "error") return "本期未完成，进度已保存。";
  if (job?.status === "stopped") return "时段报告已停止，进度已保留。继续可能计费。";
  if (job?.status === "paused") return "时段报告已暂停，进度已保存。继续可能计费。";
  if (stage === "digest") return "主题已整理，正在生成报告…";
  if (stage === "merge") return `正在汇总主题 · 第 ${progress.batchIndex || 1} / ${progress.batchCount || 1} 批`;
  if (stage === "articles") return `已分析 ${progress.processed || 0} / ${progress.total || 0} 篇 · 第 ${progress.batchIndex || 1} / ${progress.batchCount || 1} 批`;
  return "正在准备本期报告…";
}

function AutomaticReport({ history, enabled, aiReady, busy, onGenerate, onRetry }) {
  const job = history.job;
  const running = job?.status === "running";
  return <section className="nf-board-auto" aria-label="自动时段报告">
    <div>
      {job && <p className="nf-board-auto-status" role="status">{running && <Spinner />}{automaticProgress(job)}</p>}
      <p className="nf-board-auto-count">
        <span>{job ? "下期待分析" : "已累计新增未读"} {history.pendingCount || 0} 篇</span>
        <span>{enabled ? "超过 150 篇自动生成" : "自动生成已关闭"}</span>
      </p>
    </div>
    {!running && <Button size="sm" variant="ghost" className="nf-action"
      isDisabled={busy || (!aiReady && job?.stage !== "complete") || (!job && (history.status !== "ready" || !history.pendingCount))}
      onPress={job ? onRetry : onGenerate}>
      {!job ? "生成时段报告" : job.stage === "complete" ? "恢复保存" : job.restartRequired ? "重新分析" : job.status === "error" ? "重试生成" : "继续生成"}
    </Button>}
    {!aiReady && job?.stage !== "complete" && <p className="nf-board-auto-help">生成报告前请先配置 AI 服务。</p>}
    {job?.error && <p className="nf-board-inline-error" role="alert">{job.error}</p>}
  </section>;
}

const reportType = (report) => report.kind === "today" ? "每日总览" : "时段报告";
const digits = (value) => String(value).padStart(2, "0");
const reportTime = (date) => `${digits(date.getHours())}:${digits(date.getMinutes())}`;

// Keep the date and time together across midnight, including month boundaries.
function ReportLabel({ report }) {
  const start = new Date(epoch(report.periodStart));
  const end = new Date(epoch(report.periodEnd));
  const endLabel = start.toDateString() === end.toDateString() ? reportTime(end) : dateFormat.format(end);
  return <span className="nf-board-report-option ds-tnum">
    <span className="nf-board-calendar">
      <span>{start.getMonth() + 1}月</span><strong>{start.getDate()}</strong>
    </span>
    <span className="nf-board-report-text">
      <span className="nf-board-report-title">
        <strong>{reportType(report)}</strong>
        <span>分析 {report.total || 0} 篇</span>
        {report.unseen && <span className="nf-board-unread ds-tone-info">未读</span>}
      </span>
      <span className="nf-board-report-range">
        <span>{reportTime(start)} –</span>
        <span>{endLabel}</span>
      </span>
    </span>
  </span>;
}

function ReportPicker({ reports, selected, busy, onChoose }) {
  return <section className="nf-board-history" aria-label="报告历史">
    <Select fullWidth value={selected?.id || null} isDisabled={busy || !reports.length}
      placeholder={reports.length ? "选择报告" : "暂无历史报告"}
      onChange={(value) => { if (value) onChoose(String(value)); }}>
      <Label className="sr-only">报告时间</Label>
      <Select.Trigger id="nf-board-report-picker">
        <Select.Value>{selected ? () => <ReportLabel report={selected} /> : undefined}</Select.Value>
        {reports.length > 0 && <span className="nf-board-switch" aria-hidden="true">
          <span>切换</span><Select.Indicator />
        </span>}
      </Select.Trigger>
      <Select.Popover className="nf-board-report-popover">
        <ListBox aria-label="历史报告" items={reports}>
          {(report) => <ListBox.Item id={report.id}
            textValue={`${reportType(report)} ${reportDate(report.periodStart)} – ${reportDate(report.periodEnd)} · ${report.total || 0} 篇`}>
            <ReportLabel report={report} /><ListBox.ItemIndicator />
          </ListBox.Item>}
        </ListBox>
      </Select.Popover>
    </Select>
  </section>;
}

function SourcePreview({ value, onClose }) {
  const article = value?.article;
  return <CustomModal open={Boolean(article)} onOpenChange={(open) => { if (!open) onClose(); }} title="报告来源预览"
    footer={article?.url ? <Button fullWidth variant="secondary" onPress={() => openInBrowser(article.url)}>打开原文链接</Button> : null}>
    {article && <div className="nf-board-source-preview">
      <p className="nf-board-source-note">{value.unavailable ? "暂时无法读取原文，以下是报告保存的预览。" : "原文缓存已清理，以下是报告保存的预览。"}</p>
      <h3>{article.title || "（无标题）"}</h3>
      {article.feedTitle && <p className="nf-board-source-feed">{article.feedTitle}</p>}
      <p className="nf-board-source-text">{article.excerpt || article.text || "报告未保存正文预览。"}</p>
    </div>}
  </CustomModal>;
}

// While a stream runs only its newest part is drawn: redrawing a whole
// 200k-character thinking stream every 80ms held the page for up to 400ms
// at a time. The full text stays in the store (and in RawOutput on failure).
const LIVE_TAIL = 4000;

// A box of streamed text that stays scrolled to its newest line while the
// reader has not scrolled it back.
function LiveText({ text: full, className, tail = false }) {
  const cut = tail && full.length > LIVE_TAIL ? full.length - LIVE_TAIL : 0;
  const text = cut ? `……（前面 ${cut} 字略）\n${full.slice(cut)}` : full;
  const ref = useRef(null);
  const pinned = useRef(true);
  useEffect(() => {
    const box = ref.current;
    if (box && pinned.current) box.scrollTop = box.scrollHeight;
  }, [text]);
  return <pre
    ref={ref}
    className={cn("nf-board-live-text", className)}
    onScroll={(event) => {
      const box = event.currentTarget;
      pinned.current = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
    }}
  >{text}</pre>;
}

// While a board is made: what was sent to the AI, then its thinking and its
// answer as they stream in.
function LiveRun({ stream }) {
  if (!stream) return <p className="nf-board-status" role="status"><Spinner />正在读取今日未读文章…</p>;
  const sentRows = (items, offset = 0) => items.map((article, index) => (
    <li key={offset + index}><span className="ds-tnum">[{offset + index + 1}]</span>{article.feedTitle ? `${article.feedTitle} · ` : ""}{article.title || "（无标题）"}</li>
  ));
  const merging = stream.stage === "merge";
  const batch = `第 ${stream.batchIndex || 1} / ${stream.batchCount || 1} 批`;
  const phase = stream.text ? "AI 正在输出" : stream.thinking ? "AI 正在思考" : "等待 AI 回应";
  return <div className="nf-board-live" aria-live="off">
    <section className="nf-board-card nf-board-live-card">
      <div className="nf-board-live-head"><span className="nf-board-live-tag">{merging ? "汇总" : "分析"}</span><h3>{batch} · {stream.sent.length} {merging ? "个候选主题" : "篇未读"}</h3></div>
      <p className="nf-board-live-progress" role="status">{merging
        ? `今日 ${stream.total ?? stream.sent.length} 篇未读已分析，正在合并主题${stream.round > 1 ? `（第 ${stream.round} 轮）` : ""}。`
        : `今日共 ${stream.total ?? stream.sent.length} 篇未读，已分析 ${stream.processed || 0} 篇。`}</p>
      <ol className="nf-board-live-sent">
        {sentRows(stream.sent.slice(0, 3))}
      </ol>
      <BoardListDisclosure key={`${stream.stage}:${stream.round || 0}:${stream.batchIndex || 1}`}
        moreLabel={`展开本批 ${stream.sent.length} ${merging ? "个主题" : "篇"}`} remaining={stream.sent.length - 3}>
        {() => <ol className="nf-board-live-sent" start={4}>{sentRows(stream.sent.slice(3), 3)}</ol>}
      </BoardListDisclosure>
    </section>
    {stream.first && <section className="nf-board-card nf-board-live-card">
      <div className="nf-board-live-head"><span className="nf-board-live-tag is-receive">第一次</span><h3>回答过长被截断，未收到完整主题</h3></div>
      {stream.first.thinking && <LiveText className="is-thinking" text={stream.first.thinking} tail />}
      {stream.first.text && <LiveText text={stream.first.text} tail />}
    </section>}
    <section className="nf-board-card nf-board-live-card">
      <div className="nf-board-live-head"><span className="nf-board-live-tag is-receive">{stream.first ? "第二次" : "接收"}</span><h3>{stream.first ? `已要求精简回答 · ${phase}` : phase}</h3><Spinner /></div>
      {stream.thinking && <LiveText className="is-thinking" text={stream.thinking} tail />}
      {stream.text ? <LiveText text={stream.text} tail /> : null}
    </section>
  </div>;
}

// When the AI's answer could not be read: what it actually said.
// After a retry the first reply is shown too, above the second.
function RawOutput({ raw }) {
  if (!raw) return null;
  const parts = [raw.first && ["第一次", raw.first], [raw.first ? "第二次" : "", raw]].filter((part) => part && (part[1].text || part[1].thinking));
  if (!parts.length) return null;
  return <details className="nf-board-raw">
    <summary className="nf-board-link nf-disclosure">查看 AI 原文</summary>
    {parts.map(([label, reply]) => <section key={label} className="nf-board-card nf-board-live-card">
      <div className="nf-board-live-head"><span className="nf-board-live-tag is-receive">{label ? `AI 原文 · ${label}` : "AI 原文"}</span><h3>{reply.text ? `${reply.text.length} 字` : "只有思考，没有回答"}</h3></div>
      {reply.thinking && <LiveText className="is-thinking" text={reply.thinking} />}
      {reply.text && <LiveText text={reply.text} />}
    </section>)}
  </details>;
}

// Keep rapid token updates out of the page, the topic cards and the reader.
// The collapsed control only changes when a batch or its phase changes.
const progressLabel = computed(boardStream, stream => {
  if (!stream) return "正在读取今日未读文章…";
  const stage = stream.stage === "merge" ? "汇总" : "分析";
  const phase = stream.text ? "正在输出" : stream.first ? "正在精简重试" : stream.thinking ? "正在思考" : "等待回应";
  return stream.batchCount > 1 ? `${stage} ${stream.batchIndex || 1}/${stream.batchCount} 批 · ${phase}` : `${stage} · ${phase}`;
});

function StreamDetails() {
  const stream = useStore(boardStream);
  return <LiveRun stream={stream} />;
}

function RunProgress() {
  const label = useStore(progressLabel);
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  return <section className="nf-board-progress" aria-label="今日报告进度">
    <button type="button" className="nf-board-progress-toggle" aria-expanded={expanded} aria-controls={id}
      onClick={() => setExpanded(value => !value)}>
      <Spinner /><span role="status">{label}</span>
      <span>{expanded ? "收起" : "详情"}</span>
      <ChevronDown size={16} className={expanded ? "rotate-180" : ""} aria-hidden="true" />
    </button>
    <div id={id} hidden={!expanded}>{expanded && <StreamDetails />}</div>
  </section>;
}

export default function BoardPage() {
  const state = useStore(board);
  const history = useStore(reportHistory);
  const foreground = useStore(runtimeForeground);
  const { articleListStyle, aiApiKey, autoBoardEnabled } = useStore(settingsState);
  const windowClass = useWindowClass();
  const { articleId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const navigationType = useNavigationType();
  const [scope, setScope] = useState("today");
  const [viewMode, setViewMode] = useState(readSavedViewMode);
  const updateViewMode = (next) => {
    const mode = VALID_VIEW_MODES.has(next) ? next : "editorial";
    if (mode === viewMode) return;
    setViewMode(mode);
    saveViewMode(mode);
  };
  const [selectedCategory, setSelectedCategory] = useState("");
  const [now, setNow] = useState(Date.now);
  const [choosing, setChoosing] = useState(false);
  const [actionError, setActionError] = useState("");
  const [sourcePreview, setSourcePreview] = useState(null);
  const pageRef = useRef(null);
  const headRef = useRef(null);
  const sourceRequest = useRef(0);
  const reportRequest = useRef(0);
  const openLatest = useRef(false);
  const reports = useMemo(() => history.reports.filter((report) => epoch(report.expiresAt) > now), [history.reports, now]);
  const selectedReport = reports.find((report) => report.id === state.reportId);
  const reportExpired = Number.isFinite(epoch(state.expiresAt)) && epoch(state.expiresAt) <= now;
  const isHistory = scope === "reports";
  const visible = isHistory ? state.historical && Boolean(selectedReport) && !reportExpired : !state.historical;
  const working = visible && (state.status === "loading" || state.updating);
  const done = visible && state.status === "done" && (isHistory || state.kind !== "interval");
  const manual = !isHistory && !working && state.status !== "idle" && canResumeBoard(history.manual)
    && (state.reportId !== history.manual.id || state.error) && !reports.some((item) => item.id === history.manual.id)
    ? history.manual : null;
  const includedCount = useMemo(() => boardArticleIds(state.topics, state.articles).length, [state.topics, state.articles]);
  const rankedTopics = useMemo(() => {
    const all = state.topics.map((topic, index) => ({ topic, rank: index + 1 }));
    if (!selectedCategory) return all;
    const filtered = all.filter(({ topic }) => topic.category === selectedCategory);
    return filtered.length ? filtered : all;
  }, [state.topics, selectedCategory]);
  const unseenCount = reports.filter((report) => report.unseen).length;

  const visibleUnreadId = foreground && !articleId && !choosing && done && selectedReport?.unseen
    ? selectedReport.id : null;
  useEffect(() => {
    if (!visibleUnreadId) return;
    let current = true;
    markBoardReportSeen(visibleUnreadId).catch((error) => {
      if (current) setActionError(error.message || "报告已读状态暂时无法保存。");
    });
    return () => { current = false; };
  }, [visibleUnreadId]);

  // A fresh board visit opens today. Source navigation keeps this page mounted.
  useEffect(() => {
    const request = ++reportRequest.current;
    Promise.resolve(openBoard(true)).catch((error) => {
      if (request === reportRequest.current) setActionError(error.message || "看板暂时无法打开。");
    });
    initializeBoardHistory({ refresh: false }).catch((error) => setActionError(error.message || "报告历史暂时无法读取。"));
    return () => {
      sourceRequest.current += 1;
      reportRequest.current += 1;
      openBoard(false);
    };
  }, []);
  // Expiration applies to an already-open report too, without forcing a new
  // daily overview or replacing what the reader has selected.
  useEffect(() => {
    const deadlines = [...history.reports.map((report) => epoch(report.expiresAt)), epoch(state.expiresAt)].filter((at) => at > now);
    if (!deadlines.length) return undefined;
    const timer = setTimeout(() => {
      setNow(Date.now());
      initializeBoardHistory().catch((error) => setActionError(error.message || "报告历史暂时无法更新。"));
    }, Math.min(2_147_483_647, Math.max(1, Math.min(...deadlines) - Date.now() + 20)));
    return () => clearTimeout(timer);
  }, [history.reports, state.expiresAt, now]);
  useEffect(() => {
    sourceRequest.current += 1;
    setSourcePreview(null);
    setSelectedCategory("");
  }, [state.at, state.reportId, scope, reportExpired]);
  // Separate reading positions from tab changes, not from opening a source.
  const scrollRef = useRef(null);
  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [scope, isHistory ? state.reportId : null]);
  // Back from the board goes to the article list (an open article handles
  // Back itself first).
  useEffect(() => (articleId ? undefined : registerBackHandler(() => navigate("/"))), [articleId, navigate]);
  // The header floats; the content starts under it.
  useLayoutEffect(() => {
    const head = headRef.current;
    const page = pageRef.current;
    if (!head || !page) return undefined;
    const apply = () => page.style.setProperty("--list-header-h", `${head.offsetHeight}px`);
    apply();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(apply) : null;
    observer?.observe(head, { box: "border-box" });
    // Tabs inserts its collection after the header first mounts. Measure that
    // structural change immediately so content cannot use the shorter height
    // until ResizeObserver's next delivery. Text and style changes stay on RO.
    const children = typeof MutationObserver === "function" ? new MutationObserver(apply) : null;
    children?.observe(head, { childList: true, subtree: true });
    return () => { observer?.disconnect(); children?.disconnect(); };
  }, []);

  const openArticle = async (event, article) => {
    event.preventDefault();
    if (!isHistory) { navigate(`/board/article/${article.id}`); return; }
    const request = ++sourceRequest.current;
    const articles = state.articles;
    let cached;
    let unavailable = false;
    try { cached = await getArticleById(article.id); }
    catch { unavailable = true; }
    if (request !== sourceRequest.current || board.get().articles !== articles) return;
    if (cached) navigate(`/board/article/${article.id}`);
    else setSourcePreview({ article, unavailable });
  };
  const chooseReport = async (id) => {
    if (!id) return;
    const request = ++reportRequest.current;
    setChoosing(true);
    setActionError("");
    try { await showBoardReport(id); }
    catch (error) { if (request === reportRequest.current) setActionError(error.message || "这份报告暂时无法读取。"); }
    finally { if (request === reportRequest.current) setChoosing(false); }
  };
  // A cold start may still be reading the archive when History is tapped.
  // Only that visit selects the latest report, never a later background arrival.
  useLayoutEffect(() => {
    if (!isHistory || !openLatest.current || history.status === "loading") return;
    openLatest.current = false;
    if (history.status === "ready" && reports.length) chooseReport(reports[0].id);
  }, [isHistory, history.status, reports]);
  const chooseScope = (value) => {
    if (value === scope) return;
    reportRequest.current += 1;
    openLatest.current = value === "reports";
    setScope(value);
    setActionError("");
    if (value === "today") {
      setChoosing(false);
      Promise.resolve(showTodayBoard()).catch((error) => setActionError(error.message || "今日总览暂时无法更新。"));
    }
  };
  // Selecting the sidebar link while already on /board reuses the route.
  // Returning from a source (POP) should keep the selected historical report.
  useLayoutEffect(() => {
    if (navigationType !== "POP" && location.state?.openToday) chooseScope("today");
  }, [location.key]);

  const runPending = (retry = false) => {
    setActionError("");
    Promise.resolve(retry ? retryPendingReport() : generatePendingReport())
      .catch((error) => setActionError(error.message || "时段报告暂时无法生成。"));
  };
  const title = isHistory ? "历史报告" : "今日看板";
  const subheading = isHistory ? `最近 48 小时 · ${reports.length} 份报告`
    : !done ? "" : working ? `当前版本 ${clock(state.at)}`
    : state.newAvailableCount > 0 ? `新增 ${state.newAvailableCount} 篇未读 · 可刷新` : `${clock(state.at)} 更新`;

  return (
    <div className="main-content nf-board-layout flex">
      <div
        ref={pageRef}
        className={cn(
          "nextflux-article-list-page nf-board-page bg-background w-full relative max-w-screen h-dvh flex flex-col",
          articleId && "nextflux-reader-list-pane",
        )}
        data-list-style={resolveArticleListStyle(articleListStyle, windowClass)}
        data-board-page="true"
      >
        <div ref={headRef} className="article-list-header-wrap z-10 standalone:pt-safe" data-scoped="true">
          <div className="article-list-header ds-topbar w-full">
            <SidebarTrigger className="nextflux-toolbar-button" />
            <div className="ds-topbar-title article-list-title grid text-left">
              <h1 className="truncate">{title}</h1>
              {subheading && <span className={cn("article-list-caption ds-tnum truncate", working && "is-working")} role="status">{subheading}</span>}
            </div>
            {!isHistory && !["ready", "idle", "error"].includes(state.status) && <div className="article-list-actions ml-auto flex shrink-0">
              <Button
                isIconOnly
                className="nextflux-toolbar-button"
                size="sm"
                radius="full"
                variant="ghost"
                aria-label="重新生成看板"
                isDisabled={working}
                onPress={() => refreshBoard()}
              >
                <RefreshCw className="size-5" />
              </Button>
            </div>}
          </div>
          <div className="article-list-scoped-tabs nf-board-navigation" data-fit="full" data-board-nav="true">
            <div className="article-list-tabs px-3">
              <Tabs selectedKey={scope} onSelectionChange={(key) => chooseScope(String(key))} aria-label="看板范围" variant="primary">
                <Tabs.ListContainer>
                  <Tabs.List aria-label="看板范围">
                    <Tabs.Tab id="today"><Tabs.Indicator className="bg-accent" /><span>今日报告</span></Tabs.Tab>
                    <Tabs.Tab id="reports" aria-label={unseenCount ? `历史报告，${unseenCount} 份未读` : "历史报告"}>
                      <Tabs.Indicator className="bg-accent" /><span>历史报告</span>
                      {unseenCount > 0 && <span className="nf-board-unread ds-tone-info" aria-hidden="true">{unseenCount}</span>}
                    </Tabs.Tab>
                  </Tabs.List>
                </Tabs.ListContainer>
              </Tabs>
            </div>
          </div>
        </div>
        <div ref={scrollRef} className="nf-board-scroll">
          {isHistory && <div className="nf-board-archive">
            <ReportPicker reports={reports} selected={selectedReport} busy={choosing} onChoose={chooseReport} />
            <AutomaticReport
              history={history} enabled={autoBoardEnabled !== false} aiReady={Boolean(aiApiKey?.trim())}
              busy={choosing} onGenerate={() => runPending()} onRetry={() => runPending(true)}
            />
          </div>}
          {actionError && actionError !== history.job?.error && <p className="nf-board-inline-error" role="alert">{actionError}</p>}
          {isHistory && history.error && history.error !== actionError && history.error !== history.job?.error && <p className="nf-board-inline-error" role="alert">{history.error}</p>}
          {isHistory && history.status === "loading" && <p className="nf-board-status" role="status"><Spinner />正在读取报告历史…</p>}
          {isHistory && choosing && <p className="nf-board-status" role="status"><Spinner />正在打开报告…</p>}
          {isHistory && !choosing && !visible && history.status !== "loading" && <p className="nf-board-status" role="status">
            {reportExpired ? "这份报告已超过 48 小时，请另选报告或返回今日。" : reports.length ? "选择报告，查看时段重点。" : "报告完成后保存 48 小时。"}
          </p>}
          {!isHistory && state.status === "idle" && <p className="nf-board-status" role="status">正在读取今日报告…</p>}
          {manual && <section className="nf-board-update" aria-label="今日报告进度">
            <span>{manual.done ? "分析完成，可恢复保存。" : `已分析 ${manual.completed}/${manual.batches} 批。继续将重试未完成的请求，可能计费。`}</span>
            <button className="nf-action" type="button" onClick={() => refreshBoard({ resumeId: manual.id })}>{manual.done ? "恢复保存" : "继续生成"}</button>
          </section>}
          {!isHistory && state.status === "ready" && <section className="nf-board-start">
            <h2>今日报告尚未生成</h2>
            <p>按主题整理今日未读文章的重点。</p>
            <Button variant="secondary" onPress={() => refreshBoard()}>{manual ? "从头分析今日未读" : "生成今日报告"}</Button>
            {(history.job || reports.length > 0) && <button className="nf-action" data-tone="neutral" type="button" onClick={() => chooseScope("reports")}>
              {history.job ? "查看时段报告进度" : "查看历史报告"}
            </button>}
          </section>}
          {!isHistory && working && <RunProgress />}
          {!isHistory && state.status === "empty" && state.newAvailableCount > 0 &&
            <section className="nf-board-update" aria-label="今日总览更新">
              <span>新增 {state.newAvailableCount} 篇未读</span>
              <button className="nf-action" type="button" aria-label="更新今日总览" onClick={() => refreshBoard()}>更新报告</button>
            </section>}
          {!isHistory && state.status === "empty" && !state.newAvailableCount && <p className="nf-board-status" role="status">今天还没有未读文章。</p>}
          {!isHistory && state.status === "error" && <div className="nf-board-error" role="alert">
            <p>{state.error}</p>
            <Button size="sm" variant="secondary" onPress={() => refreshBoard()}>{manual ? "从头分析今日未读" : "重试"}</Button>
          </div>}
          {!isHistory && state.status === "error" && <RawOutput raw={state.raw} />}
          {done && <>
            {!isHistory && state.newCount > 0 && !working && <p className="nf-board-read-result">本次新增 {state.newCount} 篇文章</p>}
            <ReadAction state={state} working={working} count={includedCount} />
            {state.error && <p className="nf-board-inline-error" role="alert">更新失败：{state.error}</p>}
            {state.error && <RawOutput raw={state.raw} />}
            <div className="nf-board-cards">
              <BoardPresentationBar
                topics={state.topics}
                viewMode={viewMode}
                onViewMode={updateViewMode}
                selectedCategory={selectedCategory}
                onSelectCategory={setSelectedCategory}
              />
              <div className="nf-board-view-content" key={viewMode}>
                {viewMode === "brief"
                  ? <BriefTopics state={state} topics={rankedTopics} onOpen={openArticle} />
                  : viewMode === "timeline"
                    ? <TimelineTopics state={state} topics={rankedTopics} onOpen={openArticle} />
                    : <Topics state={state} topics={rankedTopics} onOpen={openArticle} />}
              </div>
              <CompleteReport key={state.reportId || state.at} state={state} onOpen={openArticle} />
            </div>
            {isHistory && <p className="nf-board-period ds-tnum">
              <span>{reportDate(selectedReport.completedAt)} 生成</span>
              <span>{reportDate(state.expiresAt || selectedReport.expiresAt)} 到期</span>
            </p>}
          </>}
        </div>
      </div>
      <ArticleView />
      <SourcePreview value={sourcePreview} onClose={() => setSourcePreview(null)} />
    </div>
  );
}
