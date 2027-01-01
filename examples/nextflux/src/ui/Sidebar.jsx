import { useListMotion } from "./useListMotion.js";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useStore } from "@nanostores/react";
import {
  Bell,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  Cloud,
  Eye,
  EyeOff,
  Folder,
  FolderOpen,
  Inbox,
  Plus,
  RefreshCw,
  Settings,
  Star,
  Sunrise,
  X,
} from "lucide-react";
import { authState } from "@/stores/authStore.js";
import { filter } from "@/stores/articleFilter.js";
import {
  categories,
  categoryExpandedState,
  feeds,
  feedsByCategory,
  totalStarredCount,
  totalUnreadCount,
  unreadCounts,
  updateCategoryExpandState,
} from "@/stores/feedsStore.js";
import { settingsState, updateSettings } from "@/stores/settingsStore.js";
import { ratioForThreshold, recordSurfaceCommit, resolveSurfaceTuning } from "@/toolbox/gesture-runtime.mjs";
import { forceSync, isSyncing, syncProgress } from "@/stores/syncStore.js";
import { todayUnread } from "@/stores/todayStore.js";
import { continuousSync } from "@/toolbox/background-state.js";
import { watchedFeeds } from "@/toolbox/feed-notifications.js";
import { SERVER_HOST } from "@/toolbox/server.mjs";
import { reducedMotion, usePanelMotion } from "./usePanelMotion.js";
import { acquireMoving } from "./readerMotion.js";
import { subscribeGestureReset } from "./gestureLifecycle.js";
import { FeedDot } from "./shared.jsx";

// Persist the scroll offset + first visible anchor across sidebar unmounts for the active account.
let sidebarScrollMemory = { account: "", top: 0, anchorKey: "", anchorOffset: 0 };
const sidebarAccountKey = (auth) => `${auth?.serverUrl || ""}|${auth?.userId || ""}`;
authState.subscribe((auth) => {
  const account = auth?.userId ? sidebarAccountKey(auth) : "";
  if (sidebarScrollMemory.account !== account) {
    sidebarScrollMemory = { account, top: 0, anchorKey: "", anchorOffset: 0 };
  }
});

const captureSidebarScroll = (node, account) => {
  if (!node) return;
  const container = node.getBoundingClientRect();
  let feedAnchor = null;
  let leafAnchor = null;
  let anyAnchor = null;
  for (const el of node.querySelectorAll("[data-row-key]")) {
    const rect = el.getBoundingClientRect();
    if (rect.height <= 0 || rect.bottom <= container.top + 1) continue;
    const key = el.getAttribute("data-row-key");
    if (!key) continue;
    const candidate = { key, offset: rect.top - container.top };
    if (!anyAnchor) anyAnchor = candidate;
    if (!leafAnchor && !el.querySelector("[data-row-key]")) leafAnchor = candidate;
    if (key.startsWith("feed-")) {
      feedAnchor = candidate;
      break;
    }
  }
  const anchor = feedAnchor || leafAnchor || anyAnchor;
  sidebarScrollMemory = {
    account,
    top: node.scrollTop,
    anchorKey: anchor?.key || "",
    anchorOffset: anchor?.offset ?? 0,
  };
};

export default function Sidebar({ open, route, nav }) {
  const $auth = useStore(authState);
  const $feedsByCategory = useStore(feedsByCategory);
  const $allFeeds = useStore(feeds);
  const $categories = useStore(categories);
  const $expandedState = useStore(categoryExpandedState);
  const $unreadCounts = useStore(unreadCounts);
  const $totalUnread = useStore(totalUnreadCount);
  const $totalStarred = useStore(totalStarredCount);
  const $todayUnread = useStore(todayUnread);
  const $settings = useStore(settingsState);
  const $isSyncing = useStore(isSyncing);
  const $syncProgress = useStore(syncProgress);
  const $continuousSync = useStore(continuousSync);
  const $watchedFeeds = useStore(watchedFeeds);
  const $filter = useStore(filter);
  const scrollRef = useRef(null);
  const restoreStateRef = useRef(null);
  const currentAccount = sidebarAccountKey($auth);

  const view = route?.view || "today";
  const activeRouteCategoryId = useMemo(() => {
    if (view === "category") return String(route?.categoryId ?? "");
    if (view === "feed") {
      const feedId = Number(route?.feedId);
      const routeFeed = $allFeeds.find((item) => Number(item.id) === feedId);
      if (routeFeed) return routeFeed.categoryId != null ? String(routeFeed.categoryId) : "uncategorized";
    }
    return "";
  }, [view, route?.categoryId, route?.feedId, $allFeeds]);
  const effectiveOpenCategoryId = useMemo(() => {
    const enabled = Object.entries($expandedState)
      .filter(([, value]) => value)
      .map(([key]) => String(key));
    if (!enabled.length) return null;
    if (activeRouteCategoryId && enabled.includes(activeRouteCategoryId)) return activeRouteCategoryId;
    return enabled[0];
  }, [$expandedState, activeRouteCategoryId]);

  const reveal = useListMotion(open);
  const { panel, dismiss } = usePanelMotion(open, nav.closeDrawer, { drawer: true });
  const swipeRef = useRef(null);
  const springTimerRef = useRef(0);
  const suppressClickUntilRef = useRef(0);

  useEffect(() => {
    if (open) return undefined;
    swipeRef.current?.releaseMoving?.();
    swipeRef.current = null;
    suppressClickUntilRef.current = 0;
    if (springTimerRef.current) {
      clearTimeout(springTimerRef.current);
      springTimerRef.current = 0;
    }
    if (panel.current) {
      panel.current.style.transition = "";
      panel.current.style.transform = "";
    }
    return undefined;
  }, [open, panel]);

  useEffect(() => () => {
    if (springTimerRef.current) clearTimeout(springTimerRef.current);
    const active = swipeRef.current;
    swipeRef.current = null;
    active?.releaseMoving?.();
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const node = panel.current;
    if (!node) return undefined;
    const onTouchStart = (event) => {
      if (event.touches.length !== 1) {
        cancelSidebarSwipe(false);
        return;
      }
      const touch = event.changedTouches[0];
      if (!touch) return;
      cancelSidebarSwipe(true);
      beginSidebarGesture("touch", touch.identifier, touch.clientX, touch.clientY, event.target);
    };
    const onTouchMove = (event) => {
      const gesture = swipeRef.current;
      if (!gesture || gesture.kind !== "touch") return;
      if (!event.touches.length) {
        cancelSidebarSwipe(true);
        return;
      }
      const touch = [...event.changedTouches].find((item) => item.identifier === gesture.id);
      if (!touch) return;
      moveSidebarGesture(gesture.id, touch.clientX, touch.clientY, event, node);
    };
    const onTouchEnd = (event) => {
      const gesture = swipeRef.current;
      if (!gesture || gesture.kind !== "touch") return;
      const touch = [...event.changedTouches].find((item) => item.identifier === gesture.id);
      if (touch) finishSidebarGesture(gesture.id, false);
    };
    const onTouchCancel = (event) => {
      const gesture = swipeRef.current;
      if (!gesture || gesture.kind !== "touch") return;
      const touch = [...event.changedTouches].find((item) => item.identifier === gesture.id);
      if (touch) finishSidebarGesture(gesture.id, true);
    };
    const onPointerEnd = (event) => {
      const gesture = swipeRef.current;
      if (gesture?.kind === "pointer" && gesture.id === event.pointerId) finishSidebarGesture(event.pointerId, false);
    };
    const onPointerCancel = (event) => {
      const gesture = swipeRef.current;
      if (gesture?.kind === "pointer" && gesture.id === event.pointerId) finishSidebarGesture(event.pointerId, true);
    };
    const unsubReset = subscribeGestureReset(() => cancelSidebarSwipe(true));
    node.addEventListener("touchstart", onTouchStart, { passive: false });
    window.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("touchend", onTouchEnd);
    window.addEventListener("touchcancel", onTouchCancel);
    window.addEventListener("pointerup", onPointerEnd);
    window.addEventListener("pointercancel", onPointerCancel);
    return () => {
      unsubReset();
      node.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", onTouchCancel);
      window.removeEventListener("pointerup", onPointerEnd);
      window.removeEventListener("pointercancel", onPointerCancel);
      const active = swipeRef.current;
      swipeRef.current = null;
      active?.releaseMoving?.();
    };
  }, [open, dismiss]);


  // Restore scrollTop before paint, then re-anchor to the first visible row
  // with a finite number of checks while feeds/fonts settle. Any real user
  // scroll (or external programmatic movement) stops the automatic restore.
  useLayoutEffect(() => {
    if (!open) {
      restoreStateRef.current?.stop?.();
      return undefined;
    }
    const node = scrollRef.current;
    if (!node) return undefined;
    const memory = sidebarScrollMemory.account === currentAccount
      ? { ...sidebarScrollMemory }
      : { top: 0, anchorKey: "", anchorOffset: 0 };
    let stopped = false;
    let attempt = 0;
    let corrections = 0;
    let rafId = 0;
    let timer = 0;
    const state = {
      active: true,
      lastTop: 0,
      stop: () => {
        if (stopped) return;
        stopped = true;
        state.active = false;
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        if (timer) {
          clearTimeout(timer);
          timer = 0;
        }
      },
    };
    restoreStateRef.current = state;
    node.scrollTop = memory.top;
    state.lastTop = node.scrollTop;

    const applyAnchor = () => {
      if (stopped) return;
      const escaped = window.CSS?.escape ? CSS.escape(memory.anchorKey) : String(memory.anchorKey).replace(/"/g, '\\"');
      const anchor = node.querySelector(`[data-row-key="${escaped}"]`);
      if (!anchor) return;
      const offset = anchor.getBoundingClientRect().top - node.getBoundingClientRect().top;
      const delta = offset - memory.anchorOffset;
      if (Math.abs(delta) > 8 && corrections < 3) {
        corrections += 1;
        node.scrollTop = Math.max(0, node.scrollTop + delta);
        state.lastTop = node.scrollTop;
      }
    };

    const schedule = (delay) => {
      if (stopped || attempt >= 8) {
        state.active = false;
        return;
      }
      const run = () => {
        rafId = 0;
        timer = 0;
        if (stopped) return;
        attempt += 1;
        applyAnchor();
        if (attempt < 8) schedule(attempt === 1 ? 80 : Math.min(220, 120 + attempt * 20));
        else state.active = false;
      };
      if (delay === 0) rafId = requestAnimationFrame(run);
      else timer = setTimeout(run, delay);
    };

    if (memory.anchorKey) schedule(0);
    else state.active = false;

    const stopOnUser = () => state.stop();
    node.addEventListener("wheel", stopOnUser, { passive: true });
    node.addEventListener("touchstart", stopOnUser, { passive: true });
    node.addEventListener("pointerdown", stopOnUser, { passive: true });
    node.addEventListener("keydown", stopOnUser);
    return () => {
      state.stop();
      node.removeEventListener("wheel", stopOnUser);
      node.removeEventListener("touchstart", stopOnUser);
      node.removeEventListener("pointerdown", stopOnUser);
      node.removeEventListener("keydown", stopOnUser);
      if (restoreStateRef.current === state) restoreStateRef.current = null;
    };
  }, [open, currentAccount]);

  useEffect(() => {
    if (!open) return undefined;
    const node = scrollRef.current;
    if (!node) return undefined;
    const onScroll = () => {
      const state = restoreStateRef.current;
      if (state?.active) {
        if (Math.abs(node.scrollTop - state.lastTop) > 1) {
          state.stop();
          captureSidebarScroll(node, currentAccount);
        }
        return;
      }
      captureSidebarScroll(node, currentAccount);
    };
    node.addEventListener("scroll", onScroll, { passive: true });
    return () => node.removeEventListener("scroll", onScroll);
  }, [open, currentAccount]);

  const watchedSet = useMemo(
    () => new Set(($watchedFeeds || []).map((id) => Number(id))),
    [$watchedFeeds],
  );

  // Use feedsByCategory directly; if the active unread/starred filter hides every feed
  // while subscriptions exist, fall back to visible feeds so the user can still navigate.
  // Truly empty categories stay reachable so a newly created category is not invisible.
  const categoryGroups = useMemo(() => {
    let groups = [];
    if ($feedsByCategory.length > 0) {
      groups = [...$feedsByCategory];
    } else {
      const visibleFeeds = $settings.showHiddenFeeds
        ? $allFeeds
        : $allFeeds.filter((feed) => !feed.hide_globally);
      if (visibleFeeds.length) {
        const titleMap = new Map($categories.map((cat) => [cat.id, cat.title]));
        const byId = Object.create(null);
        for (const feed of visibleFeeds) {
          const id = String(feed.categoryId || "uncategorized");
          const group = (byId[id] ??= {
            id,
            title: titleMap.has(feed.categoryId) ? titleMap.get(feed.categoryId) : "未分类",
            feeds: [],
          });
          group.feeds.push({
            ...feed,
            unreadCount: $unreadCounts[feed.id] || 0,
          });
        }
        groups = Object.values(byId);
      }
    }
    const fedCategoryIds = new Set($allFeeds.map((feed) => String(feed.categoryId ?? "uncategorized")));
    for (const cat of $categories) {
      const id = String(cat.id);
      if (!fedCategoryIds.has(id) && !groups.some((group) => String(group.id) === id)) {
        groups.push({ id, title: cat.title, feeds: [] });
      }
    }
    const categoryOrder = new Map(($categories || []).map((category, index) => [String(category.id), index]));
    return groups.sort((a, b) => {
      const ai = categoryOrder.has(String(a.id)) ? categoryOrder.get(String(a.id)) : Number.MAX_SAFE_INTEGER;
      const bi = categoryOrder.has(String(b.id)) ? categoryOrder.get(String(b.id)) : Number.MAX_SAFE_INTEGER;
      return ai === bi ? a.title.localeCompare(b.title) : ai - bi;
    });
  }, [$feedsByCategory, $allFeeds, $categories, $unreadCounts, $settings.showHiddenFeeds]);

  if (!open) return null;

  const roundIcon = $settings.feedIconShape === "circle";
  const displayUser = $auth.username || "Miniflux";
  const avatarChar = displayUser.trim().slice(0, 1).toUpperCase() || "N";
  let serverLabel = SERVER_HOST;
  if ($auth.serverUrl) {
    try {
      serverLabel = new URL($auth.serverUrl).host;
    } catch {
      serverLabel = $auth.serverUrl;
    }
  }

  const isCategoryExpanded = (catId) => {
    if ($settings.defaultExpandCategory) {
      return Object.hasOwn($expandedState, catId) ? Boolean($expandedState[catId]) : true;
    }
    return effectiveOpenCategoryId != null && String(catId) === effectiveOpenCategoryId;
  };

  const toggleCategory = (catId) => {
    updateCategoryExpandState(catId, !isCategoryExpanded(catId), {
      exclusive: !$settings.defaultExpandCategory,
    });
  };

  const handleManualSync = () => {
    if ($isSyncing) return;
    void forceSync().catch(() => {});
  };

  const sidebarMotionOff = () => reducedMotion()
    || document.documentElement.dataset.nfPerf === "true"
    || document.documentElement.dataset.nfPerfTier === "extreme";

  const clearSpringTimer = () => {
    if (springTimerRef.current) {
      clearTimeout(springTimerRef.current);
      springTimerRef.current = 0;
    }
  };

  const restoreSidebar = (immediate = false) => {
    clearSpringTimer();
    const node = panel.current;
    if (!node) return;
    if (immediate || sidebarMotionOff()) {
      node.style.transition = "none";
      node.style.transform = "";
      return;
    }
    node.style.transition = "transform 320ms var(--sp-press-release)";
    node.style.transform = "translate3d(0,0,0)";
    springTimerRef.current = setTimeout(() => {
      springTimerRef.current = 0;
      if (panel.current) {
        panel.current.style.transition = "none";
        panel.current.style.transform = "";
      }
    }, 300);
  };

  const cancelSidebarSwipe = (immediate = false) => {
    const active = swipeRef.current;
    swipeRef.current = null;
    active?.releaseMoving?.();
    if (!immediate && !active) return;
    if (!immediate && active?.axis === "x") {
      suppressClickUntilRef.current = performance.now() + 380;
    } else if (immediate) {
      suppressClickUntilRef.current = 0;
    }
    restoreSidebar(immediate);
  };

  const beginSidebarGesture = (kind, id, clientX, clientY, target) => {
    if (swipeRef.current) {
      cancelSidebarSwipe(true);
    }
    if (target?.closest?.("pre, table, input, textarea, select, [role='slider']")) return;
    const node = panel.current;
    if (!node) return;
    clearSpringTimer();
    node.style.transition = "none";
    node.style.transform = "";
    swipeRef.current = {
      kind,
      id,
      startX: clientX,
      startY: clientY,
      lastTime: performance.now(),
      velocity: 0,
      axis: "",
      x: 0,
      width: node.clientWidth || 300,
      tuning: resolveSurfaceTuning("sidebarClose"),
      releaseMoving: null,
    };
  };

  const moveSidebarGesture = (id, clientX, clientY, event, captureTarget) => {
    const gesture = swipeRef.current;
    if (!gesture || gesture.id !== id) return;
    const dx = gesture.startX - clientX;
    const dy = clientY - gesture.startY;
    if (!gesture.axis) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < gesture.tuning.axisLockPx) return;
      if (dx > 0 && dx > Math.abs(dy) * 1.25) {
        gesture.axis = "x";
        gesture.releaseMoving = acquireMoving();
        if (gesture.kind === "pointer") {
          try {
            captureTarget?.setPointerCapture?.(gesture.id);
          } catch { /* Synthetic pointer events have no capturable target. */ }
        }
      } else {
        swipeRef.current = null;
        gesture.releaseMoving?.();
        return;
      }
    }
    if (event?.cancelable) event.preventDefault();
    const x = Math.max(0, Math.min(gesture.width, dx));
    const now = performance.now();
    const dt = Math.max(1, now - gesture.lastTime);
    gesture.velocity = (x - gesture.x) / dt;
    gesture.lastTime = now;
    gesture.x = x;
    const node = panel.current;
    if (node) {
      node.style.transition = "none";
      node.style.transform = `translate3d(${-x.toFixed(1)}px,0,0)`;
    }
  };

  const finishSidebarGesture = (id, cancelled) => {
    const gesture = swipeRef.current;
    if (!gesture || gesture.id !== id) return;
    swipeRef.current = null;
    gesture.releaseMoving?.();
    if (gesture.axis !== "x") return;
    suppressClickUntilRef.current = performance.now() + 380;
    const node = panel.current;
    if (!node) return;
    const motionOff = sidebarMotionOff();
    const tuning = gesture.tuning;
    const threshold = tuning.sidebarDismissThreshold(gesture.width);
    const fastFlick = gesture.x > 50 * tuning.scale && gesture.velocity > tuning.backFlickVelocity;
    const commit = !cancelled && (gesture.x > threshold || fastFlick);
    if (commit) {
      recordSurfaceCommit("sidebarClose", {
        ratio: ratioForThreshold(gesture.x, threshold),
        velocity: gesture.velocity,
      });
      clearSpringTimer();
      node.style.transition = "none";
      if (motionOff) {
        node.style.transform = "";
        dismiss();
        return;
      }
      dismiss();
      node.style.transform = "";
      return;
    }
    restoreSidebar(false);
  };

  const startSidebarSwipe = (event) => {
    if (event.pointerType === "touch") return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (swipeRef.current) {
      cancelSidebarSwipe(true);
      return;
    }
    if (!event.isPrimary) return;
    beginSidebarGesture("pointer", event.pointerId, event.clientX, event.clientY, event.target);
  };
  const moveSidebarSwipe = (event) => {
    const gesture = swipeRef.current;
    if (!gesture || gesture.kind !== "pointer" || gesture.id !== event.pointerId) return;
    moveSidebarGesture(event.pointerId, event.clientX, event.clientY, event, event.currentTarget);
  };
  const onSidebarPointerUp = (event) => {
    if (swipeRef.current?.kind === "pointer" && swipeRef.current.id === event.pointerId) finishSidebarGesture(event.pointerId, false);
  };
  const onSidebarPointerCancel = (event) => {
    if (swipeRef.current?.kind === "pointer" && swipeRef.current.id === event.pointerId) finishSidebarGesture(event.pointerId, true);
  };
  const onSidebarLostCapture = (event) => {
    if (swipeRef.current?.kind === "pointer" && swipeRef.current.id === event.pointerId) finishSidebarGesture(event.pointerId, true);
  };
  const onSidebarClickCapture = (event) => {
    const scrollNode = scrollRef.current;
    if (scrollNode) captureSidebarScroll(scrollNode, currentAccount);
    if (performance.now() >= suppressClickUntilRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    suppressClickUntilRef.current = 0;
  };

  return (
    <div
      className="veil"
      onClick={(e) => {
        if (e.target === e.currentTarget) dismiss();
      }}
    >
      <aside
        ref={panel}
        className="sidebar"
        role="dialog"
        aria-modal="true"
        aria-label="订阅侧栏"
        style={{ touchAction: "pan-y" }}
        onPointerDown={startSidebarSwipe}
        onPointerMove={moveSidebarSwipe}
        onPointerUp={onSidebarPointerUp}
        onPointerCancel={onSidebarPointerCancel}
        onLostPointerCapture={onSidebarLostCapture}
        onClickCapture={onSidebarClickCapture}
      >
        <header className="sbHead">
          <span className="sbLogo" aria-hidden="true">N</span>
          <strong>NextFlux</strong>
          <span className="flexSpacer" />
          <button
            type="button"
            className="sbIconBtn"
            aria-label="收起订阅栏"
            onClick={dismiss}
          >
            <X size={18} />
          </button>
        </header>

        <div className="sbScroll" ref={scrollRef}>
          <button
            type="button"
            ref={reveal} data-row-key="today"
            className={`navline${view === "today" ? " active" : ""}`}
            aria-current={view === "today" ? "page" : undefined}
            onClick={() => {
              nav.goToday();
              nav.closeDrawer();
            }}
          >
            <CalendarDays size={19} />
            <span>今日</span>
            <small>{$todayUnread > 0 ? $todayUnread : ""}</small>
          </button>

          <button
            type="button"
            ref={reveal} data-row-key="all"
            className={`navline${view === "all" ? " active" : ""}`}
            aria-current={view === "all" ? "page" : undefined}
            onClick={() => {
              nav.goAll();
              nav.closeDrawer();
            }}
          >
            <Inbox size={19} />
            <span>{$filter === "all" ? "全部文章" : "全部未读"}</span>
            <small>{$filter !== "all" && $totalUnread > 0 ? $totalUnread : ""}</small>
          </button>

          <button
            type="button"
            ref={reveal} data-row-key="starred"
            className={`navline${view === "starred" ? " active" : ""}`}
            aria-current={view === "starred" ? "page" : undefined}
            onClick={() => {
              nav.goStarred();
              nav.closeDrawer();
            }}
          >
            <Star size={19} />
            <span>收藏</span>
            <small>{$totalStarred > 0 ? $totalStarred : ""}</small>
          </button>

          <button
            type="button"
            ref={reveal} data-row-key="board"
            className={`navline${view === "board" ? " active" : ""}`}
            aria-current={view === "board" ? "page" : undefined}
            onClick={() => {
              nav.goBoard();
              nav.closeDrawer();
            }}
          >
            <Sunrise size={19} />
            <span>今日看板</span>
            <small />
          </button>

          <div className="sbSec">
            <span>订阅</span>
            <button
              type="button"
              className="sbIconBtn"
              aria-label="新增订阅或分类"
              onClick={() => {
                nav.closeDrawer();
                nav.openModal("addMenu");
              }}
            >
              <Plus size={18} />
            </button>
          </div>

          {categoryGroups.map((cat) => {
            const expanded = isCategoryExpanded(cat.id);
            const catActive = view === "category" && String(route?.categoryId) === String(cat.id);
            const catUnread = cat.feeds.reduce((sum, feed) => sum + ($unreadCounts[feed.id] || 0), 0);
            return (
              <section ref={reveal} data-row-key={`category-${cat.id}`} key={cat.id}>
                <div className="branchRow">
                  <button
                    type="button"
                    className={`navline${catActive ? " active" : ""}`}
                    aria-current={catActive ? "page" : undefined}
                    onClick={() => {
                      if (cat.id === "uncategorized") {
                        toggleCategory(cat.id);
                      } else {
                        nav.goCategory(Number(cat.id));
                        nav.closeDrawer();
                      }
                    }}
                  >
                    {expanded ? <FolderOpen size={18} /> : <Folder size={18} />}
                    <span>{cat.title}</span>
                    <small>{catUnread > 0 ? catUnread : ""}</small>
                  </button>
                  <button
                    type="button"
                    className="sbIconBtn"
                    aria-label={expanded ? `收起${cat.title}` : `展开${cat.title}`}
                    aria-expanded={expanded}
                    onClick={() => toggleCategory(cat.id)}
                  >
                    {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                  </button>
                </div>

                {expanded && cat.feeds.map((feed) => {
                  const feedActive = view === "feed" && Number(route?.feedId) === Number(feed.id);
                  const feedUnread = $unreadCounts[feed.id] || 0;
                  return (
                    <button
                      type="button"
                      key={feed.id}
                      ref={reveal} data-row-key={`feed-${feed.id}`}
                      className={`navline sub${feedActive ? " active" : ""}`}
                      aria-current={feedActive ? "page" : undefined}
                      onClick={() => {
                        nav.goFeed(feed.id);
                        nav.closeDrawer();
                      }}
                    >
                      <FeedDot feedId={feed.id} title={feed.title} round={roundIcon} gray={Boolean($settings.useGrayIcon)} />
                      <span>{feed.title}</span>
                      {watchedSet.has(Number(feed.id)) && (
                        <Bell size={13} style={{ color: "var(--muted)", flex: "none" }} aria-hidden="true" />
                      )}
                      <small>{feedUnread > 0 ? feedUnread : ""}</small>
                    </button>
                  );
                })}
              </section>
            );
          })}

          <div className="sbSec">
            <span>管理</span>
          </div>

          <button
            type="button"
            className="navline"
            onClick={() => {
              nav.closeDrawer();
              nav.openModal("notifications");
            }}
          >
            <Bell size={18} />
            <span>更新通知</span>
            <small>{$watchedFeeds.length > 0 ? `${$watchedFeeds.length} 个` : ""}</small>
          </button>

          <button
            type="button"
            className="navline"
            onClick={() => {
              nav.closeDrawer();
              nav.openModal("sync");
            }}
          >
            <Cloud size={18} />
            <span>后台同步</span>
            <small>{$continuousSync ? "已开启" : "已关闭"}</small>
          </button>

          <button
            type="button"
            className="navline"
            onClick={() => void updateSettings({ showHiddenFeeds: !$settings.showHiddenFeeds })}
          >
            {$settings.showHiddenFeeds ? <Eye size={18} /> : <EyeOff size={18} />}
            <span>隐藏订阅</span>
            <small>{$settings.showHiddenFeeds ? "显示中" : "已隐藏"}</small>
          </button>
        </div>

        <footer className="sbFoot">
          <button
            type="button"
            className="accountBtn"
            onClick={() => {
              nav.closeDrawer();
              nav.openModal("account");
            }}
          >
            <span className="avatar" aria-hidden="true">{avatarChar}</span>
            <span className="accountMeta">
              <strong>{displayUser}</strong>
              <small>{$isSyncing ? ($syncProgress || "正在同步…") : serverLabel}</small>
            </span>
          </button>

          <button
            type="button"
            className="sbIconBtn"
            aria-label="立即同步"
            disabled={$isSyncing}
            onClick={handleManualSync}
          >
            <RefreshCw
              size={17}
              style={$isSyncing ? { animation: "v2Spin 0.8s linear infinite" } : undefined}
            />
          </button>

          <button
            type="button"
            className="sbIconBtn"
            aria-label="设置"
            onClick={() => {
              nav.closeDrawer();
              nav.openSettings();
            }}
          >
            <Settings size={18} />
          </button>
        </footer>
      </aside>
    </div>
  );
}
