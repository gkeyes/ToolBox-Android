import { useListMotion } from "./useListMotion.js";
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "@nanostores/react";
import {
  AlertCircle,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  Clock,
  PanelLeft,
  RefreshCw,
  Sparkles,
  Sunrise,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import {
  board,
  boardReadState,
  boardStream,
  markBoardAsRead,
  openBoard,
  refreshBoard,
  showBoardReport,
  showTodayBoard,
} from "@/toolbox/board/boardStore.js";
import {
  deleteBoardReport,
  generatePendingReport,
  initializeBoardHistory,
  markBoardReportSeen,
  reportHistory,
  retryPendingReport,
} from "@/toolbox/board/historyStore.js";
import { formatEditionDate, revealInScroller } from "./shared.jsx";

const SIGNAL_LABELS = {
  breaking: "突发",
  milestone: "里程碑",
  deep: "深度",
  trend: "趋势",
  watch: "关注",
};

function formatClock(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  if (!Number.isFinite(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function formatReportDate(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  if (!Number.isFinite(d.getTime())) return "";
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${formatClock(ts)}`;
}

function setBoardChromeHidden(section, hidden) {
  if (!section) return;
  section.classList.toggle("listChromeHidden", hidden);
  const bar = section.querySelector(":scope > .v2Bar");
  if (bar) bar.inert = hidden;
}

export default function BoardView({ nav, activeArticleId = null, onArticlesChange }) {
  const boardState = useStore(board);
  const readState = useStore(boardReadState);
  const stream = useStore(boardStream);
  const history = useStore(reportHistory);

  const [tab, setTab] = useState("today");
  const [viewingHistoryId, setViewingHistoryId] = useState(null);
  const [busyAction, setBusyAction] = useState(false);
  const [readNoticeHidden, setReadNoticeHidden] = useState(false);
  const boardSectionRef = useRef(null);
  const boardScrollRef = useRef(null);
  const boardBarRef = useRef(null);
  const prevReaderIdRef = useRef(activeArticleId != null ? Number(activeArticleId) : null);
  const openedReaderIdRef = useRef(activeArticleId != null ? Number(activeArticleId) : null);
  const boardScrollMotionRef = useRef({ last: 0, up: 0, down: 0 });

  useEffect(() => {
    void initializeBoardHistory({ refresh: false }).catch(() => {});
    void openBoard(true).catch(() => {});
    return () => {
      void openBoard(false).catch(() => {});
    };
  }, []);

  const isBusy = boardState.status === "loading" || boardState.updating;
  useEffect(() => {
    if (readState.status !== "done" || readState.boardAt !== boardState.at) {
      setReadNoticeHidden(false);
      return undefined;
    }
    setReadNoticeHidden(false);
    const timer = setTimeout(() => setReadNoticeHidden(true), 4000);
    return () => clearTimeout(timer);
  }, [readState.status, readState.boardAt, readState.count, boardState.at]);
  const boardWasBusyRef = useRef(false);
  const [settledCards, setSettledCards] = useState(false);
  useEffect(() => {
    const wasBusy = boardWasBusyRef.current;
    boardWasBusyRef.current = isBusy;
    if (!wasBusy || isBusy) return undefined;
    if (boardState.status !== "done" || !(boardState.topics?.length > 0)) return undefined;
    setSettledCards(true);
    const timer = setTimeout(() => setSettledCards(false), 2150);
    return () => clearTimeout(timer);
  }, [isBusy, boardState.status, boardState.topics?.length]);
  const canMarkRead =
    boardState.status === "done" &&
    !boardState.updating &&
    readState.status !== "saving" &&
    (boardState.topics?.length || 0) > 0;

  const sortedReports = useMemo(() => {
    const list = Array.isArray(history.reports) ? history.reports : [];
    return [...list].sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0));
  }, [history.reports]);

  const boardSequence = useMemo(() => {
    if (boardState.status !== "done" || !Array.isArray(boardState.topics)) return [];
    const articles = Array.isArray(boardState.articles) ? boardState.articles : [];
    const seen = new Set();
    const sequence = [];
    for (const topic of boardState.topics) {
      for (const number of topic?.articles || []) {
        const article = articles[Number(number) - 1];
        const id = Number(article?.id);
        if (!article || !Number.isSafeInteger(id) || id <= 0 || seen.has(id)) continue;
        seen.add(id);
        sequence.push(article);
      }
    }
    return sequence;
  }, [boardState.status, boardState.topics, boardState.articles]);

  useEffect(() => {
    onArticlesChange?.(boardSequence);
  }, [boardSequence, onArticlesChange]);

  const handleSelectTab = (next) => {
    setTab(next);
    if (next === "today") {
      setViewingHistoryId(null);
      void showTodayBoard().catch(() => {});
    } else {
      void initializeBoardHistory({ refresh: true }).catch(() => {});
    }
  };

  const handleRefresh = () => {
    if (tab === "history" && !viewingHistoryId) {
      void initializeBoardHistory({ refresh: true }).catch(() => {});
      return;
    }
    setTab("today");
    setViewingHistoryId(null);
    void refreshBoard().catch((err) => {
      toast.error(err?.message || "刷新看板失败");
    });
  };

  const handleMarkAllRead = async () => {
    if (!canMarkRead) return;
    const at = board.get().at;
    const count = await markBoardAsRead();
    const result = boardReadState.get();
    if (result.status === "error") {
      if (count > 0) toast.warning(`已标为已读 ${count} 篇，其余未完成：${result.error || "请重试"}`);
      else toast.error(result.error || "标为已读失败");
      return;
    }
    if (result.status === "done" && result.boardAt === at) {
      if (count > 0) toast.success(`已将 ${count} 篇看板来源标为已读`);
      else toast.info("看板来源均已读");
    }
  };

  const handleOpenHistoryReport = async (report) => {
    setBusyAction(true);
    try {
      await showBoardReport(report.id);
      setViewingHistoryId(report.id);
      void markBoardReportSeen(report.id).catch(() => {});
    } catch (err) {
      toast.error(err?.message || "打开历史报告失败");
    } finally {
      setBusyAction(false);
    }
  };

  const handleDeleteHistoryReport = async (e, reportId) => {
    e.stopPropagation();
    try {
      await deleteBoardReport(reportId);
      if (viewingHistoryId === reportId) {
        setViewingHistoryId(null);
        void showTodayBoard().catch(() => {});
      }
      toast.success("已删除历史报告");
    } catch (err) {
      toast.error(err?.message || "删除报告失败");
    }
  };

  const handleGeneratePending = async (retry = false) => {
    setBusyAction(true);
    try {
      const report = await (retry ? retryPendingReport() : generatePendingReport());
      const state = reportHistory.get();
      if (report) {
        toast.success("时段报告已生成");
      } else if (state.error) {
        toast.error(state.error);
      } else if (state.job && state.job.status !== "running") {
        toast.error(state.job.error || (retry ? "无法继续这份时段报告，请检查 AI 配置后重试。" : "当前无法生成时段报告。"));
      } else if (!state.job) {
        toast.info(retry ? "没有可继续的时段报告。" : "当前没有达到整理数量的时段文章。");
      } else {
        toast.info("已开始整理时段报告");
      }
    } catch (err) {
      toast.error(err?.message || "生成时段报告失败");
    } finally {
      setBusyAction(false);
    }
  };

  const reveal = useListMotion("board");
  const renderTopics = () => {
    const topics = boardState.topics || [];
    const articles = boardState.articles || [];
    const freshSet = new Set(boardState.freshIds || []);

    return topics.map((topic, idx) => {
      const refs = (topic.articles || [])
        .map((num) => articles[num - 1])
        .filter((item) => item && item.id != null);
      const hasFresh = refs.some((item) => freshSet.has(item.id));
      const badge = topic.category || SIGNAL_LABELS[topic.signal] || `主题 ${idx + 1}`;
      const signalLabel = topic.category && topic.signal ? SIGNAL_LABELS[topic.signal] : null;

      return (
        <article ref={reveal} data-row-key={`${topic.title}-${idx}`} key={`${topic.title}-${idx}`} className={`topicCard${settledCards ? " ai-settle" : ""}`}>
          <div className="topicHead">
            <span className="topicBadge">{badge}</span>
            {signalLabel && <span>{signalLabel}</span>}
            {hasFresh && <span className="topicBadge">新</span>}
            <span style={{ marginLeft: "auto" }}>{refs.length} 篇来源</span>
          </div>
          <h3 className="topicTitle">{topic.title}</h3>
          {topic.gist && (
            <p className="topicSum" style={{ color: "var(--ink)", fontWeight: 540 }}>
              {topic.gist}
            </p>
          )}
          {topic.summary && <p className="topicSum">{topic.summary}</p>}
          {Array.isArray(topic.keyPoints) && topic.keyPoints.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13.5, color: "var(--second)" }}>
              {topic.keyPoints.map((pt, pIdx) => (
                <div key={pIdx}>· {pt}</div>
              ))}
            </div>
          )}
          {refs.length > 0 && (
            <div className="topicRefs">
              {refs.map((ref) => (
                <button
                  key={ref.id}
                  type="button"
                  className="topicRef"
                  data-article-id={ref.id}
                  onClick={() => nav?.openArticle?.(ref.id)}
                  title={ref.title}
                >
                  {ref.feedTitle ? `${ref.feedTitle} · ` : ""}
                  {ref.title || "查看原文"}
                </button>
              ))}
            </div>
          )}
        </article>
      );
    });
  };

  const renderStreamingCard = () => {
    const batchText =
      stream?.batch && stream?.batches
        ? `批次 ${stream.batch}/${stream.batches}`
        : stream?.sent?.length
          ? `正在分析 ${stream.sent.length} 篇文章`
          : "正在整理今日文章…";
    const preview = (stream?.text || stream?.thinking || "").trim().slice(-240);

    return (
      <div className="topicCard ai-rim ai-busy">
        <div className="topicHead">
          <span className="ai-orb ai-orb-sm" aria-hidden="true" />
          <strong className="ai-shimmer" style={{ color: "var(--ink)", fontSize: 14 }}>正在生成今日看板</strong>
          <span style={{ marginLeft: "auto" }}>{batchText}</span>
        </div>
        <p className="topicSum" style={{ fontSize: 13.5 }}>
          离开此页面也可以继续整理，完成后随时回来查看。
        </p>
        {preview && (
          <p
            className="topicSum topicStreamPreview ai-scan"
            style={{
              fontSize: 12.5,
              fontFamily: "var(--font-mono)",
              padding: "8px 10px",
              borderRadius: 12,
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
            }}
          >
            {preview}
          </p>
        )}
      </div>
    );
  };

  const showingHistoryDetail = tab === "history" && Boolean(viewingHistoryId);
  const hasBoardCards = tab === "today" ? (boardState.topics?.length > 0) : sortedReports.length > 0;
  const holdBoardBarVisible = isBusy || showingHistoryDetail || !hasBoardCards;
  const holdBoardBarRef = useRef(false);
  holdBoardBarRef.current = holdBoardBarVisible;

  useEffect(() => {
    setBoardChromeHidden(boardSectionRef.current, false);
    boardScrollMotionRef.current = { last: boardScrollRef.current?.scrollTop || 0, up: 0, down: 0 };
  }, [tab, viewingHistoryId]);

  useEffect(() => {
    if (holdBoardBarVisible) setBoardChromeHidden(boardSectionRef.current, false);
  }, [holdBoardBarVisible]);

  useEffect(() => {
    const scroller = boardScrollRef.current;
    if (!scroller) return undefined;
    const motion = { last: Math.max(0, scroller.scrollTop), up: 0, down: 0 };
    boardScrollMotionRef.current = motion;
    const onScroll = () => {
      const section = boardSectionRef.current;
      if (!section) return;
      const now = Math.max(0, scroller.scrollTop);
      const delta = now - motion.last;
      motion.last = now;
      if (delta > 0) {
        motion.down += delta;
        motion.up = 0;
      } else if (delta < 0) {
        motion.up -= delta;
        motion.down = 0;
      }
      if (holdBoardBarRef.current || now <= 24 || motion.up > 12) {
        setBoardChromeHidden(section, false);
      } else if (motion.down > 16 && now > 48) {
        setBoardChromeHidden(section, true);
      }
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      setBoardChromeHidden(boardSectionRef.current, false);
    };
  }, [tab, viewingHistoryId, hasBoardCards]);

  useEffect(() => {
    const curr = activeArticleId != null ? Number(activeArticleId) : null;
    const prev = prevReaderIdRef.current;
    prevReaderIdRef.current = curr;
    if (prev == null && curr != null) {
      openedReaderIdRef.current = curr;
      return;
    }
    if (prev != null && curr == null) {
      if (openedReaderIdRef.current != null && prev !== openedReaderIdRef.current) {
        setBoardChromeHidden(boardSectionRef.current, false);
        boardScrollMotionRef.current = { last: boardScrollRef.current?.scrollTop || 0, up: 0, down: 0 };
      }
      openedReaderIdRef.current = null;
      return;
    }
    if (prev == null || curr == null || prev === curr) return;
    const scroller = boardScrollRef.current;
    if (!scroller) return;
    const target = scroller.querySelector(`[data-article-id="${curr}"]`);
    if (!target) return;
    const topInset = Math.max(56, boardBarRef.current?.getBoundingClientRect().height || 64) + 8;
    revealInScroller(scroller, target, { topInset, bottomInset: 16 });
  }, [activeArticleId]);

  return (
    <section ref={boardSectionRef} className="nf-pane-list cardMode">
      <header className="v2Bar" ref={boardBarRef}>
        <button
          type="button"
          className="glassOrb"
          aria-label="打开订阅栏"
          onClick={() => nav?.openDrawer?.()}
        >
          <PanelLeft size={20} />
        </button>

        <div className="scopeTitle" style={{ cursor: "default", pointerEvents: "none" }}>
          <span>今日看板</span>
        </div>

        <span className="flexSpacer" />

        <div className="glassPill">
          <button
            type="button"
            className="pillBtn iconOnly"
            aria-label="刷新看板"
            disabled={isBusy}
            onClick={handleRefresh}
          >
            {isBusy ? <span className="ai-orb ai-orb-sm" aria-hidden="true" /> : <RefreshCw size={18} />}
          </button>
          <span className="pillSep" aria-hidden="true" />
          <button
            type="button"
            className="pillBtn iconOnly"
            aria-label="看板来源标为已读"
            disabled={!canMarkRead}
            onClick={handleMarkAllRead}
          >
            {readState.status === "saving" ? (
              <span className="v2-spin sm" />
            ) : (
              <CheckCheck size={18} />
            )}
          </button>
        </div>
      </header>

      <div ref={boardScrollRef} className="boardScroll">
        <div className="v2Seg" role="tablist" aria-label="看板视图">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "today"}
            className={tab === "today" ? "on" : ""}
            onClick={() => handleSelectTab("today")}
          >
            今日报告
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "history"}
            className={tab === "history" ? "on" : ""}
            onClick={() => handleSelectTab("history")}
          >
            历史报告
            {sortedReports.length > 0 ? ` (${sortedReports.length})` : ""}
          </button>
        </div>

        {tab === "today" ? (
          <>
            <div className="editionLine" style={{ paddingInline: 4 }}>
              <span>{formatEditionDate()}</span>
              <span>
                {isBusy
                  ? "整理中…"
                  : boardState.status === "done" && boardState.at
                    ? `${formatClock(boardState.at)} 更新 · ${boardState.total || 0} 篇`
                    : ""}
              </span>
            </div>

            {boardState.newAvailableCount > 0 && !isBusy && (
              <div className="mergeStrip" style={{ margin: 0 }}>
                <span>新增 {boardState.newAvailableCount} 篇今日未读可加入看板</span>
                <button type="button" onClick={handleRefresh}>
                  立即更新
                </button>
              </div>
            )}

            {!readNoticeHidden && readState.status === "done" && readState.boardAt === boardState.at && (
              <div className="mergeStrip" style={{ margin: 0 }}>
                <span>已将 {readState.count} 篇看板来源标为已读</span>
              </div>
            )}

            {readState.status === "error" && readState.error && (
              <div className="mergeStrip error" style={{ margin: 0 }}>
                <span>{readState.error}</span>
              </div>
            )}

            {boardState.error && boardState.topics?.length > 0 && (
              <div className="mergeStrip error" style={{ margin: 0 }}>
                <span>{boardState.error}</span>
                <button type="button" onClick={handleRefresh}>
                  重试
                </button>
              </div>
            )}

            {isBusy && renderStreamingCard()}

            {boardState.status === "done" && boardState.topics?.length > 0 && renderTopics()}

            {!isBusy && (boardState.status === "ready" || boardState.status === "idle") && (
              <div className="v2Empty">
                <Sunrise size={36} strokeWidth={1.6} />
                <h3>今日报告尚未生成</h3>
                <p>将今日未读文章按重要程度归纳为主题看板，保留每篇原文来源。</p>
                <button
                  type="button"
                  className="v2PrimaryBtn"
                  style={{ maxWidth: 220, marginTop: 6 }}
                  onClick={handleRefresh}
                >
                  生成今日看板
                </button>
                {history.manual && (
                  <button
                    type="button"
                    className="v2Chip"
                    onClick={() => void refreshBoard({ resumeId: history.manual.id }).catch((e) => toast.error(e?.message || "继续生成失败"))}
                  >
                    继续上次进度 ({history.manual.completed}/{history.manual.batches})
                  </button>
                )}
              </div>
            )}

            {!isBusy && boardState.status === "empty" && (
              <div className="v2Empty">
                <Sparkles size={34} strokeWidth={1.6} />
                <h3>今日暂无未读文章</h3>
                <p>同步新文章后，即可在这里生成今日主题看板。</p>
                <button type="button" className="v2Chip" onClick={handleRefresh}>
                  重新检查
                </button>
              </div>
            )}

            {!isBusy && boardState.status === "error" && !(boardState.topics?.length > 0) && (
              <div className="v2Empty">
                <AlertCircle size={34} strokeWidth={1.6} style={{ color: "var(--danger)" }} />
                <h3>看板生成未完成</h3>
                <p>{boardState.error || "请检查网络或 AI 服务配置后重试。"}</p>
                <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
                  <button type="button" className="v2Chip on" onClick={handleRefresh}>
                    重新生成
                  </button>
                  <button
                    type="button"
                    className="v2Chip"
                    onClick={() => nav?.openSettings?.("ai")}
                  >
                    AI 配置
                  </button>
                </div>
              </div>
            )}
          </>
        ) : showingHistoryDetail ? (
          <>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <button
                type="button"
                className="v2Chip"
                style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
                onClick={() => {
                  setViewingHistoryId(null);
                  void showTodayBoard().catch(() => {});
                }}
              >
                <ChevronLeft size={15} />
                返回历史列表
              </button>
              <span style={{ fontSize: 12.5, color: "var(--muted)" }}>
                {boardState.kind === "interval" ? "时段报告" : "今日报告"} ·{" "}
                {formatReportDate(boardState.at)}
              </span>
            </div>
            {boardState.topics?.length > 0 ? (
              renderTopics()
            ) : (
              <div className="v2Empty">
                <h3>该历史报告无主题内容</h3>
              </div>
            )}
          </>
        ) : (
          <>
            {(history.pendingCount > 0 || history.job) && (() => {
              const job = history.job;
              const running = job?.status === "running";
              const retryable = Boolean(job && ["paused", "stopped", "error", "failed"].includes(job.status));
              return (
                <div className={`topicCard${running ? " ai-rim ai-busy" : ""}`}>
                  <div className="topicHead">
                    <span className="topicBadge">时段队列</span>
                    <span>
                      {running
                        ? "后台正在整理时段报告…"
                        : job
                          ? job.status === "error" || job.status === "failed"
                            ? `时段报告生成失败 · ${job.total || 0} 篇`
                            : `时段报告已暂停 · ${job.total || 0} 篇`
                          : `累计 ${history.pendingCount} 篇待整理`}
                    </span>
                  </div>
                  {job?.restartRequired && !running && (
                    <p className="topicSum" style={{ fontSize: 13 }}>
                      AI 配置已变化，需要重新开始整理，不能沿用上次进度。
                    </p>
                  )}
                  {job?.error && (
                    <p className="topicSum" style={{ color: "var(--danger)", fontSize: 13 }}>
                      {job.error}
                    </p>
                  )}
                  <div style={{ display: "flex", gap: 8 }}>
                    {running ? (
                      <button type="button" className="v2Chip on" disabled>
                        整理中…
                      </button>
                    ) : retryable ? (
                      <button
                        type="button"
                        className="v2Chip on"
                        disabled={busyAction}
                        onClick={() => handleGeneratePending(true)}
                      >
                        {busyAction
                          ? "处理中…"
                          : job.restartRequired
                            ? "重新生成时段报告"
                            : job.stage === "complete" || job.stage === "digest"
                              ? "继续完成时段报告"
                              : "继续时段报告"}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="v2Chip on"
                        disabled={busyAction || history.pendingCount === 0}
                        onClick={() => handleGeneratePending(false)}
                      >
                        {busyAction ? "整理中…" : "立即生成时段报告"}
                      </button>
                    )}
                  </div>
                </div>
              );
            })()}

            {history.error && (
              <div className="mergeStrip error" style={{ margin: 0 }}>
                <span>{history.error}</span>
              </div>
            )}

            {sortedReports.length > 0 ? (
              <div className="v2Group">
                {sortedReports.map((report, rIdx) => (
                  <div
                    ref={reveal} data-row-key={report.id}
                    key={report.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      borderTop: rIdx > 0 ? "0.5px solid var(--line)" : undefined,
                    }}
                  >
                    <button
                      type="button"
                      className="v2Row"
                      style={{ flex: "1 1 0", minWidth: 0, borderTop: 0 }}
                      disabled={busyAction}
                      onClick={() => handleOpenHistoryReport(report)}
                    >
                      <Clock size={18} style={{ color: "var(--accent)", flex: "none" }} />
                      <div style={{ minWidth: 0, flex: "1 1 0" }}>
                        <div style={{ fontWeight: 600, fontSize: 15, display: "flex", alignItems: "center", gap: 6 }}>
                          <span>{report.kind === "interval" ? "时段报告" : "今日报告"}</span>
                          {report.unseen && <span className="unreadDot" />}
                        </div>
                        <div style={{ fontSize: 12.5, color: "var(--muted)", marginTop: 2 }}>
                          {formatReportDate(report.completedAt)} · {report.includedCount || report.total || 0} 篇
                        </div>
                      </div>
                      <ChevronRight size={17} style={{ color: "var(--muted)", flex: "none" }} />
                    </button>
                    <button
                      type="button"
                      className="sbIconBtn"
                      aria-label="删除历史报告"
                      style={{ marginRight: 6 }}
                      onClick={(e) => handleDeleteHistoryReport(e, report.id)}
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <div className="v2Empty">
                <Clock size={34} strokeWidth={1.6} />
                <h3>暂无历史报告</h3>
                <p>生成的今日报告与自动时段报告会保留 48 小时，方便随时回顾。</p>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
