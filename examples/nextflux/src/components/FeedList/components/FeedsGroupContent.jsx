import { useStore } from "@nanostores/react";
import {
  getFeedCount,
  getCategoryCount,
  categoryExpandedState,
  updateCategoryExpandState,
} from "@/stores/feedsStore.js";
import { ChevronRight, FolderPen } from "lucide-react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible.jsx";
import { Link } from "react-router";
import {
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
} from "@/components/ui/sidebar";
import { useSidebar } from "@/components/ui/sidebar.jsx";
import { settingsState } from "@/stores/settingsStore";
import { memo, useEffect, useState } from "react";
import FeedItem from "./FeedItem";
import { ContextMenu, ContextMenuItem } from "@/components/ui/ContextMenu";
import { renameModalOpen, currentCategoryId } from "@/stores/modalStore.js";
import { useTranslation } from "react-i18next";

// Radix mounts its children only while expanded or animating closed. Keep
// the per-feed work here so collapsed categories and menu changes skip it.
const CategoryFeeds = memo(function CategoryFeeds({ feeds, activeFeedId }) {
  const $getFeedCount = useStore(getFeedCount);
  return (
    <SidebarMenuSub className="m-0 px-0 border-none">
      {feeds.map((feed) => (
        <FeedItem
          key={feed.id}
          feed={feed}
          active={feed.id === activeFeedId}
          count={$getFeedCount(feed.id)}
        />
      ))}
    </SidebarMenuSub>
  );
});

const FeedsGroupContent = ({ category, active, activeFeedId }) => {
  const { t } = useTranslation();
  const $getCategoryCount = useStore(getCategoryCount);
  const { isMobile, setOpenMobile } = useSidebar();
  const { defaultExpandCategory } = useStore(settingsState);
  const $categoryExpandedState = useStore(categoryExpandedState);
  const [menuPosition, setMenuPosition] = useState(null);

  useEffect(() => {
    // activeFeedId is set only for the category that contains the active feed.
    if (activeFeedId != null) {
      updateCategoryExpandState(category.id, true);
      // 滚动到活动的 feed
      const feedItem = document.querySelector(".active-feed");
      feedItem?.scrollIntoView({ behavior: "instant", block: "nearest" });
    }
  }, [activeFeedId, category.id]);

  const handleContextMenu = (e) => {
    e.preventDefault();
    setMenuPosition({
      x: e.clientX,
      y: e.clientY,
      // The item carries the chevron and count; only its row (the link's
      // box) lifts, not the feeds nested under it.
      anchor: e.currentTarget.closest('[data-sidebar="menu-item"]') || e.currentTarget,
      row: e.currentTarget,
    });
  };

  const closeContextMenu = () => setMenuPosition(null);

  return (
    <Collapsible
      key={category.id}
      open={$categoryExpandedState[category.id] ?? defaultExpandCategory}
      onOpenChange={(open) => updateCategoryExpandState(category.id, open)}
    >
      <SidebarMenuItem key={`menu-${category.id}`}>
        <SidebarMenuButton
          isActive={active}
          asChild
        >
          <Link
            to={`/category/${category.id}`}
            onClick={() => isMobile && setOpenMobile(false)}
            onContextMenu={handleContextMenu}
            className="flex-wrap gap-x-[12px] gap-y-0 pl-[44px] pr-[12px]!"
          >
            {/* At large text on a narrow sidebar the name keeps room for a few
                characters and the count moves to the next line. */}
            <span className="min-w-[min(100%,3.6em)] flex-1 truncate font-medium">{category.title}</span>
            <span className="sidebar-badge ml-auto shrink-0 tabular-nums select-none">
              {$getCategoryCount(category.id) !== 0 &&
                $getCategoryCount(category.id)}
            </span>
          </Link>
        </SidebarMenuButton>

        <CollapsibleTrigger asChild>
          <SidebarMenuAction className="sidebar-disclosure left-0 right-auto text-muted" aria-label={category.title}>
            <ChevronRight />
          </SidebarMenuAction>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <CategoryFeeds feeds={category.feeds} activeFeedId={activeFeedId} />
        </CollapsibleContent>

        {menuPosition && <ContextMenu isOpen onClose={closeContextMenu} position={menuPosition}>
          <div className="px-2 py-1.5 text-xs font-medium text-muted opacity-60 line-clamp-1">
            {category.title}
          </div>
          <ContextMenuItem
            onClick={() => {
              currentCategoryId.set(category.id.toString());
              renameModalOpen.set(true);
              closeContextMenu();
            }}
            startContent={<FolderPen className="size-4 text-muted" />}
          >
            {t("articleList.renameCategory.title")}
          </ContextMenuItem>
        </ContextMenu>}
      </SidebarMenuItem>
    </Collapsible>
  );
};

export default memo(FeedsGroupContent);
