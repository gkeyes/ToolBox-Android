import {
  EmptyIcon as Inbox,
  SearchIcon as Search,
} from "@/components/ui/icons.jsx";
import FeedIcon from "@/components/ui/FeedIcon.jsx";
import { formatDate } from "@/lib/format.js";
import { useEffect, useRef, useState } from "react";
import { Virtuoso } from "react-virtuoso";
import { useTranslation } from "react-i18next";
import { feedTitleIndex } from "@/stores/feedsStore.js";
import { searching } from "@/stores/searchStore.js";
import { useStore } from "@nanostores/react";

const EMPTY = [];
const listComponents = {
  Header: () => <div className="header h-2" />,
  Footer: () => <div className="footer h-2" />,
};

export default function SearchResults({
  results: resultsProp,
  failed,
  restoreId,
  onRetry,
  keyword,
  onSelect,
  onEndReached,
  type = "articles",
  isComposing,
}) {
  const { t } = useTranslation();
  const results = Array.isArray(resultsProp) ? resultsProp : EMPTY;
  const feedTitles = useStore(feedTitleIndex);
  const initialIndex = Math.max(0, results.findIndex(row => row.id === restoreId));
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [hoverEffect, setHoverEffect] = useState(true);
  const listRef = useRef(null);
  const $searching = useStore(searching);

  // 处理键盘事件
  useEffect(() => {
    if (!results.length || isComposing) return;
    const handleKeyDown = (e) => {
      if (e.defaultPrevented || e.isComposing || e.target.closest?.("button, [role=tab]")) return;

      switch (e.key) {
        case "ArrowDown":
          e.preventDefault();
          setSelectedIndex((prev) =>
            prev < results.length - 1 ? prev + 1 : prev,
          );
          setHoverEffect(false);
          break;
        case "ArrowUp":
          e.preventDefault();
          setSelectedIndex((prev) => (prev > 0 ? prev - 1 : prev));
          setHoverEffect(false);
          break;
        case "Enter":
          e.preventDefault();
          if (results[selectedIndex]) {
            onSelect(results[selectedIndex]);
          }
          break;
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [results, selectedIndex, onSelect, isComposing]);

  // 确保选中项在视野内
  useEffect(() => {
    if (selectedIndex >= 0 && listRef.current) {
      listRef.current.scrollIntoView({
        index: selectedIndex,
        behavior: "instant",
      });
    }
  }, [selectedIndex]);

  useEffect(() => {
    setSelectedIndex(initialIndex);
  }, [keyword, type, initialIndex]);

  const error = failed && (
    <div role="alert" className="flex shrink-0 items-center justify-center gap-3 px-3">
      <span>{t("search.failed")}</span>
      <button type="button" className="min-h-11 px-3 font-medium text-accent" onClick={onRetry}>
        {t("search.retry")}
      </button>
    </div>
  );

  if (!keyword) {
    return (
      <div className="ds-empty h-full">
        <span className="ds-empty-icon is-accent"><Inbox /></span>
        <p className="ds-empty-text">{t("search.searchPlaceholder")}</p>
      </div>
    );
  }

  if ($searching) {
    return (
      <div className="ds-empty h-full" role="progressbar" aria-label="loading">
        <span className="ds-spinner" />
      </div>
    );
  }

  if (!isComposing && results.length === 0 && !$searching) {
    if (failed) return <div className="ds-empty h-full">{error}</div>;
    return (
      <div className="ds-empty h-full">
        <span className="ds-empty-icon"><Search /></span>
        <p className="ds-empty-text">{t("search.searchResultsPlaceholder")}</p>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <Virtuoso
        initialTopMostItemIndex={initialIndex}
        ref={listRef}
        className="min-h-0 flex-1 mx-3"
        totalCount={results.length}
        data={results}
        endReached={onEndReached}
        components={listComponents}
        defaultItemHeight={type === "articles" ? 72 : 56}
        itemContent={(index, item) => (
          <div
            key={item.id}
            className={`search-result-row ds-state ds-press-row flex min-h-14 items-center gap-3 px-3 py-2 rounded-[var(--ds-radius-row)] cursor-pointer ${
              index === selectedIndex ? "is-selected" : ""
            } ${hoverEffect ? "" : "no-hover"}`}
            onClick={() => onSelect(item)}
            onMouseMove={() => setHoverEffect(true)}
          >
            <FeedIcon feedId={type === "articles" ? item.feedId : item.id} />
            <div className="min-w-0 flex-1">
              <div className="ds-body line-clamp-2 [overflow-wrap:anywhere]">{item.title}</div>
              {type === "articles" && <div className="ds-caption mt-1 flex items-center gap-2">
                <span className="truncate">{feedTitles.get(item.feedId)}</span>
                {item.published_at && <span className="ds-tnum ml-auto shrink-0">{formatDate(item.published_at)}</span>}
              </div>}
            </div>
          </div>
        )}
      />
      {error}
    </div>
  );
}
