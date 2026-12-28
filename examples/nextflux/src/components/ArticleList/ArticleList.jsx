import { selectSettings } from "@/lib/selectSettings.mjs";
import { resolveArticleListStyle } from "@/lib/articleListStyle.mjs";
import { useWindowClass } from "@/hooks/use-window-class.js";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "@nanostores/react";
import { SPRINGS, springDuration, springLinearEasing } from "@/design/spring.mjs";
import {
  filter,
  filteredArticles,
  loadArticles,
  getArticleQueryGeneration,
  resetArticleQuery,
  loading,
  visibleRange,
} from "@/stores/articlesStore.js";
import { lastSync } from "@/stores/syncStore.js";
import { useParams } from "react-router";
import ArticleListHeader from "./components/ArticleListHeader";
import ArticleListContent from "./components/ArticleListContent";
import { settingsState } from "@/stores/settingsStore.js";
import ArticleView from "@/components/ArticleView/ArticleView.jsx";
import Indicator from "@/components/ArticleList/components/Indicator.jsx";
import { cn } from "@heroui/react";
import { toast } from "sonner";
import { useTodayList } from "./useTodayList.jsx";
import { useBacklogList } from "./useBacklogList.jsx";

const viewSettings = selectSettings(settingsState, ["showUnreadByDefault", "sortDirection", "sortField", "showHiddenFeeds", "hideDuplicateArticles", "duplicateMatch", "showIndicator", "floatingSidebar", "articleListStyle", "listFontScale"]);

export default function ArticleList({ today = false }) {
  return today ? <TodayList /> : <StandardList />;
}

function TodayList() {
  const { items, today, dialog } = useTodayList();
  return <><ListLayout articles={items} today={today} />{dialog}</>;
}

function StandardList() {
  const { feedId, categoryId, articleId } = useParams();
  const $filteredArticles = useStore(filteredArticles);
  const $filter = useStore(filter);
  const $lastSync = useStore(lastSync);
  const {
    showUnreadByDefault,
    sortDirection,
    sortField,
    showHiddenFeeds,
    hideDuplicateArticles,
    duplicateMatch,
  } = useStore(viewSettings);

  const lastSyncTime = useRef(null);
  const lastQuery = useRef(null);
  const previousFilter = useRef($filter);

  // Switching 收藏/未读/全部 is a same-page filter change; let the list
  // settle in with a short iOS-style fade instead of snapping.
  useEffect(() => {
    if (previousFilter.current === $filter) return undefined;
    previousFilter.current = $filter;
    if (typeof document === "undefined" || document.documentElement.dataset.reduceMotion === "true") return undefined;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return undefined;
    const content = document.querySelector(".nextflux-article-list-page .article-list-content");
    if (!content?.animate) return undefined;
    const animation = content.animate(
      [{ opacity: 0.35 }, { opacity: 1 }],
      {
        duration: springDuration(SPRINGS.effects, 0.01),
        easing: springLinearEasing(SPRINGS.effects),
      },
    );
    return () => animation.cancel();
  }, [$filter]);

  useEffect(() => {
    const query = JSON.stringify([feedId, categoryId, $filter, sortDirection, sortField, showHiddenFeeds, hideDuplicateArticles, duplicateMatch]);
    // A sync refresh away from the top keeps this session alive for pagination.
    // A changed filter/source always starts a new session, even after a sync.
    if (
      lastQuery.current === query &&
      $lastSync !== lastSyncTime.current &&
      visibleRange.get().startIndex !== 0
    ) {
      // 记录上一次同步时间
      lastSyncTime.current = $lastSync;
      return;
    }
    // 记录上一次同步时间
    lastSyncTime.current = $lastSync;
    lastQuery.current = query;
    const generation = resetArticleQuery();
    const handleFetchArticles = async () => {
      loading.set(true);
      try {
        await loadArticles(
          feedId || categoryId,
          feedId ? "feed" : categoryId ? "category" : null,
        );
      } catch (failure) {
        if (generation === getArticleQueryGeneration()) toast.error(failure.message || "加载文章失败，请刷新后重试。");
      } finally {
        if (generation === getArticleQueryGeneration()) loading.set(false);
      }
    };
    handleFetchArticles();
  }, [
    feedId,
    categoryId,
    $filter,
    sortDirection,
    sortField,
    showHiddenFeeds,
    hideDuplicateArticles,
    duplicateMatch,
    $lastSync,
  ]);

  // Invalidate before the next list opens its own layout-time query.
  useLayoutEffect(() => () => { resetArticleQuery(); }, []);

  // 组件挂载时设置默认过滤器
  useEffect(() => {
    if (!feedId && !categoryId && showUnreadByDefault) {
      filter.set("unread");
    }
  }, []);

  const backlog = useBacklogList($filteredArticles, !feedId && !categoryId && $filter === "unread", $lastSync, articleId);
  return <ListLayout articles={backlog?.items ?? $filteredArticles} backlog={backlog} />;
}

function ListLayout({ articles, today = null, backlog = null }) {
  const { showIndicator, floatingSidebar, articleListStyle, listFontScale } = useStore(viewSettings);
  const windowClass = useWindowClass();
  const virtuosoRef = useRef(null);
  const [headerCollapsed, setHeaderCollapsed] = useState(false);
  return (
    <div className="main-content flex">
      <div
        className={cn(
          "nextflux-article-list-page nextflux-reader-list-pane bg-background w-full relative max-w-screen h-dvh flex flex-col",
          floatingSidebar ? "reader:border-r" : "",
        )}
        data-list-style={resolveArticleListStyle(articleListStyle, windowClass)}
        style={{ "--nf-list-scale": Number.isFinite(listFontScale) ? Math.min(1.3, Math.max(0.85, listFontScale)) : 1 }}
      >
        <ArticleListHeader collapsed={headerCollapsed} today={today} />
        {showIndicator && <Indicator virtuosoRef={virtuosoRef} />}
        <ArticleListContent
          articles={articles}
          today={today}
          backlog={backlog}
          virtuosoRef={virtuosoRef}
          onCollapsedChange={setHeaderCollapsed}
          setVisibleRange={(range) => {
            visibleRange.set(range);
          }}
        />
        <div className="nextflux-list-transition-cover" aria-hidden="true" />
      </div>
      <ArticleView />
    </div>
  );
}
