import { useCardMode, useListMotion } from "./useListMotion.js";
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "@nanostores/react";
import { ChevronLeft, ChevronRight, Search, Star, X } from "lucide-react";
import { searchArticlePages } from "@/db/storage.js";
import { feeds, feedTitleIndex, starredCounts, unreadCounts } from "@/stores/feedsStore.js";
import { getAcknowledgedArticleState } from "@/stores/articlesStore.js";
import { settingsState } from "@/stores/settingsStore.js";
import { registerBackHandler } from "@/toolbox/systemBack.js";
import { FeedDot, SafeThumb, formatRelativeTime, revealInScroller, updateScrollProgress } from "./shared.jsx";

export default function SearchView({ nav, activeArticleId = null, onArticlesChange }) {
  const allFeeds = useStore(feeds);
  const feedTitles = useStore(feedTitleIndex);
  const unreads = useStore(unreadCounts);
  const stars = useStore(starredCounts);
  const settings = useStore(settingsState);

  const [query, setQuery] = useState("");
  const [tab, setTab] = useState("articles");
  const [articles, setArticles] = useState([]);
  const [totalArticles, setTotalArticles] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");

  const inputRef = useRef(null);
  const scrollRef = useRef(null);
  const barRef = useRef(null);
  const progressRef = useRef(null);
  const prevReaderIdRef = useRef(activeArticleId != null ? Number(activeArticleId) : null);
  const iterRef = useRef(null);
  const abortRef = useRef(null);

  useEffect(() => {
    inputRef.current?.focus?.();
    return registerBackHandler(() => nav?.goToday?.(), -10);
  }, [nav]);

  useEffect(() => {
    const trimmed = query.trim();
    abortRef.current?.abort();
    abortRef.current = null;
    if (iterRef.current?.return) {
      void iterRef.current.return().catch(() => {});
      iterRef.current = null;
    }

    if (!trimmed || tab !== "articles") {
      setArticles([]);
      setTotalArticles(0);
      setHasMore(false);
      setLoading(false);
      setLoadingMore(false);
      setError("");
      return undefined;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError("");

    const timer = setTimeout(async () => {
      try {
        const iterator = searchArticlePages(
          trimmed,
          Boolean(settings.showHiddenFeeds),
          settings.sortField || "published_at",
          controller.signal,
        );
        iterRef.current = iterator;
        const first = await iterator.next();
        if (controller.signal.aborted) return;
        const page = first.value;
        const items = page?.items || [];
        setArticles(items);
        setTotalArticles(page?.total ?? items.length);
        setHasMore(Boolean(page?.hasMore && !first.done));
      } catch (err) {
        if (!controller.signal.aborted) {
          setError(err?.message || "搜索文章失败");
          setArticles([]);
          setTotalArticles(0);
          setHasMore(false);
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 180);

    return () => {
      clearTimeout(timer);
      controller.abort();
      if (iterRef.current?.return) {
        void iterRef.current.return().catch(() => {});
        iterRef.current = null;
      }
    };
  }, [query, tab, settings.showHiddenFeeds, settings.sortField]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    const update = () => updateScrollProgress(progressRef.current, el);
    update();
    el.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update, { passive: true });
    return () => {
      el.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, []);

  useEffect(() => {
    updateScrollProgress(progressRef.current, scrollRef.current);
  }, [query, tab, articles, loading, loadingMore, totalArticles]);

  const handleLoadMore = async () => {
    if (!iterRef.current || loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      const next = await iterRef.current.next();
      if (abortRef.current?.signal.aborted) return;
      const page = next.value;
      const moreItems = page?.items || [];
      setArticles((prev) => [...prev, ...moreItems]);
      setHasMore(Boolean(page?.hasMore && !next.done));
    } catch (err) {
      if (!abortRef.current?.signal.aborted) {
        setError(err?.message || "加载更多结果失败");
      }
    } finally {
      if (!abortRef.current?.signal.aborted) setLoadingMore(false);
    }
  };

  const resolvedArticles = useMemo(() => {
    return articles.map((article) => {
      const ack = getAcknowledgedArticleState(article.id);
      if (!ack) return article;
      const status = ack.status ?? article.status;
      const starred = ack.starred ?? article.starred;
      return status === article.status && starred === article.starred
        ? article
        : { ...article, status, starred };
    });
  }, [articles, unreads, stars]);

  useEffect(() => {
    onArticlesChange?.(tab === "articles" && query.trim() ? resolvedArticles : []);
  }, [resolvedArticles, tab, query, onArticlesChange]);

  useEffect(() => {
    const curr = activeArticleId != null ? Number(activeArticleId) : null;
    const prev = prevReaderIdRef.current;
    prevReaderIdRef.current = curr;
    if (prev == null || curr == null || prev === curr) return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    const target = scroller.querySelector(`[data-row-key="article-${curr}"]`);
    if (!target) return;
    const topInset = Math.max(56, barRef.current?.getBoundingClientRect().height || 64) + 8;
    revealInScroller(scroller, target, { topInset, bottomInset: 16 });
  }, [activeArticleId, resolvedArticles]);

  const matchedFeeds = useMemo(() => {
    const visible = settings.showHiddenFeeds
      ? allFeeds
      : allFeeds.filter((f) => !f.hide_globally);
    const needle = query.trim().toLowerCase();
    if (!needle) return visible;
    return visible.filter((f) =>
      `${f.title || ""} ${f.url || ""} ${f.site_url || ""}`.toLowerCase().includes(needle),
    );
  }, [allFeeds, query, settings.showHiddenFeeds]);

  const reveal = useListMotion("search");
  const cardMode = useCardMode(settings.articleListStyle);
  const showThumbs = settings.cardImageSize !== "none";
  const bigThumbs = settings.cardImageSize === "large";

  return (
    <section className={`nf-pane-list${cardMode ? " cardMode" : ""}`}>
      <header className="v2Bar" ref={barRef}>
        <button
          type="button"
          className="glassOrb"
          aria-label="返回今日"
          onClick={() => nav?.goToday?.()}
        >
          <ChevronLeft size={21} />
        </button>

        <div className="searchInputWrap">
          <Search size={17} style={{ color: "var(--muted)", flex: "none" }} />
          <input
            ref={inputRef}
            type="search"
            value={query}
            placeholder={tab === "articles" ? "搜索本地文章标题或正文…" : "搜索订阅源名称或链接…"}
            aria-label="搜索"
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              type="button"
              className="sheetClose"
              aria-label="清空搜索"
              onClick={() => {
                setQuery("");
                inputRef.current?.focus?.();
              }}
            >
              <X size={14} />
            </button>
          )}
        </div>
      </header>

      <div className="searchScroll" ref={scrollRef}>
        <div className="v2Seg" role="tablist" aria-label="搜索类型">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "articles"}
            className={tab === "articles" ? "on" : ""}
            onClick={() => setTab("articles")}
          >
            文章{query.trim() && totalArticles > 0 ? ` (${totalArticles})` : ""}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "feeds"}
            className={tab === "feeds" ? "on" : ""}
            onClick={() => setTab("feeds")}
          >
            订阅源 ({matchedFeeds.length})
          </button>
        </div>

        {tab === "articles" ? (
          !query.trim() ? (
            <div className="v2Empty">
              <Search size={34} strokeWidth={1.6} />
              <h3>搜索已缓存文章</h3>
              <p>输入关键词，实时检索本地缓存中的所有标题与正文。</p>
            </div>
          ) : loading ? (
            <div className="v2Empty">
              <span className="v2-spin" />
              <p>正在检索…</p>
            </div>
          ) : error ? (
            <div className="mergeStrip error" style={{ margin: 0 }}>
              <span>{error}</span>
            </div>
          ) : resolvedArticles.length === 0 ? (
            <div className="v2Empty">
              <h3>没有找到相关文章</h3>
              <p>试试更短的关键词，或切换到「订阅源」查找。</p>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: cardMode ? 10 : 0 }}>
              {resolvedArticles.map((article) => {
                const feedTitle = feedTitles.get(article.feedId) || article.feed?.title || "订阅源";
                const isUnread = article.status === "unread";
                const isStarred = article.starred === 1 || article.starred === true;
                const imgUrl = article.coverUrl || article.imageUrl;
                const imgSources = article.coverSources?.length ? article.coverSources : article.imageSources;
                const hasImg = showThumbs && (imgUrl || imgSources?.length);
                return (
                  <button
                    ref={reveal} data-row-key={`article-${article.id}`}
                    key={article.id}
                    type="button"
                    className={`articleRow${cardMode ? " asCard" : ""}${!isUnread ? " read" : ""}${!hasImg ? " noThumb" : ""}`}
                    onClick={() => nav?.openArticle?.(article)}
                  >
                    <div className="byline">
                      {settings.showFavicon !== false && (
                        <FeedDot feedId={article.feedId} title={feedTitle} round={settings.feedIconShape === "circle"} gray={Boolean(settings.useGrayIcon)} />
                      )}
                      <span className="source">{feedTitle}</span>
                      {isStarred && (
                        <span className="starMark" aria-label="已收藏">
                          <Star size={12} fill="currentColor" />
                        </span>
                      )}
                      <time>{formatRelativeTime(article.published_at || article.created_at)}</time>
                    </div>
                    <div className="rowTitle">{article.title || "（无标题）"}</div>
                    {hasImg && (
                      <SafeThumb
                        imageUrl={imgUrl}
                        imageSources={imgSources}
                        bigger={bigThumbs}
                      />
                    )}
                  </button>
                );
              })}

              {hasMore && (
                <div className="listFoot" style={{ paddingTop: 10 }}>
                  <button
                    type="button"
                    className="listFootBtn"
                    disabled={loadingMore}
                    onClick={handleLoadMore}
                  >
                    {loadingMore ? <span className="v2-spin sm" /> : null}
                    {loadingMore ? "加载中…" : "加载更多结果"}
                  </button>
                </div>
              )}
            </div>
          )
        ) : matchedFeeds.length === 0 ? (
          <div className="v2Empty">
            <h3>没有匹配的订阅源</h3>
            <p>检查拼写，或清除关键词查看全部订阅源。</p>
          </div>
        ) : (
          <div className="v2Group">
            {matchedFeeds.map((feed) => {
              const count = unreads[feed.id] || 0;
              return (
                <button
                  ref={reveal} data-row-key={`feed-${feed.id}`}
                  key={feed.id}
                  type="button"
                  className="v2Row"
                  onClick={() => nav?.goFeed?.(feed.id)}
                >
                  <FeedDot feedId={feed.id} title={feed.title} round={settings.feedIconShape === "circle"} gray={Boolean(settings.useGrayIcon)} />
                  <div style={{ flex: "1 1 0", minWidth: 0 }}>
                    <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {feed.title || "未命名订阅"}
                    </div>
                    {feed.url && (
                      <div
                        style={{
                          fontSize: 12,
                          color: "var(--muted)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {feed.url}
                      </div>
                    )}
                  </div>
                  {count > 0 && <span className="rowVal">{count}</span>}
                  <ChevronRight size={17} style={{ color: "var(--muted)", flex: "none" }} />
                </button>
              );
            })}
          </div>
        )}
      </div>
      <div ref={progressRef} className="readerProgress searchProgress" aria-hidden="true" />
    </section>
  );
}
