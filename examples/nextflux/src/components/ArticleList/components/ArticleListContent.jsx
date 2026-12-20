import { selectSettings } from "@/lib/selectSettings.mjs";
import { openListArticle } from "@/lib/hashRoute.mjs";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import ArticleCard from "./ArticleCard";
import ResumeReading from "./ResumeReading.jsx";
import { useLocation, useNavigate, useParams } from "react-router";
import {
  filter,
  hasMore,
  currentPage,
  loadingMore,
  loading,
  getArticleQueryGeneration,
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
import { settingsState } from "@/stores/settingsStore.js";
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
  previousDate, date, nextDate, last, todayStart, t, language }) => {
  const key = dayKey(date);
  const startsDay = index === 0 || dayKey(previousDate) !== key;
  const dayEnd = last || dayKey(nextDate) !== key;
  const day = useMemo(() => startsDay ? dayLabel(date, t, language, todayStart) : "",
    [startsDay, date, t, language, todayStart]);
  const [stagger] = useState(() => index < STAGGER_LIMIT && performance.now() < staggerUntil);
  return (
    <div
      className={cn("article-list-item", day && "has-day", dayEnd && "day-end", stagger && "ds-stagger-item")}
      style={stagger ? { animationDelay: `calc(var(--ds-stagger-step) * ${index})` } : undefined}
    >
      {day && <div className="article-day" role="heading" aria-level={2}><span>{day}</span></div>}
      <ArticleCard article={article} active={active} onOpen={onOpen} feedTitle={feedTitle} observeRead={observeRead} />
    </div>
  );
});
ArticleItem.displayName = "ArticleItem";

const ListHeader = () => (
  <>
    <div className="vlist-header" aria-hidden="true" />
    <ResumeReading />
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
const ListFooter = ({ context: { feedId, categoryId, $filter, $isSyncing, $loadingMore, t, count } }) => count > 0 && (
  <div className="vlist-footer h-24 pt-3 px-4">
    {(
      <Button
        size="md"
        variant="secondary"
        isDisabled={$filter === "starred"}
        fullWidth
        onPress={() => {
          if (feedId) handleMarkAllRead("feed", feedId);
          else if (categoryId) handleMarkAllRead("category", categoryId);
          else handleMarkAllRead();
        }}
      >
        {$isSyncing || $loadingMore ? <Loader2 className="size-4 animate-spin" /> : <CheckCheck className="size-4" />}
        {t("articleList.markAllRead")}
      </Button>
    )}
  </div>
);
const listComponents = { Header: ListHeader, Footer: ListFooter, EmptyPlaceholder: ListEmpty };
const EMPTY = [];
const computeArticleKey = (_index, article) => article.id;

// Marks the list data-narrow when a card's content would be 10rem or less
// (the list less about 64px of row and card padding), so ios27.css can stack
// the meta row at large text. A size container on the list did the same in
// CSS but made every list layout 40-100% slower (recheck-127 P3-3); this
// reads the width only when it changes.
function useNarrowCards() {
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
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(element);
    observer.observe(probe);
    return () => { observer.disconnect(); probe.remove(); };
  }, []);
  return ref;
}

export default function ArticleListContent({
  articles,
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
  const isSinglePane = useIsSinglePane();
  // Only the split pane scrolls its list to follow the reader.
  const index = useMemo(() => {
    if (isSinglePane || resuming || Number.isNaN(activeId)) return -1;
    return articles.findIndex(article => article.id === activeId);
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
  if (!readObserver.current) {
    readObserver.current = createReadObserver({
      getRoot: () => listScroller.current ?? document.querySelector(".v-list"),
      onRead: (article) => { void handleMarkRead(article); },
    });
  }
  const observeRead = useCallback((element, article) => readObserver.current.observe(element, article), []);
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
  useLayoutEffect(() => unreadRebuild.listen(generation => {
    const list = listScroller.current;
    if (!list?.scrollTop) return;
    const top = list.getBoundingClientRect().top;
    for (const card of list.querySelectorAll("[data-article-id]")) {
      const offset = card.getBoundingClientRect().top - top;
      if (offset < 0) continue;
      const rows = filteredArticles.get();
      const id = Number(card.dataset.articleId);
      const start = rows.findIndex(item => item.id === id);
      if (start >= 0) pendingAnchor.current = { generation, offset, start, rows };
      break;
    }
  }), []);

  useLayoutEffect(() => {
    restoredIndex.current = null;
    const anchor = pendingAnchor.current;
    pendingAnchor.current = null;
    const list = listScroller.current;
    if (!list || !anchor || anchor.generation !== getArticleQueryGeneration() || !articles.length) return;
    let target = articles.findIndex(row => row.id === anchor.rows[anchor.start].id);
    if (target < 0) {
      // The anchor itself was removed. Prefer its next surviving neighbour.
      const positions = new Map();
      articles.forEach((row, i) => positions.set(row.id, i));
      target = articles.length - 1;
      for (let i = anchor.start + 1; i < anchor.rows.length; i++) {
        const position = positions.get(anchor.rows[i].id);
        if (position !== undefined) { target = position; break; }
      }
    }
    restoredIndex.current = index;
    readObserver.current.reset();
    const id = articles[target].id;
    const selector = '[data-article-id="' + id + '"]';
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
    if (!hasMore.get() || loading.get()) return;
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
        await loadArticles(null, null, nextPage, true);
      }
    } catch (failure) {
      if (pageRequests.current.isCurrent(request, getArticleQueryGeneration())) toast.error(failure.message || "加载文章失败，请刷新后重试。");
    } finally {
      if (pageRequests.current.isCurrent(request, getArticleQueryGeneration())) loadingMore.set(false);
      pageRequests.current.release(request);
    }
  }, [feedId, categoryId]);

  const handleNearBottom = useCallback((atBottom) => {
    // Ignore Virtuoso's initial unmeasured bottom state. A short first page is
    // covered by endReached; prefetch starts once the reader actually scrolls.
    if (atBottom && listScroller.current?.scrollTop > 0) void handleEndReached();
  }, [handleEndReached]);

  const narrowRef = useNarrowCards();
  return (
    <div className="article-list-body min-h-0 flex-1">
        <div ref={narrowRef} className="article-list-content h-full">
          <Virtuoso
            ref={virtuosoRef}
            scrollerRef={setListScroller}
            className="v-list h-full"
            overscan={{ main: 400, reverse: 200 }}
            data={$loading ? EMPTY : articles}
            computeItemKey={computeArticleKey}
            rangeChanged={setVisibleRange}
            context={{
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
            atBottomThreshold={600}
            atBottomStateChange={handleNearBottom}
            components={listComponents}
            itemContent={(index, article) => (
              <ArticleItem
                key={article.id}
                article={article}
                index={index}
                previousDate={articles[index - 1]?.[dateField]}
                date={article[dateField]}
                nextDate={articles[index + 1]?.[dateField]}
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
