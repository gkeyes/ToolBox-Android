import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStore } from "@nanostores/react";
import { Toaster, toast } from "sonner";
import { CircleCheck, CircleX, Info, Loader2, TriangleAlert } from "lucide-react";

import { authState } from "@/stores/authStore.js";
import { currentThemeMode } from "@/stores/themeStore.js";
import { effectivePerformanceMode, effectivePerformanceTier, settingsState } from "@/stores/settingsStore.js";
import { loadFeeds } from "@/stores/feedsStore.js";
import { filter } from "@/stores/articleFilter.js";
import { activeArticle } from "@/stores/articlesStore.js";
import { lastSync, startAutoSync, stopAutoSync } from "@/stores/syncStore.js";
import { getLastSyncTime } from "@/db/storage.js";
import { watchToday } from "@/stores/todayStore.js";
import { watchMerges } from "@/stores/todayMerge.js";
import { watchBacklog } from "@/stores/backlog.js";
import { checkIntegrations } from "@/stores/basicInfoStore.js";
import { selectSettings } from "@/lib/selectSettings.mjs";
import { getFontFamilyValue, preloadLikelyFont } from "@/lib/fontLoader.js";
import { initializeBackground } from "@/toolbox/background.js";
import { restoreFeedNotifications } from "@/toolbox/feed-notifications.js";
import { registerBackHandler } from "@/toolbox/systemBack.js";

import LoginView from "@/ui/LoginView.jsx";
import Sidebar from "@/ui/Sidebar.jsx";
import ListView from "@/ui/ListView.jsx";
import { slideReader } from "@/ui/readerMotion.js";
import { subscribeGestureReset } from "@/ui/gestureLifecycle.js";
import ReaderView from "@/ui/ReaderView.jsx";
import SearchView from "@/ui/SearchView.jsx";
import { LazyBackFallback, LazyChunkBoundary } from "@/ui/shared.jsx";
import { useSwipeBack } from "@/ui/useSwipeBack.js";

const BoardView = lazy(() => import("@/ui/BoardView.jsx"));
const SettingsSheet = lazy(() => import("@/ui/SettingsSheet.jsx"));
const Modals = lazy(() => import("@/ui/Modals.jsx"));

const appSettings = selectSettings(settingsState, [
  "syncInterval",
  "reduceMotion",
  "fontFamily",
  "fontSize",
  "lineHeight",
  "maxWidth",
  "titleFontSize",
]);

const DUAL_PANE_QUERY = "(min-width: 720px)";
const EMPTY_MODAL = { name: "", payload: null };

function parseRouteFromHash(hash = "") {
  const raw = String(hash || "").replace(/^#/, "").split("?")[0] || "/today";
  const [listPart, articlePart] = raw.split("/article/");
  const base = (listPart || "").replace(/\/+$/, "") || "/today";
  const parsedArticleId = articlePart ? Number(articlePart.split("/")[0]) : null;
  const articleId = Number.isSafeInteger(parsedArticleId) && parsedArticleId > 0 ? parsedArticleId : null;

  if (base === "/today") {
    return { view: "today", feedId: null, categoryId: null, articleId };
  }
  if (base === "/all" || base === "") {
    return { view: "all", feedId: null, categoryId: null, articleId };
  }
  if (base === "/starred") {
    return { view: "starred", feedId: null, categoryId: null, articleId };
  }
  if (base === "/board") {
    return { view: "board", feedId: null, categoryId: null, articleId };
  }
  if (base === "/search") {
    return { view: "search", feedId: null, categoryId: null, articleId };
  }
  const feedMatch = /^\/feed\/(\d+)$/.exec(base);
  if (feedMatch) {
    return { view: "feed", feedId: Number(feedMatch[1]), categoryId: null, articleId };
  }
  const catMatch = /^\/category\/([^/]+)$/.exec(base);
  if (catMatch) {
    const rawCat = decodeURIComponent(catMatch[1]);
    const numeric = Number(rawCat);
    const categoryId = Number.isSafeInteger(numeric) && String(numeric) === rawCat ? numeric : rawCat;
    return { view: "category", feedId: null, categoryId, articleId };
  }
  return { view: "today", feedId: null, categoryId: null, articleId };
}

function routeToHash(route) {
  let base = "/today";
  if (route.view === "all") base = "/all";
  else if (route.view === "starred") base = "/starred";
  else if (route.view === "board") base = "/board";
  else if (route.view === "search") base = "/search";
  else if (route.view === "feed" && route.feedId != null) base = `/feed/${route.feedId}`;
  else if (route.view === "category" && route.categoryId != null) base = `/category/${encodeURIComponent(String(route.categoryId))}`;
  return route.articleId != null ? `#${base}/article/${route.articleId}` : `#${base}`;
}

function useDualPane() {
  const [dual, setDual] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia(DUAL_PANE_QUERY).matches : false,
  );
  useEffect(() => {
    const mq = window.matchMedia(DUAL_PANE_QUERY);
    const onChange = (e) => setDual(e.matches);
    setDual(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return dual;
}

function AppToaster() {
  const mode = useStore(currentThemeMode);
  return (
    <Toaster
      theme={mode}
      position="bottom-center"
      offset={{ bottom: 0 }}
      mobileOffset={{ bottom: 0 }}
      icons={{
        loading: <Loader2 size={16} className="v2-spin sm" style={{ border: "none", color: "var(--accent)" }} />,
        success: <CircleCheck size={16} style={{ color: "var(--success)" }} />,
        info: <Info size={16} style={{ color: "var(--accent)" }} />,
        warning: <TriangleAlert size={16} style={{ color: "var(--gold)" }} />,
        error: <CircleX size={16} style={{ color: "var(--danger)" }} />,
      }}
      toastOptions={{
        className: "nf-toast",
        style: {
          fontFamily: "var(--font-sans)",
          fontSize: "14px",
        },
      }}
    />
  );
}

function AuthenticatedShell({ userId }) {
  const settings = useStore(appSettings);
  const perfTier = useStore(effectivePerformanceTier);
  const perfMode = useStore(effectivePerformanceMode);
  const isDualPane = useDualPane();

  const [route, setRoute] = useState(() => parseRouteFromHash(window.location.hash));
  const [articles, setArticles] = useState([]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [settingsSheet, setSettingsSheet] = useState({ open: false, initialTab: null });
  const [modal, setModal] = useState(EMPTY_MODAL);
  const [backgroundReady, setBackgroundReady] = useState(false);

  const stageRef = useRef(null);
  const readerPaneRef = useRef(null);
  const prevArticleIdRef = useRef(route.articleId);
  const routeRef = useRef(route);
  routeRef.current = route;
  const readerExit = useRef(null);
  const routeToastKeyRef = useRef(null);
  const hasOpenedSettingsRef = useRef(false);
  const hasOpenedModalRef = useRef(false);
  if (settingsSheet.open) hasOpenedSettingsRef.current = true;
  if (modal.name) hasOpenedModalRef.current = true;
  // Keep the user's explicit global filter separate from the dedicated Starred
  // route override (ListView temporarily writes starred while on #/starred).
  // A manually chosen 收藏 filter must survive normal hash/navigation changes;
  // only leaving the dedicated Starred route restores the user's own choice.
  const userFilterRef = useRef(filter.get());
  useEffect(() => filter.subscribe((value) => {
    if (routeRef.current.view === "starred" && value === "starred") return;
    userFilterRef.current = value;
  }), []);
  const clearStarredRouteOverride = useCallback((nextView) => {
    if (routeRef.current.view !== "starred" || nextView === "starred") return;
    const current = filter.get();
    if (current === "starred") filter.set(userFilterRef.current || "unread");
    else userFilterRef.current = current;
  }, []);
  const motionDisabledRef = useRef(false);
  motionDisabledRef.current = Boolean(settings.reduceMotion) || perfMode || perfTier === "extreme"
    || Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);

  // Sync route -> window.location.hash (keeps syncStore article protection & deep links working).
  useEffect(() => {
    const nextHash = routeToHash(route);
    if (window.location.hash !== nextHash) {
      window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}${nextHash}`);
    }
  }, [route]);

  // Listen for external hash changes (e.g., tapped feed notifications).
  useEffect(() => {
    const onHash = () => {
      const parsed = parseRouteFromHash(window.location.hash);
      const current = routeRef.current;
      clearStarredRouteOverride(parsed.view);
      if (current.view !== parsed.view || current.feedId !== parsed.feedId || current.categoryId !== parsed.categoryId) {
        setArticles((prev) => (prev.length ? [] : prev));
      }
      setRoute((prev) => (
        prev.view === parsed.view
        && prev.feedId === parsed.feedId
        && prev.categoryId === parsed.categoryId
        && prev.articleId === parsed.articleId
          ? prev
          : parsed
      ));
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [clearStarredRouteOverride]);

  // Backend watchers & initial hydration for this authenticated session.
  useEffect(() => {
    if (!lastSync.get()) {
      const saved = getLastSyncTime();
      if (saved) lastSync.set(saved);
    }
    const stopToday = watchToday();
    const stopMerges = watchMerges();
    const stopBacklog = watchBacklog();
    void loadFeeds();
    void checkIntegrations();
    void restoreFeedNotifications().catch(() => {});
    import("@/toolbox/board/historyStore.js")
      .then(({ initializeBoardHistory }) => initializeBoardHistory().catch(() => {}))
      .catch(() => {});
    const boardWarmupTimer = window.setTimeout(() => {
      void import("@/toolbox/board/boardStore.js").catch(() => {});
    }, 2500);

    let mounted = true;
    initializeBackground().then(
      () => { if (mounted) setBackgroundReady(true); },
      () => { if (mounted) setBackgroundReady(true); },
    );

    return () => {
      mounted = false;
      window.clearTimeout(boardWarmupTimer);
      stopToday();
      stopMerges();
      stopBacklog();
    };
  }, [userId]);

  // Auto sync lifecycle after background runtime check completes.
  useEffect(() => {
    if (!backgroundReady) return undefined;
    if (!authState.get().userId) return undefined;
    startAutoSync();
    return () => stopAutoSync();
  }, [backgroundReady, settings.syncInterval, userId]);

  // Apply root typography defaults and stream online reading fonts when needed.
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--reader-font", getFontFamilyValue(settings.fontFamily));
    root.style.setProperty("--reader-size", `${settings.fontSize || 16}px`);
    root.style.setProperty("--reader-leading", String(settings.lineHeight || 1.8));
    root.style.setProperty("--reader-measure", `${settings.maxWidth || 65}ch`);
    root.style.setProperty("--reader-title-scale", String(settings.titleFontSize || 1.52));
    if (settings.fontFamily && settings.fontFamily !== "system-ui") {
      preloadLikelyFont(settings.fontFamily);
    }
  }, [settings.fontFamily, settings.fontSize, settings.lineHeight, settings.maxWidth, settings.titleFontSize]);

  // Install the push before first paint. Changing article in place keeps
  // the existing pane, and a pending exit belongs only to the original route.
  useLayoutEffect(() => {
    const prevId = prevArticleIdRef.current;
    prevArticleIdRef.current = route.articleId;
    const pane = readerPaneRef.current;
    const entrance = pane && !isDualPane && prevId == null && pane.animate && !motionDisabledRef.current
      ? slideReader(pane, 1, 0, 280) : null;
    return () => {
      entrance?.cancel();
      readerExit.current?.dispose();
    };
  }, [route.articleId, route.view, route.feedId, route.categoryId, isDualPane]);

  useEffect(() => subscribeGestureReset(() => readerExit.current?.finish()), []);

  useEffect(() => {
    const nextKey = `${route.view}|${route.feedId ?? ""}|${route.categoryId ?? ""}|${route.articleId ?? ""}`;
    if (routeToastKeyRef.current == null) {
      routeToastKeyRef.current = nextKey;
      return;
    }
    if (routeToastKeyRef.current === nextKey) return;
    routeToastKeyRef.current = nextKey;
    toast.dismiss();
  }, [route.view, route.feedId, route.categoryId, route.articleId]);

  const closeArticle = useCallback(() => {
    const from = routeRef.current;
    if (from.articleId == null || readerExit.current) return;
    const finish = () => {
      if (routeRef.current !== from) return;
      if (Number(activeArticle.get()?.id) === from.articleId) activeArticle.set(null);
      setRoute((prev) => (prev === from ? { ...prev, articleId: null } : prev));
    };
    const pane = readerPaneRef.current;
    window.getSelection?.()?.removeAllRanges?.();
    toast.dismiss();
    if (!pane?.animate || motionDisabledRef.current || window.matchMedia(DUAL_PANE_QUERY).matches) {
      finish();
      return;
    }
    const rect = pane.getBoundingClientRect();
    const start = Math.max(0, Math.min(1, rect.left / (rect.width || 1)));
    const duration = Math.max(95, Math.round(220 * (1 - start)));
    const motion = slideReader(pane, start, 1, duration);
    let timer = 0;
    let settled = false;
    const exit = {
      finish() {
        if (readerExit.current !== exit || settled) return;
        settled = true;
        window.clearTimeout(timer);
        finish();
      },
      dispose() {
        if (readerExit.current !== exit) return;
        readerExit.current = null;
        window.clearTimeout(timer);
        motion.cancel();
        pane.inert = false;
        // An interrupted exit must still complete the close the user already
        // committed to; finish() itself guards on route identity, so a
        // navigation to another article in the meantime stays a no-op.
        if (!settled) {
          settled = true;
          finish();
        }
      },
    };
    readerExit.current = exit;
    pane.inert = true;
    timer = window.setTimeout(exit.finish, duration + 180);
    motion.finished.then(exit.finish, exit.finish);
  }, []);

  const resetSequence = useCallback(() => {
    setArticles((prev) => (prev.length ? [] : prev));
  }, []);

  const resetSequenceIfViewChanged = useCallback((next) => {
    const current = routeRef.current;
    if (current.view !== next.view || current.feedId !== next.feedId || current.categoryId !== next.categoryId) {
      resetSequence();
    }
  }, [resetSequence]);

  const nav = useMemo(() => ({
    goToday: () => {
      clearStarredRouteOverride("today");
      setDrawerOpen(false);
      activeArticle.set(null);
      resetSequenceIfViewChanged({ view: "today", feedId: null, categoryId: null });
      setRoute({ view: "today", feedId: null, categoryId: null, articleId: null });
    },
    goAll: () => {
      clearStarredRouteOverride("all");
      setDrawerOpen(false);
      activeArticle.set(null);
      resetSequenceIfViewChanged({ view: "all", feedId: null, categoryId: null });
      setRoute({ view: "all", feedId: null, categoryId: null, articleId: null });
    },
    goStarred: () => {
      clearStarredRouteOverride("starred");
      setDrawerOpen(false);
      activeArticle.set(null);
      resetSequenceIfViewChanged({ view: "starred", feedId: null, categoryId: null });
      setRoute({ view: "starred", feedId: null, categoryId: null, articleId: null });
    },
    goFeed: (feedId) => {
      const id = Number(feedId);
      const nextFeedId = Number.isFinite(id) ? id : feedId;
      clearStarredRouteOverride("feed");
      setDrawerOpen(false);
      activeArticle.set(null);
      resetSequenceIfViewChanged({ view: "feed", feedId: nextFeedId, categoryId: null });
      setRoute({ view: "feed", feedId: nextFeedId, categoryId: null, articleId: null });
    },
    goCategory: (categoryId) => {
      clearStarredRouteOverride("category");
      setDrawerOpen(false);
      activeArticle.set(null);
      resetSequenceIfViewChanged({ view: "category", feedId: null, categoryId });
      setRoute({ view: "category", feedId: null, categoryId, articleId: null });
    },
    goBoard: () => {
      clearStarredRouteOverride("board");
      setDrawerOpen(false);
      activeArticle.set(null);
      resetSequenceIfViewChanged({ view: "board", feedId: null, categoryId: null });
      setRoute({ view: "board", feedId: null, categoryId: null, articleId: null });
    },
    goSearch: () => {
      clearStarredRouteOverride("search");
      setDrawerOpen(false);
      activeArticle.set(null);
      resetSequenceIfViewChanged({ view: "search", feedId: null, categoryId: null });
      setRoute({ view: "search", feedId: null, categoryId: null, articleId: null });
    },
    openArticle: (articleOrId, expectedArticleId) => {
      const id = typeof articleOrId === "object" && articleOrId !== null ? Number(articleOrId.id) : Number(articleOrId);
      if (!Number.isSafeInteger(id) || id <= 0 || readerExit.current) return false;
      if (expectedArticleId != null && routeRef.current.articleId !== expectedArticleId) return false;
      setDrawerOpen(false);
      setRoute((prev) => {
        if (expectedArticleId != null && prev.articleId !== expectedArticleId) return prev;
        return prev.articleId === id ? prev : { ...prev, articleId: id };
      });
      return true;
    },
    closeArticle,
    openDrawer: () => setDrawerOpen(true),
    closeDrawer: () => setDrawerOpen(false),
    openSettings: (initialTab = null) => {
      setDrawerOpen(false);
      setSettingsSheet({ open: true, initialTab: typeof initialTab === "string" ? initialTab : null });
    },
    openModal: (name, payload = null) => {
      setDrawerOpen(false);
      setModal({ name: name || "", payload });
    },
  }), [clearStarredRouteOverride, closeArticle, resetSequence, resetSequenceIfViewChanged]);

  useSwipeBack(stageRef, { route, drawerOpen, nav });

  // System back for Board at low layer so Reader & Sheets win (SearchView registers its own).
  useEffect(() => {
    if (route.articleId != null) return undefined;
    if (route.view !== "board") return undefined;
    return registerBackHandler(() => nav.goToday(), -10);
  }, [route.view, route.articleId, nav]);

  // Desktop/tablet keyboard shortcuts (Escape, /, j, k).
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
      if (drawerOpen || settingsSheet.open || modal.name) return;
      if (document.querySelector(".sheetVeil, .lightbox, dialog[open]")) return;
      const target = e.target;
      if (target?.closest?.("input, textarea, select, [contenteditable]")) return;
      if (e.key === "Escape" && route.articleId != null) {
        e.preventDefault();
        nav.closeArticle();
        return;
      }
      if (e.key === "/") {
        e.preventDefault();
        nav.goSearch();
        return;
      }
      if (route.articleId != null && (e.key === "j" || e.key === "k") && articles.length > 1) {
        const idx = articles.findIndex((a) => Number(a?.id) === Number(route.articleId));
        if (idx < 0) return;
        const next = articles[idx + (e.key === "j" ? 1 : -1)];
        if (next?.id) {
          e.preventDefault();
          nav.openArticle(next);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drawerOpen, settingsSheet.open, modal.name, route.articleId, articles, nav]);

  const handleCloseSettings = useCallback(() => {
    setSettingsSheet({ open: false, initialTab: null });
  }, []);

  const handleCloseModal = useCallback(() => {
    setModal(EMPTY_MODAL);
  }, []);

  const handleSettingsOpenModal = useCallback((name, payload = null) => {
    setSettingsSheet({ open: false, initialTab: null });
    setModal({ name: name || "", payload });
  }, []);

  const hasReader = route.articleId != null;

  return (
    <div className={`nf-app${hasReader ? " has-reader" : ""}`}>
      <div className="nf-stage" ref={stageRef}>
        {route.view === "board" ? (
          <LazyChunkBoundary onDismiss={nav.goToday}>
            <Suspense fallback={<LazyBackFallback onDismiss={nav.goToday} />}>
              <BoardView nav={nav} activeArticleId={route.articleId} onArticlesChange={setArticles} />
            </Suspense>
          </LazyChunkBoundary>
        ) : route.view === "search" ? (
          <SearchView nav={nav} activeArticleId={route.articleId} onArticlesChange={setArticles} />
        ) : (
          <ListView route={route} nav={nav} onArticlesChange={setArticles} />
        )}

        {hasReader && (
          <div ref={readerPaneRef} className="nf-pane-reader">
            <ReaderView
              key={route.articleId}
              articleId={route.articleId}
              articles={articles}
              nav={nav}
              isDualPane={isDualPane}
            />
          </div>
        )}
      </div>

      <Sidebar open={drawerOpen} route={route} nav={nav} />
      {hasOpenedSettingsRef.current && (
        <LazyChunkBoundary onDismiss={handleCloseSettings}>
          <Suspense fallback={settingsSheet.open ? <LazyBackFallback onDismiss={handleCloseSettings} /> : null}>
            <SettingsSheet
              open={settingsSheet.open}
              initialTab={settingsSheet.initialTab}
              onClose={handleCloseSettings}
              onOpenModal={handleSettingsOpenModal}
            />
          </Suspense>
        </LazyChunkBoundary>
      )}
      {hasOpenedModalRef.current && (
        <LazyChunkBoundary onDismiss={handleCloseModal}>
          <Suspense fallback={modal.name ? <LazyBackFallback onDismiss={handleCloseModal} /> : null}>
            <Modals modal={modal} onClose={handleCloseModal} nav={nav} />
          </Suspense>
        </LazyChunkBoundary>
      )}
    </div>
  );
}

export default function App() {
  const auth = useStore(authState);
  const userId = auth?.userId;

  return (
    <>
      <AppToaster />
      {userId ? <AuthenticatedShell key={String(userId)} userId={userId} /> : <LoginView />}
    </>
  );
}
