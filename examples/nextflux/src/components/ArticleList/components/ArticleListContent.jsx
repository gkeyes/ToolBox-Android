import { selectSettings } from "@/lib/selectSettings.mjs";
import { openListArticle } from "@/lib/hashRoute.mjs";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import ArticleCard from "./ArticleCard";
import { BacklogProgress, BacklogToolbar, TodayGroup, TodayToolbar } from "./TodayControls.jsx";
import { backlogStreaming } from "@/toolbox/backlog/view.js";
import ResumeReading from "./ResumeReading.jsx";
import { useLocation, useNavigate, useParams } from "react-router";
import {
  filter,
  hasMore,
  currentPage,
  loadingMore,
  loading,
  getArticleQueryGeneration,
  queryTotal,
  unreadRebuild,
  filteredArticles,
} from "@/stores/articlesStore.js";
import { useStore } from "@nanostores/react";
import { Virtuoso } from "react-virtuoso";
import { useIsSinglePane } from "@/hooks/use-reader-layout.js";
import { Button } from "@heroui/react";
import {
  Loader2,
} from "lucide-react";
import {
  MarkAllReadIcon as CheckCheck,
  EmptyIcon as Inbox,
} from "@/components/ui/icons.jsx";
import { handleMarkAllRead, handleMarkRead } from "@/handlers/articleHandlers";
import { feedTitleIndex } from "@/stores/feedsStore.js";
import { createReadObserver } from "@/lib/readObserver.mjs";
import { dayField } from "@/lib/format.js";
import { isSyncing } from "@/stores/syncStore.js";
import { useTranslation } from "react-i18next";
import { loadArticles } from "@/stores/articlesStore";
import { effectivePerformanceMode, settingsState } from "@/stores/settingsStore.js";
import { cn } from "@/lib/utils.js";
import { createArticleRequestGate } from "@/lib/articleReadingState.js";
import { toast } from "sonner";
import { claimStagger, STAGGER_LIMIT } from "@/design/motion.js";

const viewSettings = selectSettings(settingsState, ["reduceMotion", "sortField"]);

// The large title collapses into the top bar once it has scrolled under it.
const COLLAPSE_AT = 40;
// Items mounted within this window after the first load take part in the
// once-per-process stagger; later virtualised mounts appear immediately.
const STAGGER_WINDOW_MS = 600;

// Local calendar day of an article, for day headers between list items.
const dayKey = (value) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
};
function dayLabel(value, t, language, todayStart) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diff = Math.round((todayStart - start) / 86400000);
  if (diff === 0) return t("settings.appearance.today");
  if (diff === 1) return t("settings.appearance.yesterday");
  return date.toLocaleDateString(language || undefined, {
    month: "long", day: "numeric", weekday: "short",
    ...(date.getFullYear() !== new Date(todayStart).getFullYear() ? { year: "numeric" } : {}),
  });
}

// Virtuoso calls itemContent for every mounted row when data changes. Do
// calendar work inside the memoized row; neighbours matter only by date.
const ArticleItem = memo(({ article, index, staggerUntil, active, onOpen, feedTitle, observeRead,
  previousDate, date, nextDate, last, todayStart, t, language, folder, child }) => {
  const key = dayKey(date);
  const startsDay = index === 0 || dayKey(previousDate) !== key;
  const dayEnd = last || dayKey(nextDate) !== key;
  const day = useMemo(() => startsDay ? dayLabel(date, t, language, todayStart) : "",
    [startsDay, date, t, language, todayStart]);
  const [stagger] = useState(() => index < STAGGER_LIMIT && performance.now() < staggerUntil);
  return (
    <div
      className={cn("article-list-item", day && "has-day", dayEnd && "day-end", stagger && "ds-stagger-item")}
      data-backlog-folder={folder ? article.key : undefined}
      data-backlog-child={child || undefined}
      style={stagger ? { animationDelay: `calc(var(--ds-stagger-step) * ${index})` } : undefined}
    >
      {day && <div className="article-day" role="heading" aria-level={2}><span>{day}</span></div>}
      {folder ? <TodayGroup today={folder} group={article} /> :
        <ArticleCard article={article} active={active} onOpen={onOpen} feedTitle={feedTitle} observeRead={observeRead} />}
    </div>
  );
});
ArticleItem.displayName = "ArticleItem";

const ListHeader = ({ context: { today, backlog, loading, live } }) => (
  <>
    <div className="vlist-header" aria-hidden="true" />
    {today ? !loading && <TodayToolbar today={today} /> : <ResumeReading />}
    {live && <BacklogProgress inList />}
    {!loading && (backlog?.count > 0 || backlog?.original) && <BacklogToolbar backlog={backlog} />}
  </>
);
// While a source loads, the same list stays mounted and shows the spinner in
// place of its rows: unmounting it on every tab switch cost a full rebuild.
const ListEmpty = ({ context: { t, loading: isLoading } }) => isLoading ? (
  <div className="flex justify-center pt-6" role="progressbar" aria-label={t("common.loading")}>
    <span className="ds-spinner" />
  </div>
) : (
  <div className="ds-empty article-list-empty">
    <span className="ds-empty-icon"><Inbox /></span>
    <p className="ds-empty-title">{t("articleList.emptyListTitle")}</p>
    <p className="ds-empty-text">{t("articleList.emptyListText")}</p>
  </div>
);
// No rows, no footer: an empty 96px footer drew at the top and was pushed down
// when the rows arrived.
const ListFooter = ({ context: { today, feedId, categoryId, $filter, $isSyncing, $loadingMore, t, count } }) => count > 0 && (
  <div className="vlist-footer h-24 pt-3 px-4" data-today={today ? "true" : undefined}>
    {(
      <Button
        size="md"
        variant="secondary"
        isDisabled={$filter === "starred" || Boolean(today && (!today.unread || today.saving || $isSyncing))}
        fullWidth
        onPress={() => {
          if (today) today.onReadAll();
          else if (feedId) handleMarkAllRead("feed", feedId);
          else if (categoryId) handleMarkAllRead("category", categoryId);
          else handleMarkAllRead();
        }}
      >
        {$isSyncing || $loadingMore ? <Loader2 className="size-4 animate-spin" /> : <CheckCheck className="size-4" />}
        {today ? t("today.readAll", { count: today.unread }) : t("articleList.markAllRead")}
      </Button>
    )}
  </div>
);
const listComponents = { Header: ListHeader, Footer: ListFooter, EmptyPlaceholder: ListEmpty };
const EMPTY = [];
const computeArticleKey = (_index, article) => article.id ?? article.key;
const anchorId = row => row.id ?? row.members[0].id;
// An expanded story is one chronological block. The cards still display their
// own publication times; only the day separators follow the first member.
const sectionDate = (row, backlog, field) => {
  const folder = backlog?.children.has(row?.id) ? backlog.grouped.get(row.id) : row;
  return (folder?.members?.[0] ?? row)?.[field];
};

// Marks the list data-narrow when a card's content would be 10rem or less
// (the list less about 64px of row and card padding), so ios27.css can stack
// the meta row at large text. A size container on the list did the same in
// CSS but made every list layout 40-100% slower (recheck-127 P3-3); this
// reads the width only when it changes.
function useNarrowCards(today) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver !== "function") return undefined;
    // A hidden 10rem probe follows the text size, which changes no width.
    const probe = document.createElement("span");
    probe.setAttribute("aria-hidden", "true");
    probe.style.cssText = "position:absolute;visibility:hidden;pointer-events:none;inline-size:10rem;block-size:0;inset-block-start:0;inset-inline-start:0";
    element.append(probe);
    const apply = () => {
      const narrow = element.clientWidth <= probe.offsetWidth + 64;
      if ((element.dataset.narrow === "true") !== narrow) element.dataset.narrow = narrow ? "true" : "false";
      if (today) element.dataset.todayWide = String(element.clientWidth >= probe.offsetWidth * 2.25);
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(element);
    observer.observe(probe);
    return () => { observer.disconnect(); probe.remove(); };
  }, [today]);
  return ref;
}

export default function ArticleListContent({
  articles,
  today,
  backlog,
  setVisibleRange,
  virtuosoRef,
  onCollapsedChange,
}) {
  const { t, i18n } = useTranslation();
  const { feedId, categoryId, articleId } = useParams();
  const navigate = useNavigate();
  const resuming = Boolean(useLocation().state?.resumeReading);
  const activeId = parseInt(articleId);
  const $filter = useStore(filter);
  const $isSyncing = useStore(isSyncing);
  const perfMode = useStore(effectivePerformanceMode);
  const isSinglePane = useIsSinglePane();
  // Only the split pane scrolls its list to follow the reader.
  const index = useMemo(() => {
    if (isSinglePane || resuming || Number.isNaN(activeId)) return -1;
    return articles.findIndex(article => article.id === activeId ||
      (!article.expanded && article.members?.some(member => member.id === activeId)));
  }, [articles, activeId, isSinglePane, resuming]);
  const $loading = useStore(loading);
  const $loadingMore = useStore(loadingMore);
  const { reduceMotion, sortField } = useStore(viewSettings);
  const feedTitles = useStore(feedTitleIndex);
  const dateField = dayField(sortField);
  const navigateRef = useRef(navigate);
  useLayoutEffect(() => {
    navigateRef.current = navigate;
  }, [navigate]);
  // Stable for the list's lifetime so memoised rows never re-render for it.
  const openArticle = useCallback((article) => {
    openListArticle(navigateRef.current, article);
  }, []);
  const pageRequests = useRef(null);
  const listScroller = useRef(null);
  const readObserver = useRef(null);
  const onToday = Boolean(today);
  const streaming = useStore(backlogStreaming);
  const live = streaming && !onToday && !feedId && !categoryId && $filter === "unread" && !$loading;
  const guarded = onToday || Boolean(backlog) || live;
  const readPolicy = useRef(null);
  const lastGesture = useRef(-Infinity);
  const observation = today?.observation ?? backlog?.observation;
  useLayoutEffect(() => {
    readPolicy.current = { guarded, backlog, covered: (backlog || live) && isSinglePane && !!articleId };
  });
  // Expanding, merging and restoring the virtual viewport can all move a
  // previously visible card through the top without a reading gesture.
  useLayoutEffect(() => {
    lastGesture.current = -Infinity;
    readObserver.current?.reset();
  }, [observation, guarded && isSinglePane, live]);
  if (!readObserver.current) {
    readObserver.current = createReadObserver({
      getRoot: () => listScroller.current ?? document.querySelector(".v-list"),
      onRead: (article) => {
        const policy = readPolicy.current;
        if (policy.covered || (policy.guarded && performance.now() - lastGesture.current >= 1500)) return;
        const view = policy.backlog;
        if (view && (!view.current() || !view.reading.some(row => row.id === article.id))) return;
        void handleMarkRead(article);
      },
    });
  }
  // Re-observe unchanged mounted cards after a reset; otherwise the browser
  // won't report that a card stayed visible while the layout changed.
  const observeRead = useCallback((element, article) => readObserver.current.observe(element, article),
    [observation, guarded && isSinglePane, live]);
  useEffect(() => () => readObserver.current?.dispose(), []);
  if (!pageRequests.current) pageRequests.current = createArticleRequestGate();
  const collapsedRef = useRef(false);
  const staggerUntil = useRef(0);
  const reportCollapsed = useCallback((value) => {
    if (collapsedRef.current === value) return;
    collapsedRef.current = value;
    onCollapsedChange?.(value);
  }, [onCollapsedChange]);
  const chromeAnchor = useRef(0);
  const scrollFrame = useRef(0);
  // Once per frame, not per scroll event: reading scrollTop between events
  // forced a layout each time while the list was still rendering rows.
  const handleScroll = useCallback(() => {
    if (scrollFrame.current) return;
    scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = 0;
      applyScrollRef.current();
    });
  }, []);
  useEffect(() => () => cancelAnimationFrame(scrollFrame.current), []);
  const applyScroll = useCallback(() => {
    const scroller = listScroller.current;
    const top = scroller?.scrollTop ?? 0;
    reportCollapsed(top > COLLAPSE_AT);
    // Immersive list: reading down tucks the header away; a short scroll up,
    // or the top of the list, brings it back. DOM attribute, no re-render.
    const page = scroller?.closest?.(".nextflux-article-list-page");
    if (!page) return;
    let chrome = page.dataset.chrome || "shown";
    if (top < 48) chrome = "shown";
    else if (top - chromeAnchor.current > 12) chrome = "hidden";
    else if (chromeAnchor.current - top > 12) chrome = "shown";
    if (page.dataset.chrome !== chrome) page.dataset.chrome = chrome;
    if (Math.abs(top - chromeAnchor.current) > 12 || (chrome === "hidden" && top > chromeAnchor.current) || (chrome === "shown" && top < chromeAnchor.current)) {
      chromeAnchor.current = top;
    }
  }, [reportCollapsed]);
  const applyScrollRef = useRef(applyScroll);
  applyScrollRef.current = applyScroll;
  const setListScroller = useCallback((element) => {
    listScroller.current?.removeEventListener?.("scroll", handleScroll);
    listScroller.current = element;
    readObserver.current?.refresh();
    element?.addEventListener?.("scroll", handleScroll, { passive: true });
    reportCollapsed((element?.scrollTop ?? 0) > COLLAPSE_AT);
  }, [handleScroll, reportCollapsed]);
  if (!$loading && staggerUntil.current === 0 && articles.length > 0) {
    staggerUntil.current = !reduceMotion && claimStagger("article-list")
      ? performance.now() + STAGGER_WINDOW_MS
      : -1;
  }

  useEffect(() => {
    // A new source starts at the top with its header visible.
    if ($loading) {
      reportCollapsed(false);
      const page = listScroller.current?.closest?.(".nextflux-article-list-page");
      if (page) page.dataset.chrome = "shown";
      chromeAnchor.current = 0;
      // The list stays mounted across sources, so a new one starts at the top.
      if (listScroller.current) listScroller.current.scrollTop = 0;
    }
  }, [$loading, reportCollapsed]);

  const pendingAnchor = useRef(null);
  const restoredIndex = useRef(null);
  const capture = useCallback((generation = getArticleQueryGeneration()) => {
    const list = listScroller.current;
    if (!list?.scrollTop) return;
    const top = list.getBoundingClientRect().top;
    for (const card of list.querySelectorAll("[data-article-id],[data-backlog-folder]")) {
      const offset = card.getBoundingClientRect().top - top;
      if (offset < 0) continue;
      const rows = backlog ? articles : filteredArticles.get();
      const key = card.dataset.backlogFolder;
      const start = rows.findIndex(item => key ? item.key === key : item.id === Number(card.dataset.articleId));
      if (start >= 0) pendingAnchor.current = { generation, offset, start, rows };
      break;
    }
  }, [articles, backlog]);
  useLayoutEffect(() => {
    if (backlog) backlog.capture.current = capture;
    const stop = unreadRebuild.listen(capture);
    return () => { stop(); if (backlog) backlog.capture.current = null; };
  }, [capture, backlog]);

  useLayoutEffect(() => {
    restoredIndex.current = null;
    const anchor = pendingAnchor.current;
    pendingAnchor.current = null;
    const list = listScroller.current;
    if (!list || !anchor || anchor.generation !== getArticleQueryGeneration() || !articles.length) return;
    const previous = anchor.rows[anchor.start];
    let target = articles.findIndex(row => (previous.key && row.key === previous.key) || row.id === anchorId(previous));
    if (target < 0) target = articles.findIndex(row => row.members?.some(item => item.id === anchorId(previous)));
    if (target < 0) {
      // The anchor itself was removed. Prefer its next surviving neighbour.
      const positions = new Map();
      articles.forEach((row, i) => positions.set(anchorId(row), i));
      target = articles.length - 1;
      for (let i = anchor.start + 1; i < anchor.rows.length; i++) {
        const position = positions.get(anchorId(anchor.rows[i]));
        if (position !== undefined) { target = position; break; }
      }
    }
    restoredIndex.current = index;
    readObserver.current.reset();
    const row = articles[target];
    const selector = row.key ? `[data-backlog-folder="${row.key}"]` : `[data-article-id="${row.id}"]`;
    // Virtuoso positions by estimated row height. Correct after measurement
    // for variable-height cards and date headers, without smooth scrolling.
    virtuosoRef.current?.scrollToIndex({ index: target, align: "start", offset: -anchor.offset });
    let frame;
    let remaining = 6;
    let stable = 0;
    const settle = () => {
      if (anchor.generation !== getArticleQueryGeneration()) return;
      const card = list.querySelector(selector);
      if (card) {
        const delta = card.getBoundingClientRect().top - list.getBoundingClientRect().top - anchor.offset;
        if (Math.abs(delta) > 0.5) {
          stable = 0;
          list.scrollTop += delta;
        } else if (++stable === 2) return;
      }
      chromeAnchor.current = list.scrollTop;
      if (--remaining) frame = requestAnimationFrame(settle);
    };
    frame = requestAnimationFrame(settle);
    return () => cancelAnimationFrame(frame);
  }, [articles, index, virtuosoRef]);

  useEffect(() => {
    if (index >= 0 && restoredIndex.current !== index) {
      virtuosoRef.current?.scrollIntoView({
        index: index,
        behavior: reduceMotion ? "auto" : "smooth",
      });
    }
  }, [index, reduceMotion, virtuosoRef]);

  useEffect(() => {
    const requests = pageRequests.current;
    return () => requests.invalidate();
  }, []);

  const handleEndReached = useCallback(async () => {
    if (onToday || !hasMore.get() || loading.get()) return;
    // A single huge folder may already cover the entire query. Leave the
    // ordinary pages available for a later split or switch to original order.
    if (backlog && !backlog.original && backlog.represented === queryTotal.get()) return;
    const generation = getArticleQueryGeneration();
    const request = pageRequests.current.acquire(generation);
    if (!request) return;

    try {
      loadingMore.set(true);
      const nextPage = currentPage.get() + 1;
      if (feedId) {
        await loadArticles(feedId, "feed", nextPage, true);
      } else if (categoryId) {
        await loadArticles(categoryId, "category", nextPage, true);
      } else {
        // An entire raw page can consist of siblings already represented by
        // earlier folders. Virtuoso won't fire endReached again for unchanged
        // data length, so keep advancing the same stable cursor in this case.
        let result = await loadArticles(null, null, nextPage, true);
        while (backlog && !backlog.original && result?.isMore && backlog.current() &&
            result.articles.every(row => backlog.grouped.has(row.id))) {
          result = await loadArticles(null, null, currentPage.get() + 1, true);
        }
      }
    } catch (failure) {
      if (pageRequests.current.isCurrent(request, getArticleQueryGeneration())) toast.error(failure.message || "加载文章失败，请刷新后重试。");
    } finally {
      if (pageRequests.current.isCurrent(request, getArticleQueryGeneration())) loadingMore.set(false);
      pageRequests.current.release(request);
    }
  }, [feedId, categoryId, onToday, backlog]);

  const handleNearBottom = useCallback((atBottom) => {
    // Ignore Virtuoso's initial unmeasured bottom state. A short first page is
    // covered by endReached; prefetch starts once the reader actually scrolls.
    if (atBottom && listScroller.current?.scrollTop > 0) void handleEndReached();
  }, [handleEndReached]);

  const narrowRef = useNarrowCards(guarded);
  return (
    <div className="article-list-body min-h-0 flex-1">
        <div ref={narrowRef} className="article-list-content h-full"
          onTouchMove={guarded ? () => { lastGesture.current = performance.now(); } : undefined}
          onWheel={guarded ? () => { lastGesture.current = performance.now(); } : undefined}>
          <Virtuoso
            ref={virtuosoRef}
            scrollerRef={setListScroller}
            className="v-list h-full"
            overscan={perfMode ? { main: 120, reverse: 60 } : { main: 400, reverse: 200 }}
            data={$loading ? EMPTY : articles}
            computeItemKey={computeArticleKey}
            rangeChanged={setVisibleRange}
            context={{
              today,
              backlog,
              live,
              feedId,
              categoryId,
              $filter,
              $isSyncing,
              $loadingMore,
              t,
              count: $loading ? 0 : articles.length,
              loading: $loading,
            }}
            totalCount={$loading ? 0 : articles.length}
            endReached={handleEndReached}
            atTopStateChange={today?.onTop}
            atBottomThreshold={600}
            atBottomStateChange={handleNearBottom}
            components={listComponents}
            itemContent={(index, article) => today ? (
              <div className={cn("article-list-item", !index && "has-day", index === articles.length - 1 && "day-end")}
                data-today-child={today.children.has(article.id) || undefined}
                data-today-folder={article.key}>
                {article.members ? <TodayGroup group={article} today={today} /> : (
                  <ArticleCard article={article} active={article.id === activeId} onOpen={openArticle}
                    feedTitle={feedTitles.get(article.feedId)} observeRead={observeRead}
                    onMarkAbove={today.filter === "starred" ? null : today.onAbove} />
                )}
              </div>
            ) : (
              <ArticleItem
                key={article.id ?? article.key}
                article={article}
                folder={article.members ? backlog : undefined}
                child={backlog?.children.has(article.id)}
                index={index}
                previousDate={sectionDate(articles[index - 1], backlog, dateField)}
                date={sectionDate(article, backlog, dateField)}
                nextDate={sectionDate(articles[index + 1], backlog, dateField)}
                last={index === articles.length - 1}
                todayStart={new Date().setHours(0, 0, 0, 0)}
                t={t}
                language={i18n.language}
                feedTitle={feedTitles.get(article.feedId)}
                observeRead={observeRead}
                staggerUntil={staggerUntil.current}
                active={article.id === activeId}
                onOpen={openArticle}
              />
            )}
          />
        </div>
    </div>
  );
}
