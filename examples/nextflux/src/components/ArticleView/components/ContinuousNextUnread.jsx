import { openListArticle } from "@/lib/hashRoute.mjs";
import { todayOrder } from "@/toolbox/today/order.js";
import { backlogOrder } from "@/toolbox/backlog/order.js";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import { useStore } from "@nanostores/react";
import { useTranslation } from "react-i18next";
import { activeArticle, filteredArticles, imageGalleryActive } from "@/stores/articlesStore.js";
import { isModalOpen } from "@/stores/modalStore.js";
import { handleMarkRead } from "@/handlers/articleHandlers.js";
import { getArticleById } from "@/db/storage.js";
import ArticlePageContent from "./ArticlePageContent.jsx";
import { resolveSwipeDirection, shouldExcludeSwipeTarget } from "@/hooks/swipeGesture.js";
import { animateReadingValue } from "@/toolbox/reading-motion.mjs";
import { CONTINUOUS_MAX_EXTRA, CONTINUOUS_PULL_TRIGGER, continuousPageOffset, findNextUnreadArticle } from "@/toolbox/continuous-reading-motion.mjs";

export default function ContinuousNextUnread({ articleId, scrollAreaRef, surfaceRef, enabled, reduceMotion, onTransitionStateChange }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const today = useStore(todayOrder);
  const backlog = useStore(backlogOrder);
  const order = today ?? backlog?.reading ?? null;
  const stored = useStore(filteredArticles);
  const articles = order ?? stored;
  const nextUnread = useMemo(() => findNextUnreadArticle(articles, articleId, order !== null), [articles, articleId, order]);
  const nextId = nextUnread?.id == null ? null : String(nextUnread.id);
  const nextBody = nextUnread?.bodyDigest ?? nextUnread?.content;
  const nextTitle = nextUnread?.titleText ?? nextUnread?.title;
  const nextUrl = nextUnread?.url;
  const nextFeedId = nextUnread?.feedId;
  const nextPublishedAt = nextUnread?.published_at;
  // A list row can change without changing its ID. Key the prepared body by
  // the fields used in the preview, so read/star acknowledgements don't reload it.
  const nextSource = useMemo(() => nextId === null ? null : {
    id: nextId, body: nextBody, title: nextTitle, url: nextUrl, feedId: nextFeedId, publishedAt: nextPublishedAt,
  }, [nextId, nextBody, nextTitle, nextUrl, nextFeedId, nextPublishedAt]);
  const [preparedArticle, setPreparedArticle] = useState(null);
  const [handoffArticle, setHandoffArticle] = useState(null);
  const layerRef = useRef(null);
  const nextPageRef = useRef(null);
  const dockRef = useRef(null);
  const chromeRef = useRef(null);
  const realCloseRef = useRef(null);
  const hiddenCloseRef = useRef(null);
  const textRef = useRef(null);
  const hintStateRef = useRef(null);
  const rawRef = useRef(0);
  const heightRef = useRef(0);
  const gestureRef = useRef(null);
  const transitionRef = useRef(null);
  const preparedRef = useRef(null);
  const springRef = useRef(null);
  const fadeRef = useRef(null);
  const paintRafRef = useRef(0);
  const latestRef = useRef(null);

  const visibleNextArticle = handoffArticle ??
    (String(preparedArticle?.id) === nextId ? preparedArticle : nextUnread);

  useEffect(() => {
    if (handoffArticle) return;
    if (!enabled || !nextSource) {
      setPreparedArticle(null);
      return;
    }
    // Keep the last rendered version until the new one arrives. Replacing it
    // with a bodyless list row in between would flash an empty preview.
    setPreparedArticle((previous) => String(previous?.id) === nextSource.id ? previous : null);
    const promise = getArticleById(nextSource.id).catch(() => null);
    const request = { source: nextSource, promise };
    preparedRef.current = request;
    void promise.then((article) => {
      if (preparedRef.current === request && article) setPreparedArticle(article);
    });
    return () => {
      if (preparedRef.current === request) preparedRef.current = null;
    };
  }, [enabled, nextSource, handoffArticle]);

  const cancelPaint = () => {
    if (paintRafRef.current) cancelAnimationFrame(paintRafRef.current);
    paintRafRef.current = 0;
  };
  const stopSpring = () => { springRef.current?.(); springRef.current = null; };
  const setProgress = (progress) => {
    const dock = dockRef.current;
    if (!dock) return;
    const ready = progress >= 1;
    const state = !latestRef.current?.nextUnread ? "end" : ready ? "dockReady" : "nextUnread";
    if (hintStateRef.current !== state) {
      hintStateRef.current = state;
      dock.classList.toggle("ready", ready);
      if (textRef.current) textRef.current.textContent = t(`articleView.continuousReading.${state}`);
    }
    dock.style.opacity = String(Math.min(1, progress * 2));
  };
  const paint = () => {
    const page = nextPageRef.current;
    if (page) page.style.transform = `translate3d(0,${continuousPageOffset(rawRef.current, heightRef.current)}px,0)`;
    setProgress(Math.min(1, rawRef.current / CONTINUOUS_PULL_TRIGGER));
  };
  const schedulePaint = () => {
    if (paintRafRef.current) return;
    paintRafRef.current = requestAnimationFrame(() => { paintRafRef.current = 0; latestRef.current.paint(); });
  };
  const clearVisuals = () => {
    cancelPaint();
    rawRef.current = 0;
    gestureRef.current = null;
    if (layerRef.current) layerRef.current.dataset.phase = "idle";
    showRealClose();
    if (nextPageRef.current) {
      nextPageRef.current.style.transform = "translate3d(0,100%,0)";
      nextPageRef.current.style.opacity = "";
    }
    setProgress(0);
    if (!transitionRef.current) onTransitionStateChange?.(false);
  };
  // The next page slides up under the floating close button, so a copy of
  // the button stays on top of it; the real one hides meanwhile, or the two
  // glass discs would stack. Opacity, not visibility: the real button stays
  // in the accessibility tree, since the whole layer is aria-hidden.
  const hideRealClose = () => {
    const button = chromeRef.current?.firstChild ? realCloseRef.current : null;
    if (!button) return;
    button.style.opacity = "0";
    hiddenCloseRef.current = button;
  };
  const showRealClose = () => {
    if (hiddenCloseRef.current) hiddenCloseRef.current.style.opacity = "";
    hiddenCloseRef.current = null;
  };
  const cancelPull = () => {
    cancelPaint();
    stopSpring();
    springRef.current = animateReadingValue({
      from: rawRef.current, to: 0, reduceMotion,
      onUpdate: (raw) => { rawRef.current = raw; latestRef.current.paint(); },
      onDone: clearVisuals,
    });
  };
  const finishHandoff = () => {
    if (!transitionRef.current) return;
    transitionRef.current = null;
    fadeRef.current = null;
    clearVisuals();
    setHandoffArticle(null);
    onTransitionStateChange?.(false);
  };
  const abortHandoff = () => {
    stopSpring();
    cancelPaint();
    fadeRef.current?.cancel();
    fadeRef.current = null;
    transitionRef.current = null;
    clearVisuals();
    setHandoffArticle(null);
  };
  const revealActualPage = () => {
    if (!transitionRef.current || transitionRef.current.revealing) return;
    transitionRef.current.revealing = true;
    // Retain this exact target through the real first-screen React commit.
    // Only the bounded preview fades; no guessed two-frame readiness timeout.
    paintRafRef.current = requestAnimationFrame(() => {
      paintRafRef.current = 0;
      if (!transitionRef.current) return;
      if (reduceMotion || !nextPageRef.current?.animate) { finishHandoff(); return; }
      const fade = nextPageRef.current.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 90, fill: "forwards" });
      fadeRef.current = fade;
      fade.finished.then(() => {
        if (fadeRef.current === fade) { fade.cancel(); latestRef.current.finishHandoff(); }
      }).catch(() => {});
    });
  };
  const commit = () => {
    const article = visibleNextArticle;
    if (!article?.id || transitionRef.current) { cancelPull(); return; }
    cancelPaint();
    stopSpring();
    paint();
    const target = { id: String(article.id), sourceId: String(articleId), article, revealing: false };
    transitionRef.current = target;
    setHandoffArticle(article);
    layerRef.current.dataset.phase = "handoff";
    onTransitionStateChange?.(true);
    const request = preparedRef.current;
    const prepared = request?.source === nextSource ? request.promise : getArticleById(target.id).catch(() => null);
    springRef.current = animateReadingValue({
      from: continuousPageOffset(rawRef.current, heightRef.current), to: 0,
      velocity: -(gestureRef.current?.velocity ?? 0) * 1000, reduceMotion,
      onUpdate: (y) => { if (nextPageRef.current) nextPageRef.current.style.transform = `translate3d(0,${y}px,0)`; },
      onDone: async () => {
        const resolved = await prepared;
        if (transitionRef.current !== target) return;
        // A folder may have closed while the next body was being prepared.
        const latest = backlogOrder.get();
        if ((backlog || latest) && (!latest?.current() ||
            String(findNextUnreadArticle(latest.reading, articleId, true)?.id) !== target.id)) {
          latestRef.current.abortHandoff();
          return;
        }
        const next = resolved ?? article;
        activeArticle.set(next);
        void openListArticle(navigate, next, handleMarkRead);
      },
    });
  };

  useLayoutEffect(() => {
    latestRef.current = { nextUnread, paint, hideRealClose, showRealClose, clearVisuals, cancelPull, commit, finishHandoff, abortHandoff, revealActualPage };
  });

  useLayoutEffect(() => {
    const target = transitionRef.current;
    if (target && String(articleId) !== target.id && String(articleId) !== target.sourceId) {
      latestRef.current.abortHandoff();
    }
  }, [articleId]);

  useEffect(() => {
    if (!transitionRef.current || String(articleId) !== transitionRef.current.id) return;
    const checkReady = () => {
      const root = surfaceRef.current?.querySelector(".article-body");
      if (root?.dataset.fontArticleId === transitionRef.current?.id && root.dataset.readingReady === "true") {
        latestRef.current.revealActualPage();
      }
    };
    window.addEventListener("nextflux:article-ready", checkReady);
    checkReady();
    return () => window.removeEventListener("nextflux:article-ready", checkReady);
  }, [articleId, surfaceRef]);

  useEffect(() => {
    if (!enabled) return;
    const viewport = scrollAreaRef.current;
    if (!viewport) return;
    let ignoreUntilEnd = false;
    const syncInset = (prepareClose = false) => {
      const layer = layerRef.current;
      if (!layer) return;
      // The preview covers the whole reading area, title bar included: the
      // real page's feed row and title start under the floating close
      // button, and a preview clipped at the bar's bottom edge left that
      // strip to switch in one frame at the handoff.
      const viewportTop = viewport.getBoundingClientRect().top;
      const top = Math.max(0, viewportTop);
      layer.style.top = `${top}px`;
      // Line the preview up with the real article surface so the handoff
      // doesn't jump.
      const surface = surfaceRef.current;
      const realOffset = surface ? surface.getBoundingClientRect().top - viewportTop + viewport.scrollTop : 0;
      layer.style.setProperty("--nf-continuous-shift", `${Math.round(top - viewportTop - realOffset)}px`);
      heightRef.current = layer.clientHeight;
      const chrome = chromeRef.current;
      if (prepareClose && chrome) {
        chrome.replaceChildren();
        // Resizing during the pull may leave the real button hidden.
        // The new copy must not inherit its opacity.
        latestRef.current.showRealClose();
        const bar = viewport.querySelector(".action-buttons");
        const row = bar?.querySelector(".reader-topbar-row");
        const button = row?.querySelector(".nextflux-close-button");
        const rect = button?.getBoundingClientRect();
        realCloseRef.current = null;
        // Skip it while the bar is tucked away or still sliding back.
        if (rect && rect.top >= 0 && rect.height > 0) {
          const barRect = bar.getBoundingClientRect();
          const copy = bar.cloneNode(false);
          const copyRow = row.cloneNode(false);
          const copyButton = button.cloneNode(true);
          for (const node of [copy, copyRow, copyButton, ...copyButton.querySelectorAll("[id]")]) node.removeAttribute("id");
          // The copy stays usable: a handoff can wait on a slow first screen,
          // and the close button must still close the reader meanwhile.
          copyButton.addEventListener("click", (event) => { event.preventDefault(); button.click(); });
          copy.style.cssText = `position:absolute;top:${barRect.top - top}px;left:${barRect.left}px;width:${barRect.width}px;margin:0;`;
          copyRow.append(copyButton);
          copy.append(copyRow);
          chrome.append(copy);
          realCloseRef.current = button;
        }
      }
    };
    const onResize = () => {
      const pulling = !transitionRef.current && (rawRef.current > 0 || gestureRef.current?.pulling);
      syncInset(pulling);
      if (pulling) {
        latestRef.current.hideRealClose();
        latestRef.current.paint();
      }
    };
    const blocked = (event) => {
      const selection = document.getSelection();
      return event.defaultPrevented || isModalOpen.get() || imageGalleryActive.get() ||
        Boolean(selection?.rangeCount && !selection.isCollapsed);
    };
    // A pull dragged back to zero still put the reader in continuous mode;
    // it must be released too, or swipe-back stays disabled.
    const resetGesture = () => {
      const pulling = gestureRef.current?.pulling;
      gestureRef.current = null;
      if (!transitionRef.current && (rawRef.current > 0 || pulling)) latestRef.current.cancelPull();
    };
    const onStart = (event) => {
      if (transitionRef.current) return;
      if (event.touches.length > 1) { ignoreUntilEnd = true; resetGesture(); return; }
      if (ignoreUntilEnd) return;
      const motion = viewport.closest(".nextflux-article-page")?.dataset.readingMotion;
      if (motion && motion !== "continuous") return;
      if (event.touches.length !== 1 || blocked(event) || shouldExcludeSwipeTarget(event.target)) { resetGesture(); return; }
      stopSpring();
      const touch = event.touches[0];
      gestureRef.current = { id: touch.identifier, x: touch.clientX, y: touch.clientY,
        lastY: touch.clientY, lastT: performance.now(), direction: null, velocity: 0, pulling: rawRef.current > 0 };
    };
    const onMove = (event) => {
      const gesture = gestureRef.current;
      if (!gesture || transitionRef.current) return;
      const touch = event.touches[0];
      if (event.touches.length !== 1 || touch?.identifier !== gesture.id || blocked(event)) {
        if (event.touches.length > 1) ignoreUntilEnd = true;
        resetGesture(); return;
      }
      gesture.direction ??= resolveSwipeDirection(touch.clientX - gesture.x, touch.clientY - gesture.y);
      if (gesture.direction === "horizontal") {
        if (rawRef.current > 0) latestRef.current.clearVisuals();
        return;
      }
      if (gesture.direction !== "vertical") return;
      if (!event.cancelable) { resetGesture(); return; }
      const now = performance.now();
      const move = gesture.lastY - touch.clientY;
      gesture.velocity = gesture.velocity * 0.58 + (move / Math.max(1, now - gesture.lastT)) * 0.42;
      gesture.lastY = touch.clientY;
      gesture.lastT = now;
      if (!gesture.pulling) {
        if (move <= 0 || viewport.scrollTop + viewport.clientHeight < viewport.scrollHeight - 2) return;
        // Prepare the overlay only when this move belongs to the next page.
        // Later moves and a touch that resumes a spring reuse this geometry.
        syncInset(true);
        gesture.pulling = true;
        layerRef.current.dataset.phase = "pulling";
        latestRef.current.hideRealClose();
        onTransitionStateChange?.(true);
      }
      // The next page follows the finger all the way to the top; a fixed cap
      // froze it part-way up on tall screens while the finger kept moving.
      const maxPull = Math.max(CONTINUOUS_PULL_TRIGGER + CONTINUOUS_MAX_EXTRA, heightRef.current);
      rawRef.current = Math.max(0, Math.min(maxPull, rawRef.current + move * 0.86));
      event.preventDefault();
      schedulePaint();
    };
    const onEnd = (event) => {
      if (ignoreUntilEnd) {
        if (!event.touches.length) ignoreUntilEnd = false;
        resetGesture(); return;
      }
      const gesture = gestureRef.current;
      if (!gesture || transitionRef.current) return;
      const touch = Array.from(event.changedTouches).find((item) => item.identifier === gesture.id);
      if (event.touches.length || !touch || blocked(event)) { resetGesture(); return; }
      if (performance.now() - gesture.lastT > 80) gesture.velocity = 0;
      if (gesture.direction === "vertical" && gesture.pulling && rawRef.current >= CONTINUOUS_PULL_TRIGGER && latestRef.current.nextUnread) latestRef.current.commit();
      else if (rawRef.current > 0 || gesture.pulling) latestRef.current.cancelPull();
      gestureRef.current = null;
    };
    syncInset();
    window.addEventListener("resize", onResize);
    viewport.addEventListener("touchstart", onStart, { passive: true });
    viewport.addEventListener("touchmove", onMove, { passive: false });
    viewport.addEventListener("touchend", onEnd);
    const onCancel = () => { ignoreUntilEnd = false; resetGesture(); };
    viewport.addEventListener("touchcancel", onCancel);
    return () => {
      window.removeEventListener("resize", onResize);
      viewport.removeEventListener("touchstart", onStart);
      viewport.removeEventListener("touchmove", onMove);
      viewport.removeEventListener("touchend", onEnd);
      viewport.removeEventListener("touchcancel", onCancel);
      abortHandoff();
    };
  }, [enabled, scrollAreaRef]);

  if (!enabled || typeof document === "undefined") return null;
  return createPortal(<div ref={layerRef} className="nextflux-continuous-layer"
    data-phase={handoffArticle ? "handoff" : rawRef.current > 0 ? "pulling" : "idle"} aria-hidden="true">
    <section ref={nextPageRef} className="nextflux-continuous-next-page">
      {visibleNextArticle && <ArticlePageContent article={visibleNextArticle} passive className="nextflux-continuous-next-page-inner" />}
    </section>
    <div ref={chromeRef} className="nextflux-continuous-chrome" />
    <div ref={dockRef} className="nextflux-continuous-progress-dock">
      <span className="nextflux-continuous-progress-icon">↑</span>
      <span ref={textRef}>{t("articleView.continuousReading.nextUnread")}</span>
    </div>
  </div>, document.body);
}
