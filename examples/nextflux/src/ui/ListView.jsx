import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useStore } from "@nanostores/react";
import { Virtuoso } from "react-virtuoso";
import { toast } from "sonner";
import {
  AlertCircle,
  ArrowDownToLine,
  BookOpen,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleCheck,
  Ellipsis,
  Inbox,
  Layers2,
  LayoutGrid,
  LayoutList,
  List,
  ListFilter,
  PanelLeft,
  RefreshCw,
  Search,
  Settings,
  Share2,
  SquarePen,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { getArticleMetadata } from "@/db/storage.js";
import minifluxAPI from "@/api/miniflux.js";
import {
  handleMarkAllRead,
  handleMarkBelowAsRead,
  handleMarkRead,
  handleMarkStatus,
  handleToggleStar,
} from "@/handlers/articleHandlers.js";
import { createReadObserver } from "@/lib/readObserver.mjs";
import { runtimeForeground } from "@/toolbox/foreground.js";
import { resolveGestureTuning } from "@/toolbox/gesture-tuning.mjs";
import { useCardMode, useListMotion } from "./useListMotion.js";
import { filter } from "@/stores/articleFilter.js";
import {
  activeArticle,
  currentPage,
  error as listError,
  filteredArticles,
  getAcknowledgedArticleState,
  getOptimisticArticleState,
  articleStateRevision,
  registerMemoryArticleRows,
  hasMore,
  loadArticles,
  loading,
  loadingMore,
  markArticlesAsRead,
  queryTotal,
} from "@/stores/articlesStore.js";
import { authState } from "@/stores/authStore.js";
import {
  categories,
  feeds,
  feedTitleIndex,
  starredCounts,
  unreadCounts,
} from "@/stores/feedsStore.js";
import {
  clearReadingPosition,
  isCurrentPosition,
  loadReadingPosition,
} from "@/stores/readingPosition.js";
import { settingsState, updateSettings } from "@/stores/settingsStore.js";
import { forceSync, isSyncing, lastSync } from "@/stores/syncStore.js";
import {
  cancelMerge,
  mergeCheckpoint,
  mergeProgress,
  mergeResult,
  mergeState,
  runMerge,
  unavailable,
} from "@/stores/todayMerge.js";
import {
  loadTodayRows,
  persistMerge,
  restoreMerge,
  todayAccount,
  todayDay,
  todayRevision,
  todaySettings,
  todayVisibility,
} from "@/stores/todayStore.js";
import { shareText } from "@/toolbox/actions.js";
import { todayOrder } from "@/toolbox/today/order.js";
import {
  detachGroup,
  emptyMerge,
  groupKey,
  mergeCandidates,
  projectToday,
  validMerge,
} from "@/toolbox/today/projection.mjs";
import {
  FeedDot,
  formatEditionDate,
  formatRelativeTime,
  revealInScroller,
  SafeThumb,
  updateScrollProgress,
  Sheet,
} from "./shared.jsx";
import { lightHaptic } from "@/toolbox/haptics.js";
import { prefetchArticleReading, selectPrefetchTargets } from "@/reading/prefetch.js";

const LONG_PRESS_MS = 460;
const MOVE_CANCEL_PX = 10;
const wide = window.matchMedia("(min-width: 720px)");
const isWide = () => wide.matches;
function watchWidth(notify) {
  wide.addEventListener("change", notify);
  return () => wide.removeEventListener("change", notify);
}
const viewportPadding = { top: 800, bottom: 0 };

// One prompt per launch. Rebuilding a list or a header must not restart its clock.
let resumeOffer;
authState.listen((auth) => {
  if (resumeOffer?.account !== todayAccount(auth)) resumeOffer = null;
});
settingsState.listen((settings) => {
  if (settings.rememberReading === false) resumeOffer = null;
});

function useResumeOffer(account, enabled, lastSync, covered) {
  const [offer, setOffer] = useState(null);
  const [card, setCard] = useState(null);
  const [closing, setClosing] = useState(false);
  const foreground = useStore(runtimeForeground);
  useEffect(() => {
    if (!enabled || !account) {
      resumeOffer = null;
      setOffer(null);
      setClosing(false);
      return;
    }
    if (resumeOffer?.account === account) {
      setOffer(resumeOffer.dismissed ? null : resumeOffer);
      return;
    }
    let alive = true;
    void loadReadingPosition().then(async (saved) => {
      if (!alive || !saved || !isCurrentPosition(saved)) return;
      const article = await getArticleMetadata(saved.id);
      if (!alive || !article || !isCurrentPosition(saved)) return;
      resumeOffer = { account, saved, article, remaining: 5000, dismissed: false };
      setOffer(resumeOffer);
    }).catch(() => {}); // Retry unavailable metadata on the next sync.
    return () => { alive = false; };
  }, [account, enabled, lastSync]);

  const dismiss = useCallback((manual) => {
    if (!offer || offer !== resumeOffer || offer.account !== account) return;
    offer.dismissed = true;
    if (manual) clearReadingPosition();
    setOffer(null);
    setClosing(false);
  }, [offer, account]);

  return {
    article: enabled && offer && offer.account === account && isCurrentPosition(offer.saved) ? offer.article : null,
    closing, dismiss, setCard,
  };
}

const ArticleRow = memo(function ArticleRow({
  article,
  feedTitle,
  asCard,
  selected,
  cardImageSize,
  showFavicon,
  roundIcon,
  useGrayIcon,
  sortField,
  listFontScale,
  onOpen,
  onContext,
  observeRead,
}) {
  const pressRef = useRef({ timer: 0, x: 0, y: 0, triggered: false });
  const cardRef = useRef(null);

  const clearTimer = () => {
    if (pressRef.current.timer) {
      clearTimeout(pressRef.current.timer);
      pressRef.current.timer = 0;
    }
  };

  useEffect(() => clearTimer, []);

  const isRead = article.status === "read";
  useEffect(() => {
    if (!observeRead || isRead || !cardRef.current) return undefined;
    return observeRead(cardRef.current, article);
  }, [article, isRead, observeRead]);
  const isStarred = article.starred === 1 || article.starred === true;
  const coverUrl = article.coverUrl || article.imageUrl || null;
  const coverSources = article.coverSources?.length ? article.coverSources : article.imageSources;
  const showThumb = cardImageSize !== "none" && Boolean(coverUrl || coverSources?.length);
  const timestamp = sortField === "created_at"
    ? (article.created_at || article.published_at)
    : (article.published_at || article.created_at);
  const title = article.titleText || article.title || "无标题";
  const titleStyle = listFontScale && listFontScale !== 1
    ? { fontSize: `${(16 * listFontScale).toFixed(2)}px` }
    : undefined;

  const handleTouchStart = (e) => {
    if (e.touches.length !== 1) {
      clearTimer();
      return;
    }
    const touch = e.touches[0];
    pressRef.current.x = touch.clientX;
    pressRef.current.y = touch.clientY;
    pressRef.current.triggered = false;
    clearTimer();
    pressRef.current.timer = setTimeout(() => {
      pressRef.current.timer = 0;
      pressRef.current.triggered = true;
      onContext(article);
    }, LONG_PRESS_MS);
  };

  const handleTouchMove = (e) => {
    if (!pressRef.current.timer || e.touches.length !== 1) return;
    const touch = e.touches[0];
    if (
      Math.abs(touch.clientX - pressRef.current.x) > MOVE_CANCEL_PX ||
      Math.abs(touch.clientY - pressRef.current.y) > MOVE_CANCEL_PX
    ) {
      clearTimer();
    }
  };

  const handleClick = (e) => {
    if (pressRef.current.triggered) {
      e.preventDefault();
      e.stopPropagation();
      pressRef.current.triggered = false;
      return;
    }
    onOpen(article);
  };

  const handleContextMenu = (e) => {
    e.preventDefault();
    clearTimer();
    onContext(article);
  };

  const className = [
    "articleRow",
    isRead ? "read" : "",
    selected ? "selected" : "",
    asCard ? "asCard" : "",
    !showThumb ? "noThumb" : "",
  ].filter(Boolean).join(" ");

  return (
    <button
      ref={cardRef}
      type="button"
      data-item={article.id}
      className={className}
      aria-current={selected ? "location" : undefined}
      onClick={handleClick}
      onContextMenu={handleContextMenu}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={clearTimer}
      onTouchCancel={clearTimer}
    >
      <span className="byline">
        {showFavicon && (
          <span style={{ display: "inline-flex" }}>
            <FeedDot feedId={article.feedId} title={feedTitle} round={roundIcon} gray={useGrayIcon} />
          </span>
        )}
        <span className="source">{feedTitle}</span>
        {isStarred && (
          <span className="starMark" aria-label="已收藏">
            <Star size={12} fill="currentColor" />
          </span>
        )}
        <time dateTime={timestamp || undefined}>{formatRelativeTime(timestamp)}</time>
      </span>
      <span className="rowTitle" style={titleStyle}>{title}</span>
      {showThumb && (
        <SafeThumb
          imageUrl={coverUrl}
          imageSources={coverSources}
          bigger={cardImageSize === "large"}
        />
      )}
    </button>
  );
});

const MergedGroupCard = memo(function MergedGroupCard({
  folder,
  asCard,
  marking,
  feedTitles,
  selectedId,
  cardImageSize,
  showFavicon,
  roundIcon,
  useGrayIcon,
  sortField,
  listFontScale,
  reveal,
  observeRead,
  mergeSettled = false,
  onToggleExpand,
  onMarkGroupRead,
  onSplitGroup,
  onOpenArticle,
  onContextArticle,
}) {
  const unreadMembers = folder.members.filter((m) => m.status !== "read");
  const [requested, setRequested] = useState(false);
  const complete = requested && !unreadMembers.length;
  useEffect(() => {
    if (!marking && unreadMembers.length) setRequested(false);
  }, [marking, unreadMembers.length]);
  const distinctFeedIds = [];
  const seenFeeds = new Set();
  for (const m of folder.members) {
    if (!seenFeeds.has(m.feedId)) {
      seenFeeds.add(m.feedId);
      distinctFeedIds.push(m.feedId);
      if (distinctFeedIds.length >= 3) break;
    }
  }

  return (
    <section ref={reveal} data-row-key={folder.key} className={`joinedCard${asCard ? " asCard" : ""}${!unreadMembers.length ? " read" : ""}${complete ? " complete" : ""}${mergeSettled ? " ai-settle" : ""}`}
      data-group={folder.key} aria-busy={marking}>
      <div className="joinedHead">
        <button
          type="button"
          className="joinedToggle"
          aria-expanded={folder.expanded}
          onClick={() => onToggleExpand(folder.key)}
        >
          {folder.expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
            {distinctFeedIds.map((fid) => (
              <FeedDot
                key={fid}
                feedId={fid}
                title={feedTitles.get(fid) || ""}
                round={roundIcon}
                gray={useGrayIcon}
              />
            ))}
          </span>
          <span>
            {folder.members.length} 篇
            {unreadMembers.length > 0 && ` · ${unreadMembers.length} 未读`}
          </span>
        </button>

        <button
          type="button"
          className="joinedReadBtn"
          aria-label={unreadMembers.length ? "本组标为已读" : "本组已读"}
          disabled={marking || unreadMembers.length === 0}
          onClick={() => { setRequested(true); onMarkGroupRead(folder); }}
        >
          <CheckCheck size={17} aria-hidden="true" />
          已读
        </button>
      </div>

      <button
        type="button"
        className="joinedTitle"
        onClick={() => onToggleExpand(folder.key)}
      >
        {folder.title}
      </button>

      {folder.expanded && (
        <div className="joinedChildren">
          {folder.members.map((member) => (
            <ArticleRow
              key={member.id}
              article={member}
              feedTitle={feedTitles.get(member.feedId) || ""}
              asCard={false}
              selected={selectedId === member.id}
              cardImageSize={cardImageSize}
              showFavicon={showFavicon}
              roundIcon={roundIcon}
              useGrayIcon={useGrayIcon}
              sortField={sortField}
              listFontScale={listFontScale}
              onOpen={onOpenArticle}
              onContext={onContextArticle}
              observeRead={observeRead}
            />
          ))}
          <button
            type="button"
            className="splitBtn" disabled={marking}
            onClick={() => onSplitGroup(folder.key)}
          >
            拆开此组
          </button>
        </div>
      )}
    </section>
  );
});

function mergeButtonText(progress) {
  const { phase, size, retry } = progress ?? {};
  const split = retry === "split";
  if (!size) {
    const label = split ? "拆分重试" : "合并中";
    return { label, detail: label };
  }
  const action = phase === "brief" ? "核对"
    : phase === "detail" || phase === "reviewTitles" ? "复核" : "比对";
  const unit = phase === "brief" ? "篇摘要" : phase === "detail" ? "篇详情" : "个标题";
  return {
    label: split ? "拆分重试" : `${action} ${size} 篇`,
    detail: `${split ? "拆分重试 · " : ""}${action} ${size} ${unit}`,
  };
}

// Stream updates belong to the button, not to the virtualized list header.
function MergeAction({ busy, reason, onStart }) {
  const progress = useStore(mergeProgress);
  const failure = busy ? "" : reason;
  const { label, detail } = busy ? mergeButtonText(progress) : {};
  const title = busy ? `${detail}，点击停止` : failure ? `重试整理，${failure}` : "整理今日";
  return (
    <button
      type="button"
      className={`pillBtn mergeAction ${failure ? "danger" : "accent"}${busy ? " ai-busy" : ""}`}
      aria-label={title}
      title={title}
      onClick={busy ? cancelMerge : onStart}
    >
      {busy ? <span className="ai-orb ai-orb-sm" aria-hidden="true" />
        : failure ? <AlertCircle size={17} /> : <Layers2 size={17} />}
      <span className={`mergeLabel${busy ? " ai-shimmer" : ""}`}>{busy ? label : failure ? "重试整理" : "整理今日"}</span>
    </button>
  );
}

function ListHeader({ context }) {
  const {
    editionLeft,
    editionRight,
    resumeArticle,
    resumeClosing,
    setResumeCard,
    onOpenResume,
    onDismissResume,
    listErrorText,
    onRetryList,
  } = context;

  return (
    <>
      <div className="v2ListTopPad" aria-hidden="true" />

      {(editionLeft || editionRight) && (
        <div className="editionLine">
          {editionLeft && <span>{editionLeft}</span>}
          {editionRight && <span>{editionRight}</span>}
        </div>
      )}

      {resumeArticle && (
        <div ref={setResumeCard} className={`resumeCard${resumeClosing ? " closing" : ""}`} role="region" aria-label="继续阅读">
          <button
            type="button"
            onClick={onOpenResume}
            style={{
              flex: "1 1 0",
              minWidth: 0,
              display: "flex",
              alignItems: "center",
              gap: 8,
              border: 0,
              background: "transparent",
              padding: 0,
              color: "inherit",
              textAlign: "start",
            }}
          >
            <BookOpen size={16} style={{ flex: "none" }} />
            <strong>继续阅读</strong>
            <span>{resumeArticle.titleText || resumeArticle.title}</span>
            <ChevronRight size={15} style={{ flex: "none" }} />
          </button>
          <button
            type="button"
            aria-label="忽略继续阅读"
            className="resumeDismiss"
            onClick={(e) => {
              e.stopPropagation();
              onDismissResume();
            }}
          >
            <X size={14} />
          </button>
        </div>
      )}

      {listErrorText && (
        <div className="mergeStrip error" role="alert">
          <span>{listErrorText}</span>
          <button type="button" onClick={onRetryList}>重试</button>
        </div>
      )}
    </>
  );
}

function ListFooter({ context }) {
  const {
    isLoading,
    isLoadingMore,
    isEmpty,
    isToday,
    effectiveFilter,
    canLoadMore,
    hasUnreadToClear,
    markAllHint,
    onLoadMore,
    onShowAll,
    onSyncNow,
    onMarkAllRead,
  } = context;

  if (isLoading && isEmpty) {
    return (
      <div className="v2Empty">
        <div className="v2-spin" aria-hidden="true" />
        <p>正在加载文章…</p>
      </div>
    );
  }

  if (isEmpty) {
    if (effectiveFilter === "starred") {
      return (
        <div className="v2Empty">
          <Star size={32} />
          <h3>还没有收藏</h3>
          <p>阅读时点击底栏星标，即可在这里随时找回。</p>
        </div>
      );
    }
    if (effectiveFilter === "unread") {
      return (
        <div className="v2Empty">
          <CheckCircle2 size={32} />
          <h3>{isToday ? "今日未读已清空" : `${context.scopeTitle || "当前范围"}暂无未读`}</h3>
          <p>{isToday ? "已读文章仍保留在今日全部中。" : "可切换到“全部”查看已读文章，或立即同步新内容。"}</p>
          <button type="button" className="listFootBtn" style={{ marginTop: 6 }} onClick={onShowAll}>
            查看全部文章
          </button>
        </div>
      );
    }
    return (
      <div className="v2Empty">
        <Inbox size={32} />
        <h3>暂时没有文章</h3>
        <p>点击下方按钮立即同步最新订阅内容。</p>
        <button type="button" className="listFootBtn" style={{ marginTop: 6 }} onClick={onSyncNow}>
          立即同步
        </button>
      </div>
    );
  }

  return (
    <div className="listFoot">
      {isLoadingMore && <div className="v2-spin sm" aria-hidden="true" />}
      {!isToday && canLoadMore && !isLoadingMore && (
        <button type="button" className="listFootBtn" onClick={onLoadMore}>
          加载更多
        </button>
      )}
      {isToday && hasUnreadToClear && effectiveFilter === "unread" && (
        <button type="button" className="listFootBtn" onClick={onMarkAllRead}>
          <CheckCheck size={17} />
          <span>今日全部标为已读</span>
        </button>
      )}
      {(!canLoadMore || isToday) && (
        <>
          <span className="listEndLabel">
            {isToday ? "已看完今天的列表" : "已到底"}
          </span>
          {markAllHint && <span className="listEndHint">继续上滑 · 全部标为已读</span>}
        </>
      )}
    </div>
  );
}

const VIRTUOSO_COMPONENTS = {
  Header: ListHeader,
  Footer: ListFooter,
};

function setListChromeHidden(section, hidden) {
  if (!section) return;
  section.classList.toggle("listChromeHidden", hidden);
  const bar = section.querySelector(":scope > .v2Bar");
  if (bar) bar.inert = hidden;
}

export default function ListView({ route, nav, onArticlesChange }) {
  const view = route?.view || "today";
  const isToday = view === "today";
  const selectedArticleId = route?.articleId != null ? Number(route.articleId) : null;

  const $auth = useStore(authState);
  const $filter = useStore(filter);
  const $settings = useStore(settingsState);
  const $feeds = useStore(feeds);
  const $categories = useStore(categories);
  const $feedTitles = useStore(feedTitleIndex);
  const $unreadCounts = useStore(unreadCounts);
  const $starredCounts = useStore(starredCounts);
  const $filteredArticles = useStore(filteredArticles);
  const $activeArticle = useStore(activeArticle);
  const $articleStateRevision = useStore(articleStateRevision);
  const $loading = useStore(loading);
  const $loadingMore = useStore(loadingMore);
  const $hasMore = useStore(hasMore);
  const $currentPage = useStore(currentPage);
  const $queryTotal = useStore(queryTotal);
  const $listError = useStore(listError);
  const $isSyncing = useStore(isSyncing);
  const $lastSync = useStore(lastSync);

  const $todayDay = useStore(todayDay);
  const $todayVisibility = useStore(todayVisibility);
  const $todayRevision = useStore(todayRevision);
  const $todaySettings = useStore(todaySettings);
  const $mergeState = useStore(mergeState);
  const $mergeResult = useStore(mergeResult);
  const $mergeCheckpoint = useStore(mergeCheckpoint);
  const mergeBusy = Boolean($mergeState.busy);
  const mergeWasBusyRef = useRef(false);
  const [mergeSettled, setMergeSettled] = useState(false);
  useEffect(() => {
    const wasBusy = mergeWasBusyRef.current;
    mergeWasBusyRef.current = mergeBusy;
    if (!wasBusy || mergeBusy) return undefined;
    setMergeSettled(true);
    const timer = setTimeout(() => setMergeSettled(false), 2150);
    return () => clearTimeout(timer);
  }, [mergeBusy]);

  const [todayRows, setTodayRows] = useState([]);
  const [todayLoading, setTodayLoading] = useState(false);
  const [todayError, setTodayError] = useState("");
  const [mergeCache, setMergeCache] = useState(() => emptyMerge());
  const [mergeViewOn, setMergeViewOn] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState(() => new Set());
  const [sessionIds, setSessionIds] = useState(() => new Set());
  const [pendingGroups, setPendingGroups] = useState(() => new Map());
  const [filterSheetOpen, setFilterSheetOpen] = useState(false);
  const [moreSheetOpen, setMoreSheetOpen] = useState(false);
  const [markAllConfirmOpen, setMarkAllConfirmOpen] = useState(false);
  const [contextArticle, setContextArticle] = useState(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const barRef = useRef(null);
  const bottomMarkLatchRef = useRef(null);
  const bottomMarkStateRef = useRef({ eligible: false, count: 0, latchKey: "" });
  const markAllConfirmOpenRef = useRef(false);
  markAllConfirmOpenRef.current = markAllConfirmOpen;
  const [narrowScope, setNarrowScope] = useState(false);

  const account = todayAccount($auth);
  const effectiveFilter = view === "starred" ? "starred" : $filter;

  useEffect(() => {
    const bar = barRef.current;
    if (!bar || typeof ResizeObserver !== "function") return undefined;
    const update = (width) => setNarrowScope(width <= 310);
    update(bar.clientWidth - parseFloat(getComputedStyle(bar).paddingLeft || 0) - parseFloat(getComputedStyle(bar).paddingRight || 0));
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) update(entry.contentRect.width);
    });
    observer.observe(bar);
    return () => observer.disconnect();
  }, []);

  const isCardMode = useCardMode($settings.articleListStyle);

  // Keep filter store aligned when navigating directly to dedicated starred route
  useEffect(() => {
    if (view === "starred" && filter.get() !== "starred") {
      filter.set("starred");
    }
  }, [view]);

  // Confirmed reads and opened articles stay at the same position in this
  // Today session. In-flight groups are provisional until each batch commits.
  const sessionRef = useRef(null);
  const groupLocks = useRef(new Set());
  useLayoutEffect(() => {
    sessionRef.current = {};
    groupLocks.current.clear();
    setSessionIds(new Set());
    setPendingGroups(new Map());
    return () => { sessionRef.current = null; };
  }, [account, view, $todayDay, effectiveFilter]);

  const retain = useCallback((ids) => {
    if (!ids.length) return;
    setSessionIds((prev) => {
      if (ids.every((id) => prev.has(id))) return prev;
      const next = new Set(prev);
      for (const id of ids) next.add(id);
      return next;
    });
  }, []);
  useEffect(() => {
    if (isToday && selectedArticleId) retain([selectedArticleId]);
  }, [isToday, selectedArticleId, retain, account, $todayDay, effectiveFilter]);

  const pinnedIds = useMemo(() => {
    if (!pendingGroups.size) return sessionIds;
    const ids = new Set(sessionIds);
    for (const members of pendingGroups.values()) for (const id of members) ids.add(id);
    return ids;
  }, [sessionIds, pendingGroups]);

  const { article: visibleResumeArticle, closing: resumeClosing, dismiss: dismissResume, setCard: setResumeCard } =
    useResumeOffer(account, $settings.rememberReading !== false, $lastSync, selectedArticleId != null);

  // ── Today view: load all today rows & restore persisted merge cache ──
  const todayHasLoadedRef = useRef(false);
  const todayRowsRef = useRef(todayRows);
  todayRowsRef.current = todayRows;
  const handledMergeResultRef = useRef(null);

  useEffect(() => {
    todayHasLoadedRef.current = false;
    handledMergeResultRef.current = null;
    setTodayRows([]);
    setMergeCache(emptyMerge());
    setMergeViewOn(false);
  }, [account]);

  useEffect(() => {
    if (!isToday || !account) return undefined;
    let alive = true;
    const isStarredTab = effectiveFilter === "starred";
    if (!todayHasLoadedRef.current) setTodayLoading(true);
    setTodayError("");

    Promise.all([
      loadTodayRows($todayDay, isStarredTab, () => alive),
      isStarredTab ? Promise.resolve(null) : restoreMerge(account, $todayDay).catch(() => null),
    ])
      .then(([rows, saved]) => {
        if (!alive || !rows) return;
        todayHasLoadedRef.current = true;
        setTodayRows(rows);
        if (!isStarredTab) {
          const valid = validMerge(saved, rows);
          setMergeCache(valid);
          if (valid.groups.length === 0) setMergeViewOn(false);
        }
      })
      .catch((err) => {
        if (!alive || err?.code === "ACCOUNT_CHANGED") return;
        setTodayError(err?.message || "加载今日文章失败，请重试。");
      })
      .finally(() => {
        if (alive) setTodayLoading(false);
      });

    return () => { alive = false; };
  }, [
    isToday,
    account,
    $todayDay,
    effectiveFilter,
    $todayVisibility,
    $todayRevision,
    $todaySettings,
    reloadNonce,
  ]);

  // Sync Today rows immediately on acknowledged status/star changes (no reload flash)
  useEffect(() => {
    if (!isToday) return;
    setTodayRows((prev) => {
      if (!prev.length) return prev;
      let changed = false;
      const next = prev.map((row) => {
        const ack = getAcknowledgedArticleState(row.id);
        const activeMatch = $activeArticle && $activeArticle.id === row.id ? $activeArticle : null;
        const nextStatus = ack?.status ?? activeMatch?.status ?? row.status;
        const nextStarred = ack?.starred ?? activeMatch?.starred ?? row.starred;
        if (nextStatus === row.status && nextStarred === row.starred) return row;
        changed = true;
        return { ...row, status: nextStatus, starred: nextStarred };
      });
      return changed ? next : prev;
    });
  }, [isToday, $unreadCounts, $starredCounts, $activeArticle]);

  // Apply completed AI merge result / checkpoint once per new mergeResult
  useEffect(() => {
    if (!isToday || !$mergeResult || handledMergeResultRef.current === $mergeResult) return;
    if ($mergeResult.account !== account || $mergeResult.day !== $todayDay) return;
    handledMergeResultRef.current = $mergeResult;
    const valid = validMerge($mergeResult.value, todayRowsRef.current);
    setMergeCache(valid);
    if (valid.groups.length > 0) {
      setMergeViewOn(true);
    } else if ($mergeResult.manual) {
      toast.info("未发现可合并的重复或关联主题。");
    }
  }, [isToday, $mergeResult, account, $todayDay]);

  useEffect(() => {
    if (!isToday || !$mergeCheckpoint) return;
    if ($mergeCheckpoint.account !== account || $mergeCheckpoint.day !== $todayDay) return;
    setMergeCache((prev) => ({ ...prev, pending: $mergeCheckpoint.value?.pending }));
  }, [isToday, $mergeCheckpoint, account, $todayDay]);

  // ── Non-today views: load paginated articles via articlesStore ──
  const sourceId = view === "feed"
    ? Number(route?.feedId)
    : view === "category"
      ? Number(route?.categoryId)
      : null;
  const reveal = useListMotion(`${view}:${sourceId}:${effectiveFilter}:${$todayDay}`);
  const listScrollerRef = useRef(null);
  const sectionRef = useRef(null);
  const progressRef = useRef(null);
  const [scrollerNode, setScrollerNode] = useState(null);
  const scrollMotionRef = useRef({ last: 0, up: 0, down: 0 });
  const dualPane = useSyncExternalStore(watchWidth, isWide);
  const foreground = useStore(runtimeForeground);
  const allowScrollRead = $settings.markAsReadOnScroll && foreground && effectiveFilter !== "starred"
    && (dualPane || selectedArticleId == null);
  const readObserver = useMemo(() => {
    if (!allowScrollRead || !account) return null;
    return createReadObserver({
      getRoot: () => listScrollerRef.current,
      onRead: (article) => {
        if (document.hidden || todayAccount() !== account || !runtimeForeground.get()
          || !settingsState.get().markAsReadOnScroll || filter.get() === "starred") return;
        if (isToday && effectiveFilter === "unread") retain([article.id]);
        void handleMarkRead(article);
      },
    });
  }, [allowScrollRead, account, isToday, view, sourceId, effectiveFilter, $todayDay, retain]);
  useLayoutEffect(() => () => readObserver?.dispose(), [readObserver]);
  const setListScroller = useCallback((node) => {
    const element = node instanceof Element ? node : null;
    listScrollerRef.current = element;
    setScrollerNode(element);
    readObserver?.refresh();
  }, [readObserver]);
  const observeRead = readObserver?.observe;
  const sourceType = view === "feed" ? "feed" : view === "category" ? "category" : "all";
  const lastSyncRef = useRef($lastSync);

  useEffect(() => {
    if (isToday || !$auth.userId) return undefined;
    if (view === "starred" && $filter !== "starred") return undefined;
    let alive = true;
    const isSyncRefresh = lastSyncRef.current !== $lastSync;
    lastSyncRef.current = $lastSync;
    if (!isSyncRefresh) loading.set(true);
    void loadArticles(sourceId, sourceType, 1, false, { keepVisible: isSyncRefresh })
      .catch(() => {})
      .finally(() => {
        if (alive) loading.set(false);
      });
    return () => { alive = false; };
  }, [
    isToday,
    $auth.userId,
    view,
    sourceId,
    sourceType,
    $filter,
    $settings.sortDirection,
    $settings.sortField,
    $settings.showHiddenFeeds,
    $settings.hideDuplicateArticles,
    $settings.duplicateMatch,
    $lastSync,
    reloadNonce,
  ]);

  // Compute Today projection & display list. Optimistic write states are
  // layered at render time so rollback naturally restores the baseline row.
  const effectiveTodayRows = useMemo(() => {
    if (!isToday) return todayRows;
    let changed = false;
    const rows = todayRows.map((row) => {
      const over = getOptimisticArticleState(row.id);
      const ack = getAcknowledgedArticleState(row.id);
      const status = over?.status ?? ack?.status ?? row.status;
      const starred = over?.starred ?? ack?.starred ?? row.starred;
      if (status === row.status && starred === row.starred) return row;
      changed = true;
      return { ...row, status, starred };
    });
    return changed ? rows : todayRows;
  }, [isToday, todayRows, $articleStateRevision]);

  useEffect(() => {
    if (!isToday) return undefined;
    registerMemoryArticleRows(todayRows);
    return () => registerMemoryArticleRows([]);
  }, [isToday, todayRows]);

  const listViewMotionKeyRef = useRef("");
  useLayoutEffect(() => {
    const key = `${view}|${route?.feedId ?? ""}|${route?.categoryId ?? ""}`;
    if (!listViewMotionKeyRef.current) {
      listViewMotionKeyRef.current = key;
      return;
    }
    if (listViewMotionKeyRef.current === key) return;
    listViewMotionKeyRef.current = key;
    const root = document.documentElement;
    if (root.dataset.reduceMotion === "true"
      || root.dataset.nfPerf === "true"
      || root.dataset.nfPerfTier === "extreme"
      || window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) return;
    const list = sectionRef.current?.querySelector(".v2ListBody");
    if (!list?.animate) return;
    list.getAnimations?.().forEach((animation) => {
      if (animation.id === "nf-list-view-in") animation.cancel();
    });
    const animation = list.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: 220,
      easing: "cubic-bezier(.22,1,.36,1)",
    });
    animation.id = "nf-list-view-in";
  }, [view, route?.feedId, route?.categoryId]);

  const validTodayMerge = useMemo(
    () => (isToday ? validMerge(mergeCache, effectiveTodayRows) : emptyMerge()),
    [isToday, mergeCache, effectiveTodayRows],
  );
  const hasUnreadToday = effectiveTodayRows.some((row) => row.status !== "read");
  const showMergeAction = isToday && effectiveFilter !== "starred"
    && (hasUnreadToday || validTodayMerge.groups.length > 0 || Boolean($mergeState.busy || $mergeState.reason));
  const hasMergeGroups = showMergeAction && validTodayMerge.groups.length > 0;
  const canShowMerged = hasMergeGroups && mergeViewOn;
  const lastMergeError = useRef(null);
  useEffect(() => {
    const reason = !$mergeState.busy && $mergeState.reason;
    if (!reason) {
      lastMergeError.current = null;
    } else if (showMergeAction && lastMergeError.current !== reason) {
      lastMergeError.current = reason;
      toast.error(reason, { id: "today-merge-error" });
    }
  }, [showMergeAction, $mergeState.busy, $mergeState.reason]);

  const todayProjection = useMemo(() => {
    if (!isToday) return null;
    return projectToday(
      effectiveTodayRows,
      canShowMerged ? validTodayMerge.groups : [],
      expandedGroups,
      effectiveFilter,
      selectedArticleId,
      pinnedIds,
    );
  }, [
    isToday,
    effectiveTodayRows,
    canShowMerged,
    validTodayMerge.groups,
    expandedGroups,
    effectiveFilter,
    selectedArticleId,
    pinnedIds,
  ]);

  const virtuosoRef = useRef(null);
  const readingSessionRef = useRef({ firstId: null, lastId: null });
  const prevArticleIdRef = useRef(selectedArticleId);
  const pendingFollowIdRef = useRef(null);
  const followRafRef = useRef(0);

  // Filter out expanded group children from top-level Virtuoso rows (rendered inside .joinedCard)
  const displayItems = useMemo(() => {
    if (!isToday) return $filteredArticles;
    if (!todayProjection) return [];
    return todayProjection.items.filter((item) => item.members || !todayProjection.children.has(item.id));
  }, [isToday, $filteredArticles, todayProjection]);

  // Keep list scroll position aligned with reading progress when advancing or
  // retreating inside ReaderView (next/prev/pull-next/j/k). Scrolling while
  // Reader covers the single-pane list avoids a post-exit jump (and
  // allowScrollRead is false behind Reader, so skipped rows are not marked).
  useEffect(() => {
    readingSessionRef.current = { firstId: selectedArticleId, lastId: selectedArticleId };
    prevArticleIdRef.current = selectedArticleId;
    pendingFollowIdRef.current = null;
    if (followRafRef.current) {
      cancelAnimationFrame(followRafRef.current);
      followRafRef.current = 0;
    }
  }, [account, view, sourceId, effectiveFilter, $todayDay]);

  useEffect(() => () => {
    if (followRafRef.current) {
      cancelAnimationFrame(followRafRef.current);
      followRafRef.current = 0;
    }
  }, []);

  useEffect(() => {
    const prevId = prevArticleIdRef.current;
    prevArticleIdRef.current = selectedArticleId;
    if (prevId == null && selectedArticleId != null) {
      readingSessionRef.current = { firstId: selectedArticleId, lastId: selectedArticleId };
      pendingFollowIdRef.current = null;
    } else if (prevId != null && selectedArticleId != null && prevId !== selectedArticleId) {
      if (readingSessionRef.current.firstId == null) readingSessionRef.current.firstId = prevId;
      readingSessionRef.current.lastId = selectedArticleId;
      pendingFollowIdRef.current = selectedArticleId;
    } else if (prevId != null && selectedArticleId == null) {
      const { firstId, lastId } = readingSessionRef.current;
      readingSessionRef.current = { firstId: null, lastId: null };
      if (firstId != null && lastId != null && lastId !== firstId) {
        setListChromeHidden(sectionRef.current, false);
        scrollMotionRef.current = { last: listScrollerRef.current?.scrollTop || 0, up: 0, down: 0 };
      }
    }

    const targetId = pendingFollowIdRef.current;
    if (targetId == null || !displayItems.length) return;
    const index = displayItems.findIndex((item) => (
      item?.members
        ? item.members.some((member) => Number(member?.id) === targetId)
        : Number(item?.id) === targetId
    ));
    if (index < 0) return;

    const scroller = listScrollerRef.current;
    if (!scroller) return;
    const topInset = Math.max(56, barRef.current?.getBoundingClientRect().height || 64) + 8;
    const matchedItem = displayItems[index];
    const findTargetEl = () => {
      const articleEl = scroller.querySelector(`[data-item="${targetId}"]`);
      if (articleEl) return articleEl;
      if (!matchedItem?.members) return null;
      const escapedKey = window.CSS?.escape
        ? CSS.escape(String(matchedItem.key))
        : String(matchedItem.key).replace(/"/g, '\\"');
      return scroller.querySelector(`[data-row-key="${escapedKey}"]`);
    };

    const existing = findTargetEl();
    if (existing) {
      revealInScroller(scroller, existing, { topInset, bottomInset: 16 });
      pendingFollowIdRef.current = null;
      return;
    }

    if (!virtuosoRef.current?.scrollToIndex) return;
    pendingFollowIdRef.current = null;
    try {
      virtuosoRef.current.scrollToIndex({ index, align: "center", behavior: "auto" });
    } catch { /* list geometry changed under us */ }
    if (followRafRef.current) cancelAnimationFrame(followRafRef.current);
    let attempts = 0;
    const settle = () => {
      followRafRef.current = 0;
      const mounted = findTargetEl();
      if (mounted) {
        revealInScroller(scroller, mounted, { topInset, bottomInset: 16 });
        return;
      }
      if (++attempts < 4) followRafRef.current = requestAnimationFrame(settle);
    };
    followRafRef.current = requestAnimationFrame(settle);
  }, [selectedArticleId, displayItems, scrollerNode]);

  // Once the first screen is stable, idle-prefetch the first two unread
  // articles from local storage so tapping them skips DB + parsing latency.
  useEffect(() => {
    if (!isToday || !displayItems.length) return undefined;
    const targets = selectPrefetchTargets(displayItems);
    if (!targets.length) return undefined;
    const run = () => {
      for (const target of targets) void prefetchArticleReading(target);
    };
    let idle = null;
    let timer = null;
    if (typeof requestIdleCallback === "function") {
      idle = requestIdleCallback(run, { timeout: 1400 });
    } else {
      timer = setTimeout(run, 500);
    }
    return () => {
      if (idle != null) cancelIdleCallback(idle);
      if (timer) clearTimeout(timer);
    };
  }, [isToday, displayItems]);

  const listErrorText = isToday ? todayError : ($listError || "");
  const holdListBarVisible = filterSheetOpen || moreSheetOpen || markAllConfirmOpen || Boolean(contextArticle) || mergeBusy
    || displayItems.length === 0 || Boolean(listErrorText);
  const holdListBarVisibleRef = useRef(false);
  holdListBarVisibleRef.current = holdListBarVisible;

  useEffect(() => {
    const scroller = listScrollerRef.current;
    if (scroller) scroller.scrollTop = 0;
    setListChromeHidden(sectionRef.current, false);
    scrollMotionRef.current = { last: 0, up: 0, down: 0 };
    updateScrollProgress(progressRef.current, null);
    const frame = requestAnimationFrame(() => {
      updateScrollProgress(progressRef.current, listScrollerRef.current);
    });
    return () => cancelAnimationFrame(frame);
  }, [view, sourceId, effectiveFilter, $todayDay, account]);

  useEffect(() => {
    updateScrollProgress(progressRef.current, listScrollerRef.current);
  }, [displayItems.length, $loading, $loadingMore, todayLoading, mergeViewOn]);

  useEffect(() => {
    if (holdListBarVisible) setListChromeHidden(sectionRef.current, false);
  }, [holdListBarVisible]);

  useEffect(() => {
    const scroller = scrollerNode;
    if (!scroller) return undefined;
    const motion = { last: Math.max(0, scroller.scrollTop), up: 0, down: 0 };
    scrollMotionRef.current = motion;
    const onScroll = () => {
      const section = sectionRef.current;
      if (!section) return;
      const now = Math.max(0, scroller.scrollTop);
      updateScrollProgress(progressRef.current, scroller);
      const delta = now - motion.last;
      motion.last = now;
      if (delta > 0) {
        motion.down += delta;
        motion.up = 0;
      } else if (delta < 0) {
        motion.up -= delta;
        motion.down = 0;
      }
      if (holdListBarVisibleRef.current || now <= 24 || motion.up > 12) {
        setListChromeHidden(section, false);
      } else if (motion.down > 16 && now > 48) {
        setListChromeHidden(section, true);
      }
    };
    updateScrollProgress(progressRef.current, scroller);
    const onResize = () => updateScrollProgress(progressRef.current, scroller);
    scroller.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
      setListChromeHidden(sectionRef.current, false);
    };
  }, [scrollerNode]);

  // At the very bottom, one more upward pull asks before marking the whole
  // scope read. Only travel after reaching the bottom counts, so a normal
  // fling that merely arrives at the end never triggers it.
  useEffect(() => {
    const scroller = scrollerNode;
    if (!scroller) return undefined;
    let tracking = null;
    const isAtBottom = () => scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 8;
    const thresholdPx = () => resolveGestureTuning(settingsState.get()).bottomPullMarkAllPx();
    const onTouchStart = (event) => {
      if (event.touches.length !== 1) {
        tracking = null;
        return;
      }
      const touch = event.changedTouches[0];
      if (!touch) return;
      if (!isAtBottom()) bottomMarkLatchRef.current = null;
      tracking = { id: touch.identifier, lastY: touch.clientY, postBottomUp: 0 };
    };
    const onTouchMove = (event) => {
      if (!tracking || event.touches.length !== 1) {
        tracking = null;
        return;
      }
      const touch = [...event.changedTouches].find((item) => item.identifier === tracking.id);
      if (!touch) return;
      const dy = tracking.lastY - touch.clientY;
      tracking.lastY = touch.clientY;
      if (dy > 0 && isAtBottom()) tracking.postBottomUp += dy;
    };
    const onTouchEnd = (event) => {
      const current = tracking;
      tracking = null;
      if (!current) return;
      const touch = [...event.changedTouches].find((item) => item.identifier === current.id);
      if (!touch) return;
      const dy = current.lastY - touch.clientY;
      if (dy > 0 && isAtBottom()) current.postBottomUp += dy;
      if (current.postBottomUp <= thresholdPx()) return;
      const state = bottomMarkStateRef.current;
      if (markAllConfirmOpenRef.current || !state.eligible || state.count <= 0) return;
      if (bottomMarkLatchRef.current === state.latchKey) return;
      bottomMarkLatchRef.current = state.latchKey;
      setMarkAllConfirmOpen(true);
    };
    const onTouchCancel = () => {
      tracking = null;
    };
    scroller.addEventListener("touchstart", onTouchStart, { passive: true });
    scroller.addEventListener("touchmove", onTouchMove, { passive: true });
    scroller.addEventListener("touchend", onTouchEnd, { passive: true });
    scroller.addEventListener("touchcancel", onTouchCancel, { passive: true });
    return () => {
      scroller.removeEventListener("touchstart", onTouchStart);
      scroller.removeEventListener("touchmove", onTouchMove);
      scroller.removeEventListener("touchend", onTouchEnd);
      scroller.removeEventListener("touchcancel", onTouchCancel);
    };
  }, [scrollerNode]);

  const flatReadingOrder = useMemo(
    () => (isToday ? (todayProjection?.reading || []) : $filteredArticles),
    [isToday, todayProjection, $filteredArticles],
  );

  // Publish reading order to ReaderView and todayOrder store
  useEffect(() => {
    if (isToday) {
      todayOrder.set(flatReadingOrder);
    } else {
      todayOrder.set(null);
    }
    onArticlesChange?.(flatReadingOrder);
  }, [isToday, flatReadingOrder, onArticlesChange]);

  useEffect(() => () => { todayOrder.set(null); }, []);

  // Resolve current feed / category metadata
  const currentFeed = useMemo(
    () => (view === "feed" ? $feeds.find((f) => Number(f.id) === Number(route?.feedId)) || null : null),
    [view, $feeds, route?.feedId],
  );
  const currentCategory = useMemo(
    () => (view === "category" ? $categories.find((c) => Number(c.id) === Number(route?.categoryId)) || null : null),
    [view, $categories, route?.categoryId],
  );
  // Scope title & edition header line
  const scopeTitle = useMemo(() => {
    if (view === "today") {
      if (effectiveFilter === "unread") return "今日未读";
      if (effectiveFilter === "starred") return "今日收藏";
      return "今日全部";
    }
    if (view === "starred") return "我的收藏";
    if (view === "feed") return currentFeed?.title || "订阅源";
    if (view === "category") return currentCategory?.title || "分类";
    if (effectiveFilter === "unread") return "全部未读";
    if (effectiveFilter === "starred") return "我的收藏";
    return "全部文章";
  }, [view, effectiveFilter, currentFeed, currentCategory]);

  const todayUnreadCount = useMemo(
    () => effectiveTodayRows.reduce((acc, row) => acc + (row.status !== "read" ? 1 : 0), 0),
    [effectiveTodayRows],
  );

  const scopeUnreadCount = isToday
    ? todayUnreadCount
    : flatReadingOrder.reduce((acc, row) => acc + (row?.status !== "read" ? 1 : 0), 0);
  bottomMarkStateRef.current = {
    eligible: effectiveFilter !== "starred"
      && selectedArticleId == null
      && !($loadingMore)
      && (isToday || !$hasMore),
    count: scopeUnreadCount,
    latchKey: `${view}|${sourceId ?? ""}|${effectiveFilter}`,
  };

  // Release the pull-up latch whenever its trigger is no longer current:
  // closing the sheet (cancel/confirm/Escape/drag) allows an immediate retry
  // at the bottom, and a scope or unread-count change makes stale latches
  // invalid. A still-open sheet and the same in-flight gesture stay guarded.
  useEffect(() => {
    if (!markAllConfirmOpen) bottomMarkLatchRef.current = null;
  }, [markAllConfirmOpen]);
  useEffect(() => {
    bottomMarkLatchRef.current = null;
  }, [view, sourceId, effectiveFilter, scopeUnreadCount]);

  const editionLeft = useMemo(() => (isToday ? formatEditionDate() : ""), [isToday]);

  // The date row stays one short line; the merge state is the only text
  // that remains on the right. Counts now live next to the scope title.
  const editionRight = useMemo(
    () => (isToday && canShowMerged ? "合并视图" : ""),
    [isToday, canShowMerged],
  );

  const scopeCount = useMemo(() => {
    let count;
    let unit;
    if (isToday) {
      count = effectiveFilter === "starred" || effectiveFilter === "all"
        ? todayRows.length
        : todayUnreadCount;
    } else {
      count = Number.isFinite($queryTotal) ? $queryTotal : $filteredArticles.length;
    }
    unit = "篇";
    return { count, unit, label: `${count} ${unit}` };
  }, [
    isToday,
    effectiveFilter,
    todayRows.length,
    todayUnreadCount,
    $queryTotal,
    $filteredArticles.length,
  ]);

  // ── Actions ──
  const handleLoadMore = useCallback(() => {
    if (isToday || !$hasMore || $loading || $loadingMore) return;
    loadingMore.set(true);
    void loadArticles(sourceId, sourceType, $currentPage + 1, true)
      .catch(() => {})
      .finally(() => loadingMore.set(false));
  }, [isToday, $hasMore, $loading, $loadingMore, sourceId, sourceType, $currentPage]);

  const handleOpenArticle = useCallback((article) => {
    nav.openArticle(article);
  }, [nav]);

  function startMerge(rows, cache) {
    const state = mergeState.get();
    if (state.busy) return;
    // A manual retry clears the previous provider block before checking readiness.
    if (state.reason) {
      mergeState.set({});
    }
    const unavailableReason = unavailable.get();
    if (unavailableReason === "configure") {
      toast.info("请先配置 AI 模型");
      nav.openSettings("ai");
      return;
    }
    if (unavailableReason === "offline") {
      toast.error("当前离线，请联网后再使用 AI 合并。");
      return;
    }
    if (rows.length < 2) {
      toast.info("今日未读文章不足 2 篇，无需合并。");
      return;
    }
    void runMerge({ rows, cache });
  }

  function handleForceRerunMerge() {
    const fresh = emptyMerge();
    startMerge(mergeCandidates(todayRows, fresh), fresh);
  }

  function handleTriggerMerge() {
    const candidates = mergeCandidates(todayRows, validTodayMerge);
    if (!hasMergeGroups) {
      startMerge(candidates, validTodayMerge);
      return;
    }
    // mergeCandidates excludes detached articles, but includes grouped ones.
    // Keep existing groups intact when there is a new batch to compare.
    const grouped = new Set(validTodayMerge.groups.flatMap((group) => group.members));
    const remaining = candidates.filter((row) => !grouped.has(row.id));
    if (remaining.length >= 2) startMerge(remaining, validTodayMerge);
    else handleForceRerunMerge();
  }

  const handleToggleGroupExpand = useCallback((key) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const mergedKeys = useRef(new Set());
  useLayoutEffect(() => {
    mergedKeys.current = new Set(validTodayMerge.groups.map(groupKey));
  }, [validTodayMerge.groups]);
  const handleMarkGroupRead = useCallback(async (folder) => {
    const { key } = folder;
    const ids = folder.members.filter((m) => m.status !== "read").map((m) => m.id);
    if (!ids.length || groupLocks.current.has(key)) return;
    groupLocks.current.add(key);
    const session = sessionRef.current;
    const current = () => sessionRef.current === session && mergedKeys.current.has(key);
    setPendingGroups((prev) => new Map(prev).set(key, ids));
    try {
      const count = await markArticlesAsRead(ids, current);
      if (current() && count > 0) {
        lightHaptic();
        toast.success(`已将 ${count} 篇标为已读`);
      }
    } catch (err) {
      if (current() && err?.code !== "ACCOUNT_CHANGED") {
        toast.error(err?.message || "标记已读失败，请重试。");
      }
    } finally {
      if (sessionRef.current === session) {
        // Batches commit independently. Keep each acknowledged row pinned,
        // release provisional rows without touching concurrent reader pins.
        retain(ids.filter((id) => getAcknowledgedArticleState(id)?.status === "read"));
        groupLocks.current.delete(key);
        setPendingGroups((prev) => {
          const next = new Map(prev);
          next.delete(key);
          return next;
        });
      }
    }
  }, [retain]);

  const handleSplitGroup = useCallback((key) => {
    const nextCache = detachGroup(validTodayMerge, key);
    setMergeCache(nextCache);
    setExpandedGroups((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
    if (nextCache.groups.length === 0) setMergeViewOn(false);
    if (account) {
      void persistMerge(account, $todayDay, nextCache, () => true).catch(() => {});
    }
  }, [validTodayMerge, account, $todayDay]);

  const handleMarkScopeRead = useCallback(async () => {
    // The backend has no starred-only mark-all scope.
    if (effectiveFilter === "starred") return;
    if (isToday) {
      const unreadIds = effectiveTodayRows.filter((r) => r.status !== "read").map((r) => r.id);
      if (!unreadIds.length) {
        toast.info("今日已没有未读文章");
        return;
      }
      try {
        const count = await markArticlesAsRead(unreadIds);
        if (count > 0) toast.success(`已将 ${count} 篇今日文章标为已读`);
      } catch (err) {
        if (err?.code !== "ACCOUNT_CHANGED") {
          toast.error(err?.message || "标记已读失败，请重试。");
        }
      }
      return;
    }
    if (view === "feed" && sourceId) {
      await handleMarkAllRead("feed", sourceId);
    } else if (view === "category" && sourceId) {
      await handleMarkAllRead("category", sourceId);
    } else {
      await handleMarkAllRead("all");
    }
  }, [isToday, effectiveTodayRows, view, sourceId, effectiveFilter]);

  const handleMarkBelowContext = useCallback(async (article) => {
    if (!article) return;
    if (isToday) {
      const index = flatReadingOrder.findIndex((item) => item.id === article.id);
      if (index < 0) return;
      const ids = flatReadingOrder
        .slice(index)
        .filter((item) => item.status !== "read")
        .map((item) => item.id);
      if (!ids.length) return;
      try {
        const count = await markArticlesAsRead(ids);
        if (count > 0) toast.success(`已将下方 ${count} 篇标为已读`);
      } catch (err) {
        if (err?.code !== "ACCOUNT_CHANGED") {
          toast.error(err?.message || "标记已读失败，请重试。");
        }
      }
      return;
    }
    await handleMarkBelowAsRead(article.id);
  }, [isToday, flatReadingOrder]);

  const handleSelectFilter = useCallback((nextFilter) => {
    filter.set(nextFilter);
    if (view === "starred" && nextFilter !== "starred") {
      nav.goAll();
    }
    setFilterSheetOpen(false);
  }, [view, nav]);


  const handleManualSync = useCallback(() => {
    if ($isSyncing) return;
    void forceSync().catch(() => {});
  }, [$isSyncing]);

  const virtuosoContext = useMemo(() => ({
    editionLeft,
    editionRight,
    resumeArticle: visibleResumeArticle,
    resumeClosing,
    setResumeCard,
    onOpenResume: () => {
      if (visibleResumeArticle) nav.openArticle(visibleResumeArticle);
    },
    onDismissResume: () => dismissResume(true),
    listErrorText: isToday ? todayError : ($listError || ""),
    onRetryList: () => setReloadNonce((n) => n + 1),
    isLoading: isToday ? todayLoading : $loading,
    isLoadingMore: !isToday && $loadingMore,
    isEmpty: displayItems.length === 0,
    isToday,
    effectiveFilter,
    canLoadMore: !isToday && $hasMore,
    hasUnreadToClear: isToday && todayUnreadCount > 0,
    markAllHint: bottomMarkStateRef.current.eligible && scopeUnreadCount > 0,
    scopeTitle,
    onLoadMore: handleLoadMore,
    onShowAll: () => handleSelectFilter("all"),
    onSyncNow: handleManualSync,
    onMarkAllRead: handleMarkScopeRead,
  }), [
    editionLeft,
    editionRight,
    visibleResumeArticle,
    resumeClosing,
    setResumeCard,
    dismissResume,
    nav,
    isToday,
    todayError,
    $listError,
    todayLoading,
    $loading,
    $loadingMore,
    displayItems.length,
    effectiveFilter,
    $hasMore,
    scopeTitle,
    todayUnreadCount,
    scopeUnreadCount,
    handleLoadMore,
    handleSelectFilter,
    handleManualSync,
    handleMarkScopeRead,
  ]);

  const roundIcon = $settings.feedIconShape === "circle";
  const showFavicon = $settings.showFavicon !== false;
  const useGrayIcon = Boolean($settings.useGrayIcon);
  const cardImageSize = $settings.cardImageSize || "large";
  const listFontScale = $settings.listFontScale || 1;

  return (
    <section
      ref={sectionRef}
      className={`nf-pane-list${isCardMode ? " cardMode" : ""}`}
      aria-label={scopeTitle}
    >
      <header className="v2Bar" ref={barRef}>
        <button
          type="button"
          className="glassOrb"
          aria-label="订阅侧栏"
          onClick={nav.openDrawer}
        >
          <PanelLeft size={20} />
        </button>

        <button
          type="button"
          className="scopeTitle"
          onClick={() => setFilterSheetOpen(true)}
        >
          <span>{isToday && narrowScope ? "今日" : scopeTitle}</span>
          <span className="scopeCount" title={scopeCount.label}>
            <span className="scopeCountValue">{scopeCount.count}</span>
            <span className="scopeCountUnit">{scopeCount.unit}</span>
          </span>
          <ChevronDown size={16} strokeWidth={2.5} />
        </button>

        <span className="flexSpacer" />

        <div className="glassPill">
          {showMergeAction && $mergeState.busy && <span className="ai-rim-ring" aria-hidden="true" />}
          {showMergeAction ? (
            <>
              <MergeAction
                busy={$mergeState.busy}
                reason={$mergeState.reason}
                onStart={handleTriggerMerge}
              />
              <i className="pillSep" aria-hidden="true" />
              <button
                type="button"
                className="pillBtn iconOnly"
                aria-label="列表更多"
                onClick={() => setMoreSheetOpen(true)}
              >
                <Ellipsis size={20} />
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="pillBtn iconOnly"
                aria-label="搜索"
                onClick={nav.goSearch}
              >
                <Search size={18} />
              </button>
              <i className="pillSep" aria-hidden="true" />
              <button
                type="button"
                className="pillBtn iconOnly"
                aria-label="列表更多"
                onClick={() => setMoreSheetOpen(true)}
              >
                <Ellipsis size={20} />
              </button>
            </>
          )}
        </div>
      </header>

      <div className="v2ListBody">
        <Virtuoso
          ref={virtuosoRef}
          scrollerRef={setListScroller}
          style={{ height: "100%", width: "100%" }}
          data={displayItems}
          context={virtuosoContext}
          components={VIRTUOSO_COMPONENTS}
          overscan={320}
          increaseViewportBy={viewportPadding}
          endReached={handleLoadMore}
          computeItemKey={(index, item) => (item?.members ? item.key : `art-${item?.id ?? index}`)}
          itemContent={(_, item) => {
            if (item?.members) {
              return (
                <MergedGroupCard
                  reveal={reveal}
                  folder={item}
                  asCard={isCardMode}
                  marking={pendingGroups.has(item.key)}
                  feedTitles={$feedTitles}
                  selectedId={selectedArticleId}
                  cardImageSize={cardImageSize}
                  showFavicon={showFavicon}
                  roundIcon={roundIcon}
                  useGrayIcon={useGrayIcon}
                  sortField={$settings.sortField}
                  listFontScale={listFontScale}
                  observeRead={observeRead}
                  mergeSettled={mergeSettled}
                  onToggleExpand={handleToggleGroupExpand}
                  onMarkGroupRead={handleMarkGroupRead}
                  onSplitGroup={handleSplitGroup}
                  onOpenArticle={handleOpenArticle}
                  onContextArticle={setContextArticle}
                />
              );
            }
            return (
              <div ref={reveal} data-row-key={item.id} className="v2RowWrap">
                <ArticleRow
                  article={item}
                  feedTitle={$feedTitles.get(item.feedId) || ""}
                  asCard={isCardMode}
                  selected={selectedArticleId === item.id}
                  cardImageSize={cardImageSize}
                  showFavicon={showFavicon}
                  roundIcon={roundIcon}
                  useGrayIcon={useGrayIcon}
                  sortField={$settings.sortField}
                  listFontScale={listFontScale}
                  onOpen={handleOpenArticle}
                  onContext={setContextArticle}
                  observeRead={observeRead}
                />
              </div>
            );
          }}
        />
      </div>

      <div ref={progressRef} className="readerProgress listProgress" aria-hidden="true" />

      <Sheet
        open={markAllConfirmOpen}
        onClose={() => setMarkAllConfirmOpen(false)}
        title="全部标为已读"
        glass
      >
        <p style={{ color: "var(--muted)", margin: "0 0 14px", lineHeight: 1.65 }}>
          已到底。当前范围还有未读文章{scopeUnreadCount > 0 ? `（已加载 ${scopeUnreadCount} 篇）` : ""}，确认后将全部标为已读。
        </p>
        <div className="markAllActions">
          <button type="button" className="v2SecondaryBtn" onClick={() => setMarkAllConfirmOpen(false)}>
            <span>取消</span>
          </button>
          <button
            type="button"
            className="v2PrimaryBtn"
            onClick={() => {
              setMarkAllConfirmOpen(false);
              void handleMarkScopeRead();
            }}
          >
            <CheckCheck size={18} />
            <span>全部标为已读</span>
          </button>
        </div>
      </Sheet>

      {/* Filter & View Sheet */}
      <Sheet
        open={filterSheetOpen}
        onClose={() => setFilterSheetOpen(false)}
        title="显示与视图"
        glass
      >
        <div className="v2Seg" role="tablist" aria-label="文章筛选">
          {[
            { id: "unread", label: "未读" },
            { id: "all", label: "全部" },
            { id: "starred", label: "收藏" },
          ].map((opt) => (
            <button
              key={opt.id}
              type="button"
              role="tab"
              aria-selected={effectiveFilter === opt.id}
              className={effectiveFilter === opt.id ? "on" : undefined}
              onClick={() => handleSelectFilter(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="v2SecLabel">排序方式</div>
        <div className="v2Group">
          <button
            type="button"
            className="v2Row"
            onClick={() => {
              void updateSettings({ sortDirection: "desc" });
              setFilterSheetOpen(false);
            }}
          >
            <span>最新优先</span>
            {$settings.sortDirection !== "asc" && <Check size={17} className="rowCheck" />}
          </button>
          <button
            type="button"
            className="v2Row"
            onClick={() => {
              void updateSettings({ sortDirection: "asc" });
              setFilterSheetOpen(false);
            }}
          >
            <span>最早优先</span>
            {$settings.sortDirection === "asc" && <Check size={17} className="rowCheck" />}
          </button>
        </div>

        <div className="v2SecLabel">列表样式</div>
        <div className="v2Group">
          <button
            type="button"
            className="v2Row"
            onClick={() => {
              void updateSettings({ articleListStyle: "cards" });
              setFilterSheetOpen(false);
            }}
          >
            <LayoutGrid size={18} />
            <span>独立卡片</span>
            {isCardMode && <Check size={17} className="rowCheck" />}
          </button>
          <button
            type="button"
            className="v2Row"
            onClick={() => {
              void updateSettings({ articleListStyle: "lines" });
              setFilterSheetOpen(false);
            }}
          >
            <LayoutList size={18} />
            <span>连续列表</span>
            {!isCardMode && <Check size={17} className="rowCheck" />}
          </button>
        </div>

        <div className="v2SecLabel">图片预览</div>
        <div className="v2Seg" role="tablist" aria-label="图片预览尺寸">
          {[
            { id: "large", label: "大图" },
            { id: "small", label: "小图" },
            { id: "none", label: "隐藏" },
          ].map((opt) => (
            <button
              key={opt.id}
              type="button"
              role="tab"
              aria-selected={cardImageSize === opt.id}
              className={cardImageSize === opt.id ? "on" : undefined}
              onClick={() => void updateSettings({ cardImageSize: opt.id })}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </Sheet>

      {/* List More Sheet */}
      <Sheet
        open={moreSheetOpen}
        onClose={() => setMoreSheetOpen(false)}
        title={scopeTitle}
        glass
      >
        <div className="v2Group">
          <button
            type="button"
            className="v2Row"
            onClick={() => {
              setMoreSheetOpen(false);
              nav.goSearch();
            }}
          >
            <Search size={18} />
            <span>搜索</span>
          </button>

          {effectiveFilter !== "starred" && (
            <button
              type="button"
              className="v2Row"
              onClick={() => {
                setMoreSheetOpen(false);
                void handleMarkScopeRead();
              }}
            >
              <CheckCheck size={18} />
              <span>全部标为已读</span>
            </button>
          )}

          <button
            type="button"
            className="v2Row"
            disabled={$isSyncing}
            onClick={() => {
              setMoreSheetOpen(false);
              handleManualSync();
            }}
          >
            <RefreshCw size={18} />
            <span>{$isSyncing ? "正在同步…" : "立即同步"}</span>
          </button>

          {hasMergeGroups && (
            <button
              type="button"
              className="v2Row"
              onClick={() => {
                setMoreSheetOpen(false);
                setMergeViewOn((prev) => !prev);
              }}
            >
              {canShowMerged ? <List size={18} /> : <Layers2 size={18} />}
              <span>{canShowMerged ? "查看原列表" : "查看合并视图"}</span>
            </button>
          )}

          <button
            type="button"
            className="v2Row"
            onClick={() => {
              setMoreSheetOpen(false);
              nav.openSettings();
            }}
          >
            <Settings size={18} />
            <span>外观与阅读设置</span>
          </button>
        </div>

        {view === "feed" && currentFeed && (
          <div className="v2Group">
            <button
              type="button"
              className="v2Row"
              onClick={() => {
                setMoreSheetOpen(false);
                nav.openModal("editFeed", currentFeed);
              }}
            >
              <SquarePen size={18} />
              <span>编辑订阅</span>
            </button>
            <button
              type="button"
              className="v2Row"
              onClick={() => {
                setMoreSheetOpen(false);
                nav.openModal("titleFilter", currentFeed);
              }}
            >
              <ListFilter size={18} />
              <span>标题过滤</span>
            </button>
            <button
              type="button"
              className="v2Row danger"
              onClick={() => {
                setMoreSheetOpen(false);
                nav.openModal("unsubscribe", currentFeed);
              }}
            >
              <Trash2 size={18} />
              <span>取消订阅</span>
            </button>
          </div>
        )}

        {view === "category" && currentCategory && (
          <div className="v2Group">
            <button
              type="button"
              className="v2Row"
              onClick={() => {
                setMoreSheetOpen(false);
                nav.openModal("renameCategory", currentCategory);
              }}
            >
              <SquarePen size={18} />
              <span>重命名分类</span>
            </button>
            <button
              type="button"
              className="v2Row"
              onClick={async () => {
                setMoreSheetOpen(false);
                try {
                  await minifluxAPI.refreshCategory(currentCategory.id);
                  toast.success("已开始刷新该分类的订阅源");
                  await forceSync().catch(() => {});
                } catch (err) {
                  toast.error(err?.response?.data?.error_message || err?.message || "刷新分类失败");
                }
              }}
            >
              <RefreshCw size={18} />
              <span>刷新分类</span>
            </button>
            <button
              type="button"
              className="v2Row danger"
              onClick={() => {
                setMoreSheetOpen(false);
                nav.openModal("deleteCategory", currentCategory);
              }}
            >
              <Trash2 size={18} />
              <span>删除分类</span>
            </button>
          </div>
        )}
      </Sheet>

      {/* Article Context Sheet */}
      <Sheet
        open={Boolean(contextArticle)}
        onClose={() => setContextArticle(null)}
        title="文章操作"
        glass
      >
        {contextArticle && (
          <>
            <div
              className="v2SecLabel"
              style={{
                color: "var(--second)",
                lineHeight: 1.4,
                display: "-webkit-box",
                WebkitLineClamp: 2,
                WebkitBoxOrient: "vertical",
                overflow: "hidden",
              }}
            >
              {contextArticle.titleText || contextArticle.title}
            </div>
            <div className="v2Group">
              <button
                type="button"
                className="v2Row"
                onClick={() => {
                  const target = contextArticle;
                  setContextArticle(null);
                  nav.openArticle(target);
                }}
              >
                <BookOpen size={18} />
                <span>打开文章</span>
              </button>

              <button
                type="button"
                className="v2Row"
                onClick={() => {
                  const target = contextArticle;
                  setContextArticle(null);
                  void handleToggleStar(target);
                }}
              >
                <Star
                  size={18}
                  fill={contextArticle.starred ? "currentColor" : "none"}
                  style={contextArticle.starred ? { color: "var(--gold)" } : undefined}
                />
                <span>{contextArticle.starred ? "取消收藏" : "收藏"}</span>
              </button>

              <button
                type="button"
                className="v2Row"
                onClick={() => {
                  const target = contextArticle;
                  const nextStatus = target.status === "read" ? "unread" : "read";
                  setContextArticle(null);
                  void handleMarkStatus(target, nextStatus);
                }}
              >
                {contextArticle.status === "read" ? <Circle size={18} /> : <CircleCheck size={18} />}
                <span>{contextArticle.status === "read" ? "标为未读" : "标为已读"}</span>
              </button>

              <button
                type="button"
                className="v2Row"
                onClick={() => {
                  const target = contextArticle;
                  setContextArticle(null);
                  void handleMarkBelowContext(target);
                }}
              >
                <ArrowDownToLine size={18} />
                <span>下方标为已读</span>
              </button>

              <button
                type="button"
                className="v2Row"
                onClick={() => {
                  const target = contextArticle;
                  setContextArticle(null);
                  const text = [target.titleText || target.title, target.url].filter(Boolean).join("\n");
                  if (text) void shareText(text);
                }}
              >
                <Share2 size={18} />
                <span>分享</span>
              </button>
            </div>
          </>
        )}
      </Sheet>
    </section>
  );
}
