import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { computed } from "nanostores";
import { useStore } from "@nanostores/react";
import { useLocation, useNavigate, useNavigationType, useParams } from "react-router";
import { Button, Label, ListBox, Select, Tabs, cn } from "@heroui/react";
import { CheckCheck, ChevronDown, RefreshCw } from "lucide-react";
import { SidebarTrigger } from "@/components/ui/sidebar.jsx";
import ArticleView from "@/components/ArticleView/ArticleView.jsx";
import CustomModal from "@/components/ui/CustomModal.jsx";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible.jsx";
import { getArticleById } from "@/db/storage.js";
import { settingsState } from "@/stores/settingsStore.js";
import { board, boardReadState, boardStream, digest, markBoardAsRead, openBoard, refreshBoard, showBoardReport, showTodayBoard, writeDigest } from "@/toolbox/board/boardStore.js";
import { generatePendingReport, initializeBoardHistory, markBoardReportSeen, reportHistory, retryPendingReport } from "@/toolbox/board/historyStore.js";
import { boardArticleIds, digestArticleNumbers, parseDigest } from "@/toolbox/board/board.mjs";
import { runtimeForeground } from "@/toolbox/foreground.js";
import { openInBrowser } from "@/toolbox/actions.js";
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

function Topics({ state, onOpen }) {
  const fresh = new Set(state.freshIds || []);
  return state.topics.map((topic, index) => (
    <section key={index} className="nf-board-card">
      <div className="nf-board-card-head">
        <span className="nf-board-rank" data-rank={index + 1}>{index + 1}</span>
        <h3>{titleWithoutOrdinal(topic.title)}</h3>
        {fresh.size > 0 && topic.articles.some((n) => fresh.has(state.articles[n - 1]?.id)) && <span className="nf-board-new" aria-label="有新文章">新</span>}
        <span className="nf-board-row-count">{topic.articles.length} 篇</span>
      </div>
      {(topic.summary || topic.gist) && <p>{topic.summary || topic.gist}</p>}
      <ArticleChips key={state.reportId || state.at} ids={topic.articles} articles={state.articles} onOpen={onOpen} />
    </section>
  ));
}

function Digest({ state, onOpen }) {
  const written = useStore(digest);
  const [speaking, setSpeaking] = useState(false);
  const included = useMemo(() => new Set(digestArticleNumbers(state.topics, state.articles)), [state.topics, state.articles]);
  const sections = parseDigest(written.text, state.articles.length, included);
  const writing = written.status === "streaming";
  let ordinal = 0;
  // Opening or reopening the disclosure only reads. Generating prose is an
  // explicit action, including for today's report and after an earlier error.
  useEffect(() => () => { if (speechAvailable()) window.speechSynthesis.cancel(); }, []);
  const speak = () => {
    const synth = window.speechSynthesis;
    if (speaking) { synth.cancel(); setSpeaking(false); return; }
    const text = sections.map((section) => [section.title, section.parts.map((part) => part.text || "").join("")].join("。")).join("\n");
    const utterance = new window.SpeechSynthesisUtterance(text);
    utterance.lang = "zh-CN";
    utterance.onend = () => setSpeaking(false);
    utterance.onerror = () => setSpeaking(false);
    synth.cancel();
    synth.speak(utterance);
    setSpeaking(true);
  };
  const minutes = Math.max(1, Math.round(written.text.replace(/\s+/g, "").length / 400));
  return <>
    {writing && !sections.length && <p className="nf-board-status" role="status"><Spinner />正在精读重点文章并整理报告…</p>}
    {sections.length > 0 && <article className="nf-board-card nf-board-digest">
      <p className="nf-board-digest-meta">根据看板收录的 {boardArticleIds(state.topics, state.articles).length} 篇文章与主题摘要写成{written.status === "done" ? ` · 约 ${minutes} 分钟读完` : ""}</p>
      {sections.map((section, index) => {
        const number = section.title ? ++ordinal : 0;
        return (
          <section key={index}>
            {section.title && <h4><span className="nf-board-rank" data-rank={number}>{number}</span><span>{titleWithoutOrdinal(section.title)}</span></h4>}
            <p>{section.parts.map((part, at) => {
              if ("text" in part) return part.text;
              const article = state.articles[part.cite - 1];
              return <a key={at} className="nf-board-cite" href={`#/board/article/${article.id}`} title={article.title} onClick={(event) => onOpen(event, article)}>
                {article.feedTitle || article.title || `#${part.cite}`}
              </a>;
            })}</p>
          </section>
        );
      })}
    </article>}
    {written.error && <p className="nf-board-inline-error" role="alert">{written.error}</p>}
    {!writing && !written.text && written.status !== "error" && <p className="nf-board-status">智能模式会将重点文章的缓存正文发给 AI 生成报告。长文按需节选，缺少正文时使用预览。</p>}
    <div className="nf-board-actions">
      {speechAvailable() && written.status === "done" && <Button variant="secondary" fullWidth onPress={speak}>{speaking ? "停止朗读" : "朗读"}</Button>}
      {/* While it writes, the same button starts it over: a stream that never
          finishes is not a dead end. */}
      <Button variant="secondary" fullWidth isDisabled={state.updating} onPress={() => writeDigest({ again: true })}>{writing ? "重新开始写" : written.text ? "重新生成完整报告" : "生成完整报告"}</Button>
    </div>
  </>;
}

function CompleteReport({ state, onOpen }) {
  const [expanded, setExpanded] = useState(false);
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
      <Button variant="ghost" size="sm" aria-label={saving ? "正在标为已读…" : "看板文章一键已读"} aria-describedby={help} isDisabled={working || saving || count === 0} onPress={() => markBoardAsRead()}>
        {saving ? <Spinner /> : <CheckCheck size={16} aria-hidden="true" />}{saving ? "处理中" : `标记 ${count} 篇已读`}
      </Button>
    </div>
    {state.cut && <p className="nf-board-inline-error">AI 回答中断，仅显示完整收到的主题。</p>}
    <p id={help} className="nf-board-read-help sr-only">仅处理看板收录的 {count} 篇，其余未读保留。</p>
    {current && read.status === "done" && <p className="nf-board-read-result" role="status">
      {read.count > 0 ? `已将 ${read.count} 篇看板文章标为已读。` : "看板收录的文章已经是已读。"}
    </p>}
    {current && read.status === "error" && <p className="nf-board-inline-error" role="alert">
      {read.count > 0 ? `已完成 ${read.count} 篇。` : ""}{read.error}
    </p>}
  </div>;
}

function automaticProgress(job) {
  const progress = job?.progress || {};
  const stage = progress.stage || job?.stage;
  if (job?.status === "error") return "这期报告尚未完成，已保存进度。";
  if (job?.status === "paused") return "时段报告已暂停，进度已保存";
  if (stage === "digest") return "主题已整理，正在写成本期报告…";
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
    {!running && <Button size="sm" variant="ghost"
      isDisabled={busy || !aiReady || (!job && (history.status !== "ready" || !history.pendingCount))}
      onPress={job ? onRetry : onGenerate}>
      {!job ? "生成时段报告" : job.status === "error" ? "重试生成" : "继续生成"}
    </Button>}
    {!aiReady && <p className="nf-board-auto-help">在 AI 设置中配置服务后可生成报告。</p>}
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
      placeholder={reports.length ? "选择一份报告" : "还没有已生成的报告"}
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
      <p className="nf-board-source-note">{value.unavailable ? "原文暂时无法读取，下面是这份报告保存的预览。" : "原文缓存已清理，下面是这份报告保存的预览。"}</p>
      <h3>{article.title || "（无标题）"}</h3>
      {article.feedTitle && <p className="nf-board-source-feed">{article.feedTitle}</p>}
      <p className="nf-board-source-text">{article.excerpt || article.text || "这份报告没有保存正文预览。"}</p>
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
  if (!stream) return <p className="nf-board-status" role="status"><Spinner />正在读取今天的未读文章…</p>;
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
      <div className="nf-board-live-head"><span className="nf-board-live-tag is-receive">第一次</span><h3>回答太长，被截在长度上限，没有一个完整的主题</h3></div>
      {stream.first.thinking && <LiveText className="is-thinking" text={stream.first.thinking} tail />}
      {stream.first.text && <LiveText text={stream.first.text} tail />}
    </section>}
    <section className="nf-board-card nf-board-live-card">
      <div className="nf-board-live-head"><span className="nf-board-live-tag is-receive">{stream.first ? "第二次" : "接收"}</span><h3>{stream.first ? `请 AI 回答得短一点 · ${phase}` : phase}</h3><Spinner /></div>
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
    <summary className="nf-board-link">查看 AI 原文</summary>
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
  const { articleId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const navigationType = useNavigationType();
  const [scope, setScope] = useState("today");
  const [now, setNow] = useState(Date.now);
  const [choosing, setChoosing] = useState(false);
  const [actionError, setActionError] = useState("");
  const [sourcePreview, setSourcePreview] = useState(null);
  const pageRef = useRef(null);
  const headRef = useRef(null);
  const sourceRequest = useRef(0);
  const reportRequest = useRef(0);
  const reports = useMemo(() => history.reports.filter((report) => epoch(report.expiresAt) > now), [history.reports, now]);
  const selectedReport = reports.find((report) => report.id === state.reportId);
  const reportExpired = Number.isFinite(epoch(state.expiresAt)) && epoch(state.expiresAt) <= now;
  const isHistory = scope === "reports";
  const visible = isHistory ? state.historical && Boolean(selectedReport) && !reportExpired : !state.historical;
  const working = visible && (state.status === "loading" || state.updating);
  const done = visible && state.status === "done" && (isHistory || state.kind !== "interval");
  const includedCount = useMemo(() => boardArticleIds(state.topics, state.articles).length, [state.topics, state.articles]);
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
  const chooseScope = (value) => {
    if (value === scope) return;
    reportRequest.current += 1;
    setScope(value);
    setActionError("");
    if (value === "today") {
      setChoosing(false);
      Promise.resolve(showTodayBoard()).catch((error) => setActionError(error.message || "今日总览暂时无法更新。"));
    } else if (reports.length) chooseReport(reports[0].id);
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
          articleId && "nextflux-reader-list-pane md:w-84 md:max-w-[30%] md:min-w-[18rem]",
        )}
        data-list-style={articleListStyle === "cards" ? "cards" : "lines"}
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
          <div className="article-list-scoped-tabs nf-board-navigation" data-fit="full">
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
            {reportExpired ? "这份报告已超过 48 小时。请选择其他报告，或返回今日。" : reports.length ? "选择一份报告，查看这个时段的重点。" : "生成的报告会在这里保留 48 小时。"}
          </p>}
          {!isHistory && state.status === "idle" && <p className="nf-board-status" role="status">正在读取今日报告…</p>}
          {!isHistory && state.status === "ready" && <section className="nf-board-start">
            <h2>今日报告尚未生成</h2>
            <p>分析今天的未读文章，按主题整理阅读重点。</p>
            <Button variant="secondary" onPress={() => refreshBoard()}>生成今日报告</Button>
            {(history.job || reports.length > 0) && <button className="nf-board-link" type="button" onClick={() => chooseScope("reports")}>
              {history.job ? "查看时段报告进度" : "查看历史报告"}
            </button>}
          </section>}
          {!isHistory && working && <RunProgress />}
          {!isHistory && state.status === "empty" && state.newAvailableCount > 0 &&
            <section className="nf-board-update" aria-label="今日总览更新">
              <span>又有 {state.newAvailableCount} 篇新增未读</span>
              <button className="nf-board-link" type="button" aria-label="更新今日总览" onClick={() => refreshBoard()}>更新报告</button>
            </section>}
          {!isHistory && state.status === "empty" && !state.newAvailableCount && <p className="nf-board-status" role="status">今天还没有未读文章。</p>}
          {!isHistory && state.status === "error" && <div className="nf-board-error" role="alert">
            <p>{state.error}</p>
            <Button size="sm" variant="secondary" onPress={() => refreshBoard()}>重试</Button>
          </div>}
          {!isHistory && state.status === "error" && <RawOutput raw={state.raw} />}
          {done && <>
            {!isHistory && state.newCount > 0 && !working && <p className="nf-board-read-result">本次新增 {state.newCount} 篇文章</p>}
            <ReadAction state={state} working={working} count={includedCount} />
            {state.error && <p className="nf-board-inline-error" role="alert">更新失败：{state.error}</p>}
            {state.error && <RawOutput raw={state.raw} />}
            <div className="nf-board-cards">
              <Topics state={state} onOpen={openArticle} />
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
