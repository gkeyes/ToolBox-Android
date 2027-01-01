import { Suspense, lazy, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "@nanostores/react";
import {
  ArrowLeft,
  ArrowRight,
  BookmarkPlus,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  Copy,
  Download,
  Ellipsis,
  ExternalLink,
  FileText,
  Headphones,
  ListFilter,
  Pause,
  Play,
  RefreshCw,
  ScanText,
  Share2,
  SkipBack,
  SkipForward,
  Sparkles,
  Star,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { FeedDot, LazyBackFallback, LazyChunkBoundary, Sheet, formatRelativeTime, readerSidePadding } from "./shared.jsx";
import { attachPullNext } from "./pull-next.js";
import { lightHaptic } from "@/toolbox/haptics.js";
import QuickAppearanceSheet from "./QuickAppearanceSheet.jsx";

const SummarySheet = lazy(() => import("./SummarySheet.jsx"));
import { getArticleById } from "@/db/storage.js";
import {
  activeArticle,
  articleContentRevision,
  fullTextLoadingId,
  getAcknowledgedArticleState,
  getOptimisticArticleState,
  imageGalleryActive,
} from "@/stores/articlesStore.js";
import { aiSummaries } from "@/stores/aiStore.js";
import { settingsState, feedAutoFullTextEnabled } from "@/stores/settingsStore.js";
import { resolveSurfaceTuning } from "@/toolbox/gesture-runtime.mjs";
import { feeds } from "@/stores/feedsStore.js";
import { speechState } from "@/stores/speechStore.js";
import { hasIntegrations } from "@/stores/basicInfoStore.js";
import { loadReadingPosition, trackReadingPosition } from "@/stores/readingPosition.js";
import {
  handleMarkRead,
  handleMarkStatus,
  handleToggleStar,
  handleToggleContent,
  handleReloadFullText,
} from "@/handlers/articleHandlers.js";
import { startArticleRead } from "@/lib/articleReadingState.js";
import { getFontFamilyValue } from "@/lib/fontLoader.js";
import { startReadingFontLoader } from "@/lib/readingFontLoader.js";
import { generateReadableDate } from "@/lib/format.js";
import { startProgressiveReading } from "@/reading/client.js";
import { getPrefetchedReading, prefetchArticleReading, replayPrefetchedReading } from "@/reading/prefetch.js";
import { createReadingRenderer } from "@/reading/renderer.js";
import { createReadingPipeline } from "@/reading/pipeline.mjs";
import { shouldAutoFullText } from "@/reading/autoFullText.mjs";
import {
  acquireImage,
  approvedImageSource,
  attachProxyHlsMedia,
  downloadProxyMedia,
  useSafeImage,
  shareableImageType,
  readShareableImage,
  loadProxyMedia,
} from "@/toolbox/media.js";
import { mediaDownloadError, mediaDownloadName } from "@/toolbox/mediaDownload.mjs";
import { supportsVideoFullscreen } from "@/toolbox/mediaFullscreen.js";
import {
  telegramPostEmbedUrl, extractTelegramEmbed, telegramMediaIdentity, pickTelegramVideo,
} from "@/reading/adapters/telegram.mjs";
import { fetchWebDocument } from "@/reading/extractors/source.mjs";
import { isHlsPlaylist, isMediaPlaylist, mediaSourceCandidates } from "@/reading/media-sources.mjs";
import { copyText, openInBrowser, shareText } from "@/toolbox/actions.js";
import { acquireMoving, afterReaderMove, grabReader, listFrame } from "./readerMotion.js";
import { subscribeGestureReset } from "./gestureLifecycle.js";
import { registerBackHandler } from "@/toolbox/systemBack.js";
import { speechController } from "@/toolbox/speech/speechController.js";
import minifluxAPI from "@/api/miniflux.js";

function isReducedMotion() {
  return (
    document.documentElement.dataset.reduceMotion === "true" ||
    window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
  );
}

function animateStarButton(button, willStar) {
  const icon = button?.querySelector?.("svg");
  if (isReducedMotion() || !icon?.animate) return;
  const scales = willStar ? [0.78, 1.24, 0.95, 1.03, 1] : [0.88, 1.04, 1];
  icon.animate(
    scales.map((scale) => ({ transform: `scale(${scale})` })),
    {
      duration: willStar ? 380 : 220,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    },
  );
}

function parseImageCandidates(attrs) {
  if (!attrs) return [];
  if (attrs["data-image-candidates"]) {
    try {
      const parsed = JSON.parse(attrs["data-image-candidates"]);
      if (Array.isArray(parsed) && parsed.length) return parsed;
    } catch { /* fall back to primary source */ }
  }
  return attrs["data-image-source"] ? [attrs["data-image-source"]] : [];
}

function countFallbackWords(html) {
  if (!html) return 0;
  const text = String(html).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  const cjk = (text.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
  const latin = (text.replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, " ").match(/[A-Za-z0-9]+/g) || []).length;
  return cjk + latin;
}

function ArticleImagePortal({ portal, keepAlive, highPriority = false, onOpenLightbox }) {
  const candidates = useMemo(() => parseImageCandidates(portal.attrs), [portal.attrs]);
  const { containerRef, url, source, error, retry, onError } = useSafeImage(candidates, false, keepAlive, true);
  const alt = portal.attrs?.alt || "";
  const title = portal.attrs?.title || "";
  const isIcon = portal.attrs?.["data-image-icon"] === "true";

  if (!candidates.length) return null;

  return createPortal(
    <span ref={containerRef} style={{ display: isIcon ? "inline-block" : "block", minHeight: isIcon ? 16 : 24 }}>
      {url ? (
        <img
          src={url}
          alt={alt}
          title={title}
          loading="eager"
          fetchPriority={highPriority ? "high" : undefined}
          decoding="async"
          data-nextflux-image-kind={isIcon ? "icon" : "photo"}
          data-nextflux-image-source={source || ""}
          data-nextflux-image-share={shareableImageType(url)}
          onError={() => onError(url)}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onOpenLightbox({ portalId: portal.id, candidates, url, source: source || candidates[0] || "", alt, title });
          }}
          style={
            isIcon
              ? {
                  display: "inline-block",
                  width: "auto",
                  maxHeight: "1.4em",
                  margin: "0 2px",
                  borderRadius: 4,
                  verticalAlign: "text-bottom",
                  boxShadow: "none",
                }
              : undefined
          }
        />
      ) : error ? (
        !isIcon ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              retry();
            }}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              margin: "12px auto",
              padding: "8px 14px",
              border: 0,
              borderRadius: 12,
              background: "var(--wash)",
              color: "var(--second)",
              fontSize: 13,
            }}
          >
            <RefreshCw size={14} />
            图片加载失败 · 点击重试
          </button>
        ) : null
      ) : (
        !isIcon ? (
          <span
            aria-hidden="true"
            style={{
              display: "block",
              height: 140,
              margin: "1em 0",
              borderRadius: 14,
              background: "var(--wash)",
            }}
          />
        ) : null
      )}
    </span>,
    portal.target,
  );
}

const MEDIA_BLACK_POSTER = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

// Share one embed request per article and round: several failed players on
// the same post must not fetch the same signed document repeatedly. The
// request is aborted once its last consumer leaves, and the cache is cleared
// as soon as it settles so a later manual retry always asks for fresh tokens.
function createTelegramEmbedRequests() {
  let active = null;
  return (url, signal) => {
    if (!active || active.url !== url) {
      const controller = new AbortController();
      const entry = {
        url, controller, consumers: 0,
        promise: fetchWebDocument(url, undefined, { signal: controller.signal }),
      };
      entry.promise.then(
        () => { if (active === entry) active = null; },
        () => { if (active === entry) active = null; },
      );
      active = entry;
    }
    const entry = active;
    entry.consumers += 1;
    return new Promise((resolve, reject) => {
      let settled = false;
      const release = () => {
        entry.consumers -= 1;
        if (entry.consumers <= 0) {
          if (active === entry) active = null;
          entry.controller.abort();
        }
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        release();
        const error = new Error("已取消");
        error.name = "AbortError";
        reject(error);
      };
      if (signal?.aborted) { onAbort(); return; }
      signal?.addEventListener("abort", onAbort, { once: true });
      entry.promise.then(
        (value) => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener("abort", onAbort);
          release();
          resolve(value);
        },
        (error) => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener("abort", onAbort);
          release();
          reject(error);
        },
      );
    });
  };
}

// Refresh the video in place. A failed or text-only embed must not replace the article.
function TelegramVideo({ portal, embedUrl, loadEmbed }) {
  const [fresh, setFresh] = useState(null);
  const [attempt, setAttempt] = useState(portal.url ? 0 : 1);
  const [pending, setPending] = useState(!portal.url);
  const retry = useCallback(() => setAttempt(n => n + 1), []);
  useEffect(() => {
    if (!attempt) return;
    const controller = new AbortController();
    const { signal } = controller;
    setPending(true);
    loadEmbed(embedUrl, signal).then(({ html }) => {
      if (signal.aborted) return;
      const result = extractTelegramEmbed({ html, embedUrl });
      const video = pickTelegramVideo(result?.videos, portal);
      if (!video) throw new Error("没有可播放的视频源");
      setFresh({ ...portal, url: video.sources[0], sources: video.sources.map(url => ({ url })), attempt });
    }).catch(() => {
      if (!signal.aborted) toast.error("未能获取视频，请重试");
    }).finally(() => {
      if (!signal.aborted) setPending(false);
    });
    return () => controller.abort();
  }, [attempt, embedUrl, loadEmbed, portal]);
  if (pending && !portal.url && !fresh) return createPortal(<p role="status">正在获取视频…</p>, portal.target);
  if (!fresh && !portal.url) return createPortal(
    <button type="button" className="mediaActionBtn" onClick={retry}>重新提取重试</button>, portal.target);
  return <ArticleMediaPortal key={fresh?.attempt ?? 0} portal={fresh || portal}
    refreshing={pending} onReextract={retry} onFirstFailure={attempt ? null : retry} />;
}

function ArticleMediaPortal({ portal, onReextract, onFirstFailure, refreshing }) {
  const [mediaUrl, setMediaUrl] = useState(null);
  const [hlsIndex, setHlsIndex] = useState(-1);
  const [directIndex, setDirectIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [videoRatio, setVideoRatio] = useState("16 / 9");
  const [download, setDownload] = useState(null);
  const mediaElRef = useRef(null);
  const directLeaseRef = useRef(null);
  const hlsLeaseRef = useRef(null);
  const downloadRef = useRef(null);
  const downloadGenRef = useRef(0);
  const kind = portal.kind;
  const primaryUrl = portal.url || portal.sources?.[0]?.url || "";
  const candidates = useMemo(() => (
    Array.isArray(portal.sources) && portal.sources.length
      ? portal.sources
      : (primaryUrl ? [{ url: primaryUrl, type: portal.mimeType || "" }] : [])
  ), [portal.sources, portal.mimeType, primaryUrl]);
  const directSources = useMemo(() => (
    (kind === "video" || kind === "audio")
      ? candidates.filter((item) => (
        item?.url
        && !isMediaPlaylist(item)
        && approvedImageSource(item.url)?.kind === "proxy"
        && (!item.type || item.type.toLowerCase().startsWith(`${kind}/`) || /^(?:application\/octet-stream|binary\/octet-stream)$/i.test(item.type))
      ))
      : []
  ), [candidates, kind]);
  const hlsSources = useMemo(() => (
    (kind === "video" || kind === "audio")
      ? candidates.filter((item) => (
        item?.url
        && isHlsPlaylist(item)
        && approvedImageSource(item.url)?.kind === "proxy"
      ))
      : []
  ), [candidates, kind]);
  const downloadable = directSources.length > 0;
  const directKey = useMemo(() => JSON.stringify(directSources), [directSources]);
  const hlsKey = useMemo(() => JSON.stringify(hlsSources), [hlsSources]);
  const mediaLabel = kind === "audio" ? "音频" : "视频";
  const allowFullscreen = kind === "video" && supportsVideoFullscreen();
  const hlsActive = hlsIndex >= 0 && hlsIndex < hlsSources.length;

  useEffect(() => {
    downloadGenRef.current += 1;
    downloadRef.current?.abort();
    downloadRef.current = null;
    setDownload(null);
    return () => {
      downloadGenRef.current += 1;
      downloadRef.current?.abort();
      downloadRef.current = null;
    };
  }, [directKey, kind]);

  // Reset playback state when the source list changes.
  useEffect(() => {
    directLeaseRef.current?.release();
    directLeaseRef.current = null;
    hlsLeaseRef.current?.release();
    hlsLeaseRef.current = null;
    setMediaUrl(null);
    setVideoRatio("16 / 9");
    if (kind !== "audio" && kind !== "video") {
      setLoading(false);
      setFailed(false);
      setDirectIndex(0);
      setHlsIndex(-1);
      return;
    }
    if (directSources.length > 0) {
      setDirectIndex(0);
      setHlsIndex(-1);
      setFailed(false);
      setLoading(true);
    } else if (hlsSources.length > 0) {
      setDirectIndex(0);
      setHlsIndex(0);
      setFailed(false);
      setLoading(true);
    } else {
      setDirectIndex(0);
      setHlsIndex(-1);
      setLoading(false);
      setFailed(Boolean(primaryUrl));
    }
  }, [directKey, hlsKey, kind, primaryUrl]);

  // Load direct proxy media sources sequentially with automatic fallback.
  useEffect(() => {
    if (kind !== "audio" && kind !== "video") return undefined;
    if (hlsIndex >= 0 || !directSources.length || directIndex >= directSources.length) return undefined;
    let alive = true;
    const controller = new AbortController();
    setLoading(true);
    setFailed(false);
    setMediaUrl(null);
    loadProxyMedia(directSources[directIndex].url, kind, { signal: controller.signal })
      .then((res) => {
        if (!alive) {
          res.release();
          return;
        }
        directLeaseRef.current?.release();
        directLeaseRef.current = res;
        setMediaUrl(res.url);
        setLoading(false);
      })
      .catch(() => {
        if (!alive) return;
        if (directIndex + 1 < directSources.length) {
          setDirectIndex((idx) => idx + 1);
        } else if (hlsSources.length > 0) {
          setDirectIndex(directSources.length);
          setHlsIndex(0);
        } else {
          setDirectIndex(directSources.length);
          setLoading(false);
          setFailed(true);
        }
      });
    return () => {
      alive = false;
      controller.abort();
      directLeaseRef.current?.release();
      directLeaseRef.current = null;
    };
  }, [directSources, directIndex, hlsSources.length, hlsIndex, kind]);

  // Attach HLS playback via ToolBox proxy loader when direct sources are absent/exhausted.
  useEffect(() => {
    if ((kind !== "audio" && kind !== "video") || !hlsActive) return undefined;
    const el = mediaElRef.current;
    if (!el) return undefined;
    let alive = true;
    const controller = new AbortController();
    setLoading(true);
    setFailed(false);
    const currentHls = hlsSources[hlsIndex];
    const advance = () => {
      if (!alive) return;
      hlsLeaseRef.current?.release();
      hlsLeaseRef.current = null;
      if (hlsIndex + 1 < hlsSources.length) {
        setHlsIndex((idx) => idx + 1);
      } else {
        setDirectIndex(directSources.length);
        setHlsIndex(-1);
        setLoading(false);
        setFailed(true);
      }
    };
    attachProxyHlsMedia(el, currentHls.url, {
      signal: controller.signal,
      onReady: () => {
        if (alive) setLoading(false);
      },
      onError: advance,
    })
      .then((lease) => {
        if (!alive) {
          lease.release();
          return;
        }
        hlsLeaseRef.current = lease;
      })
      .catch(advance);
    return () => {
      alive = false;
      controller.abort();
      hlsLeaseRef.current?.release();
      hlsLeaseRef.current = null;
    };
  }, [hlsActive, hlsIndex, hlsSources, kind]);

  const handlePlaybackError = () => {
    directLeaseRef.current?.release();
    directLeaseRef.current = null;
    setMediaUrl(null);
    if (hlsActive) {
      hlsLeaseRef.current?.release();
      hlsLeaseRef.current = null;
      if (hlsIndex + 1 < hlsSources.length) {
        setHlsIndex((idx) => idx + 1);
      } else {
        setDirectIndex(directSources.length);
        setHlsIndex(-1);
        setLoading(false);
        setFailed(true);
      }
      return;
    }
    if (directIndex + 1 < directSources.length) {
      setDirectIndex((idx) => idx + 1);
    } else if (hlsSources.length > 0) {
      setDirectIndex(directSources.length);
      setHlsIndex(0);
    } else {
      setDirectIndex(directSources.length);
      setLoading(false);
      setFailed(true);
    }
  };

  const handleDownload = async () => {
    if (!downloadable || downloadRef.current) return;
    const controller = new AbortController();
    downloadRef.current = controller;
    const run = ++downloadGenRef.current;
    setDownload({ phase: "loading", receivedBytes: 0, totalBytes: null });
    let blob = null;
    let chosen = null;
    let failure = null;
    try {
      for (let index = 0; index < directSources.length; index += 1) {
        try {
          blob = await downloadProxyMedia(directSources[index].url, kind, {
            signal: controller.signal,
            onProgress(value) {
              if (downloadGenRef.current === run) setDownload({ phase: "loading", ...value });
            },
          });
          chosen = directSources[index];
          break;
        } catch (error) {
          failure = error;
          if (
            downloadGenRef.current !== run
            || ["CANCELLED", "ACCOUNT_CHANGED", "PERMISSION_DENIED", "NOT_DECLARED", "UNSUPPORTED"].includes(error?.code)
          ) break;
        }
      }
      if (downloadGenRef.current !== run) return;
      if (!blob || !chosen) throw failure || new Error(`没有可下载的${mediaLabel}。`);
      if (typeof window.ToolBox?.files?.save !== "function") {
        throw Object.assign(new Error(`当前环境不支持直接保存${mediaLabel}，请更新 ToolBox 后重试。`), { code: "UNSUPPORTED" });
      }
      setDownload({ phase: "saving", receivedBytes: blob.size, totalBytes: blob.size });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (downloadGenRef.current !== run) return;
      const rawMime = blob.type || chosen.type || (kind === "audio" ? "audio/mpeg" : "video/mp4");
      const mimeType = String(rawMime).split(";")[0].trim().toLowerCase() || (kind === "audio" ? "audio/mpeg" : "video/mp4");
      const fileName = mediaDownloadName(chosen.url, rawMime, kind);
      const saved = await window.ToolBox.files.save(fileName, mimeType, bytes);
      if (downloadGenRef.current !== run) return;
      if (saved) {
        setDownload({ phase: "saved" });
        toast.success(`${mediaLabel}已保存`);
      } else {
        setDownload({ phase: "cancelled" });
      }
    } catch (error) {
      if (downloadGenRef.current !== run) return;
      if (error?.code === "CANCELLED" || error?.name === "AbortError") {
        setDownload({ phase: "cancelled" });
      } else {
        const message = mediaDownloadError(error);
        setDownload({ phase: "error", message, code: error?.code || "" });
        toast.error(message);
      }
    } finally {
      if (downloadGenRef.current === run) downloadRef.current = null;
    }
  };

  const handleCancelDownload = () => {
    downloadGenRef.current += 1;
    downloadRef.current?.abort();
    downloadRef.current = null;
    setDownload({ phase: "cancelled" });
  };

  useEffect(() => {
    if (failed) onFirstFailure?.();
  }, [failed, onFirstFailure]);

  if (!primaryUrl) return null;

  if (kind === "iframe") {
    return createPortal(
      <button
        type="button"
        onClick={() => { void openInBrowser(primaryUrl); }}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          width: "100%",
          margin: "1.1em 0",
          padding: "12px 14px",
          border: 0,
          borderRadius: 14,
          background: "var(--wash)",
          color: "var(--accent)",
          fontSize: 13.5,
          fontWeight: 600,
          textAlign: "start",
          minHeight: "var(--touch-target)",
        }}
      >
        <ExternalLink size={16} />
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          在浏览器中打开嵌入内容
        </span>
      </button>,
      portal.target,
    );
  }

  const handleRetryPlayback = () => {
    setFailed(false);
    if (directSources.length > 0) {
      setDirectIndex(0);
      setHlsIndex(-1);
    } else if (hlsSources.length > 0) {
      setDirectIndex(0);
      setHlsIndex(0);
    }
  };

  const busy = download?.phase === "loading" || download?.phase === "saving";
  const formatMb = (bytes) => `${(Math.max(0, Number(bytes) || 0) / 1048576).toFixed(1)} MB`;
  const showExternalActions = failed || download?.phase === "error";
  const showPlayer = Boolean(mediaUrl || hlsActive);
  const showFailedShell = failed && !showPlayer;

  return createPortal(
    <div style={{ margin: "1.15em 0" }}>
      {showPlayer ? (
        kind === "video" ? (
          <video
            ref={mediaElRef}
            src={hlsActive ? undefined : mediaUrl}
            poster={MEDIA_BLACK_POSTER}
            controls
            controlsList={allowFullscreen ? "nodownload" : "nodownload nofullscreen"}
            playsInline
            preload="metadata"
            onLoadedMetadata={(event) => {
              const video = event.currentTarget;
              if (video.videoWidth > 0 && video.videoHeight > 0) {
                setVideoRatio(`${video.videoWidth} / ${video.videoHeight}`);
              }
            }}
            onError={handlePlaybackError}
            style={{
              width: "100%",
              aspectRatio: videoRatio,
              maxHeight: "70vh",
              objectFit: "contain",
              borderRadius: 14,
              background: "#000",
              display: "block",
            }}
          />
        ) : (
          <audio
            ref={mediaElRef}
            src={hlsActive ? undefined : mediaUrl}
            controls
            controlsList="nodownload"
            preload="metadata"
            onError={handlePlaybackError}
            style={{ width: "100%" }}
          />
        )
      ) : null}

      {showFailedShell && (
        <div
          style={kind === "video" ? {
            width: "100%",
            aspectRatio: videoRatio,
            maxHeight: "70vh",
            background: "#000",
            color: "#ddd",
            borderRadius: 14,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
            padding: 18,
            fontSize: 13,
            textAlign: "center",
          } : {
            width: "100%",
            background: "var(--wash)",
            color: "var(--second)",
            borderRadius: 14,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            padding: "12px 14px",
            fontSize: 13,
          }}
        >
          <span>{mediaLabel}加载失败，可能是源站限制或链接已过期</span>
          <button
            type="button"
            className="mediaActionBtn"
            disabled={refreshing}
            onClick={() => {
              if (onReextract) void onReextract();
              else handleRetryPlayback();
            }}
          >
            {refreshing ? "正在获取视频…" : onReextract ? "重新提取重试" : "重试"}
          </button>
        </div>
      )}

      {loading && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            marginTop: showPlayer ? 8 : 0,
            padding: "12px 14px",
            borderRadius: 14,
            background: "var(--wash)",
            color: "var(--second)",
            fontSize: 13,
          }}
        >
          <span className="v2-spin sm" aria-hidden="true" />
          正在缓冲{hlsActive ? `${mediaLabel}流` : mediaLabel}…
        </div>
      )}

      {(downloadable || showExternalActions) && (
        <div className="mediaActionRow">
          {downloadable && (
            <button
              type="button"
              className="mediaActionBtn"
              disabled={busy}
              onClick={() => { void handleDownload(); }}
            >
              {busy ? <span className="v2-spin sm" aria-hidden="true" /> : <Download size={15} aria-hidden="true" />}
              {download?.phase === "saving" ? "保存中…" : download?.phase === "loading" ? "下载中…" : `下载${mediaLabel}`}
            </button>
          )}
          {download?.phase === "loading" && (
            <button
              type="button"
              className="mediaActionBtn"
              onClick={handleCancelDownload}
            >
              <X size={15} aria-hidden="true" />
              取消
            </button>
          )}
          {showExternalActions && (
            <>
              <button
                type="button"
                className="mediaActionBtn"
                onClick={() => { void copyText(primaryUrl); }}
              >
                <Copy size={15} aria-hidden="true" />
                复制链接
              </button>
              <button
                type="button"
                className="mediaActionBtn"
                onClick={() => { void openInBrowser(primaryUrl); }}
              >
                <ExternalLink size={15} aria-hidden="true" />
                打开外部{mediaLabel}
              </button>
            </>
          )}
        </div>
      )}

      {download?.phase === "loading" && (
        <p role="status" className="mediaActionStatus">
          正在下载{mediaLabel}… {formatMb(download.receivedBytes)}{download.totalBytes ? ` / ${formatMb(download.totalBytes)}` : ""}
        </p>
      )}
      {download?.phase === "saving" && (
        <p role="status" className="mediaActionStatus">请选择保存位置…</p>
      )}
      {download?.phase === "saved" && (
        <p role="status" className="mediaActionStatus">{mediaLabel}已保存。</p>
      )}
      {download?.phase === "cancelled" && (
        <p role="status" className="mediaActionStatus">已取消保存。</p>
      )}
      {download?.phase === "error" && (
        <p role="alert" className="mediaActionStatus error">{download.message}</p>
      )}
    </div>,
    portal.target,
  );
}

const SafeArticleBody = memo(function SafeArticleBody({
  articleId,
  html,
  baseUrl,
  title,
  shownOriginal,
  revision,
  bodyRef,
  onWordCount,
  onOpenLightbox,
  onImageGallery,
  lightboxOpen,
  onReextractMedia,
  enclosures,
  embedUrl,
}) {
  const [portals, setPortals] = useState([]);
  const [renderError, setRenderError] = useState("");
  const rendererRef = useRef(null);
  const telegramEmbedRequests = useRef(null);
  if (!telegramEmbedRequests.current) telegramEmbedRequests.current = createTelegramEmbedRequests();
  const loadTelegramEmbed = useCallback((url, signal) => telegramEmbedRequests.current(url, signal), []);
  const imageGallery = useMemo(
    () =>
      portals.flatMap((portal) => {
        if (portal.type !== "image" || portal.attrs?.["data-image-icon"] === "true") return [];
        const candidates = parseImageCandidates(portal.attrs);
        if (!candidates.length) return [];
        return [{
          portalId: portal.id,
          candidates,
          alt: portal.attrs?.alt || "",
          title: portal.attrs?.title || "",
        }];
      }),
    [portals],
  );

  useEffect(() => {
    onImageGallery?.(imageGallery);
  }, [imageGallery, onImageGallery]);

  useEffect(() => {
    const root = bodyRef.current;
    if (!root) return undefined;

    let cancelled = false;
    let fallbackRaf = 0;
    let pendingPortals = [];
    let portalFlushScheduled = false;
    let cancelPortalDefer = null;

    root.replaceChildren();
    delete root.dataset.readingReady;
    delete root.dataset.readingComplete;
    setPortals([]);
    setRenderError("");

    const flushPortals = () => {
      portalFlushScheduled = false;
      if (cancelled || !pendingPortals.length) return;
      cancelPortalDefer?.();
      cancelPortalDefer = afterReaderMove(() => {
        cancelPortalDefer = null;
        if (cancelled || !pendingPortals.length) return;
        const batch = pendingPortals;
        pendingPortals = [];
        setPortals((prev) => [...prev, ...batch]);
      });
    };

    const inlineVideos = new Set();
    let videoIndex = 0;
    const renderer = createReadingRenderer(root, baseUrl || "https://example.invalid/", (portal) => {
      if (portal.type === "image" || portal.type === "media") {
        if (portal.kind === "video") {
          portal.videoIndex = videoIndex++;
          for (const value of [portal.url, ...(portal.sources || []).map((source) => source.url)]) {
            const identity = telegramMediaIdentity(value);
            if (identity) inlineVideos.add(identity);
          }
        }
        pendingPortals.push(portal);
        if (!portalFlushScheduled) {
          portalFlushScheduled = true;
          queueMicrotask(flushPortals);
        }
      }
    });
    rendererRef.current = renderer;

    const notifyFontBlocks = (reset = false) => {
      const blocks = renderer.takeDirtyBlocks();
      window.dispatchEvent(
        new CustomEvent("nextflux:reading-content", {
          detail: {
            root,
            title: root.closest(".copy")?.querySelector("h1.articleTitle") || null,
            blocks,
            reset,
          },
        }),
      );
    };

    let firstBatchDone = false;
    const markBatch = () => {
      if (!firstBatchDone) {
        firstBatchDone = true;
        root.dataset.readingReady = "true";
        notifyFontBlocks(true);
      } else {
        notifyFontBlocks(false);
      }
    };

    const markComplete = () => {
      if (!firstBatchDone) {
        firstBatchDone = true;
        root.dataset.readingReady = "true";
      }
      root.dataset.readingComplete = "true";
      for (const item of Array.isArray(enclosures) ? enclosures : []) {
        if (!/^video\//i.test(item?.mime_type || "") || !item.url) continue;
        const sources = mediaSourceCandidates({ src: item.url, type: item.mime_type }, [], baseUrl);
        const url = sources[0]?.url;
        const identity = url ? telegramMediaIdentity(url) : null;
        if (!url || (identity ? inlineVideos.has(identity) : inlineVideos.has(url))) continue;
        if (identity) inlineVideos.add(identity);
        renderer.apply({ type: "media", kind: "video", id: -1 - videoIndex, parent: 0, url, sources });
      }
      if (embedUrl && !videoIndex && /ContextEmbedView|data-telegram-post|telegram-widget\.js|tgme_widget_message_video/i.test(html)) {
        renderer.apply({ type: "media", kind: "video", id: -1, parent: 0 });
      }
      renderer.finish();
      notifyFontBlocks(false);
      flushPortals();
    };

    const runMainThreadFallback = () => {
      if (cancelled) return;
      try {
        root.replaceChildren();
        pendingPortals = [];
        inlineVideos.clear();
        videoIndex = 0;
        setPortals([]);
        const pipeline = createReadingPipeline({ html: html || "", baseUrl, title });
        if (pipeline.parser.analysis?.wordCount != null) {
          onWordCount?.(pipeline.parser.analysis.wordCount);
        }
        const pump = () => {
          if (cancelled) return;
          const batch = pipeline.parser.next();
          for (const op of batch.operations) renderer.apply(op);
          markBatch();
          if (batch.done) markComplete();
          else fallbackRaf = requestAnimationFrame(pump);
        };
        pump();
      } catch (err) {
        if (!cancelled) {
          setRenderError(err?.message || "正文加载失败，请返回列表重试或打开原文。");
          root.dataset.readingReady = "true";
          root.dataset.readingComplete = "true";
        }
      }
    };

    let task = null;
    const shared = {
      apply: (operation) => renderer.apply(operation),
      onMetadata: (meta) => {
        if (!cancelled && Number.isFinite(meta?.wordCount)) {
          onWordCount?.(meta.wordCount);
        }
      },
      onBatch: () => {
        if (!cancelled) markBatch();
      },
      onDone: () => {
        if (!cancelled) markComplete();
      },
    };
    const onLoadingError = () => {
      if (!cancelled) {
        task?.cancel?.();
        runMainThreadFallback();
      }
    };
    const cached = getPrefetchedReading(articleId, {
      revision,
      html: html || "",
      baseUrl: baseUrl || "",
      title: title || "",
      shownOriginal: Boolean(shownOriginal),
    });
    if (cached) {
      task = replayPrefetchedReading(cached, { ...shared, immediateFirstBatch: true, onError: onLoadingError });
    } else if (typeof Worker === "function") {
      task = startProgressiveReading({
        ...shared,
        html: html || "",
        baseUrl: baseUrl || "",
        title: title || "",
        immediateFirstBatch: true,
        onError: onLoadingError,
      });
    } else {
      runMainThreadFallback();
    }

    const onLocalAnchorClick = (event) => {
      const anchor = event.target.closest?.("a[data-reading-local-anchor]");
      if (!anchor || !root.contains(anchor)) return;
      event.preventDefault();
      event.stopPropagation();
      renderer.navigateAnchor(anchor.getAttribute("data-reading-local-anchor"));
    };
    root.addEventListener("click", onLocalAnchorClick);

    return () => {
      cancelled = true;
      cancelPortalDefer?.();
      cancelPortalDefer = null;
      task?.cancel();
      if (fallbackRaf) cancelAnimationFrame(fallbackRaf);
      root.removeEventListener("click", onLocalAnchorClick);
      window.dispatchEvent(
        new CustomEvent("nextflux:reading-content", { detail: { root, removed: true } }),
      );
      renderer.dispose();
      if (rendererRef.current === renderer) rendererRef.current = null;
    };
  }, [articleId, html, baseUrl, title, shownOriginal, revision, bodyRef, onWordCount, enclosures, embedUrl]);

  const photoOrder = new Map();
  let photoIndex = 0;
  for (const portal of portals) {
    if (portal.type === "image" && portal.attrs?.["data-image-icon"] !== "true") {
      photoOrder.set(portal.id, photoIndex);
      photoIndex += 1;
    }
  }

  return (
    <>
      <div
        ref={bodyRef}
        data-font-reading-root=""
        data-font-article-id={String(articleId)}
      />
      {renderError && (
        <div className="v2Empty" style={{ padding: "28px 12px" }}>
          <p>{renderError}</p>
        </div>
      )}
      {portals.map((portal) =>
        portal.type === "image" ? (
          <ArticleImagePortal
            key={`img-${portal.id}`}
            portal={portal}
            keepAlive={lightboxOpen}
            highPriority={(photoOrder.get(portal.id) ?? 2) < 2}
            onOpenLightbox={onOpenLightbox}
          />
        ) : embedUrl && portal.kind === "video" ? (
          <TelegramVideo key={`tg-${portal.id}`} portal={portal} embedUrl={embedUrl} loadEmbed={loadTelegramEmbed} />
        ) : (
          <ArticleMediaPortal key={`med-${portal.id}`} portal={portal} onReextract={onReextractMedia} />
        ),
      )}
    </>
  );
});

function Lightbox({ image, images, initialIndex = 0, onClose }) {
  const gallery = useMemo(() => (Array.isArray(images) && images.length ? images : [image]), [images, image]);
  const initialGalleryRef = useRef(gallery);
  const [activePortalId, setActivePortalId] = useState(() => {
    if (image?.portalId != null) return image.portalId;
    const start = Math.max(0, Math.min(initialGalleryRef.current.length - 1, Number(initialIndex) || 0));
    return initialGalleryRef.current[start]?.portalId ?? null;
  });
  const galleryRef = useRef(gallery);
  galleryRef.current = gallery;
  const matchedIndex = gallery.findIndex((item) => item.portalId != null && item.portalId === activePortalId);
  const fallbackIndex = Math.max(0, Math.min(gallery.length - 1, Number(initialIndex) || 0));
  const index = matchedIndex >= 0 ? matchedIndex : fallbackIndex;
  const active = gallery[index] || image;
  const seededRef = useRef(new Map());
  if (image?.portalId != null && image.url && !seededRef.current.has(image.portalId)) {
    seededRef.current.set(image.portalId, {
      portalId: image.portalId,
      status: "ready",
      url: image.url,
      source: image.source || "",
    });
  }
  const [resolvedImages, setResolvedImages] = useState(() => new Map(seededRef.current));
  const resolvedImagesRef = useRef(resolvedImages);
  resolvedImagesRef.current = resolvedImages;
  const leasesRef = useRef(new Map());
  const aliveRef = useRef(true);
  const storedImage = active?.portalId != null ? resolvedImages.get(active.portalId) : null;
  const activeUrl = storedImage?.status === "ready" ? storedImage.url : (!storedImage && active?.url ? active.url : null);
  const activeSource = storedImage?.source || active?.source || "";
  const stageRef = useRef(null);
  const imageRef = useRef(null);
  const pointersRef = useRef(new Map());
  const gestureRef = useRef(null);
  const viewRef = useRef({ scale: 1, x: 0, y: 0 });
  const lastTapRef = useRef({ time: 0, x: 0, y: 0 });

  useEffect(() => {
    if (matchedIndex < 0 && active?.portalId != null && active.portalId !== activePortalId) {
      setActivePortalId(active.portalId);
    }
  }, [matchedIndex, active?.portalId, activePortalId]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      for (const lease of leasesRef.current.values()) lease?.release?.();
      leasesRef.current.clear();
    };
  }, []);

  const windowIds = [
    gallery[index - 1]?.portalId,
    gallery[index]?.portalId,
    gallery[index + 1]?.portalId,
  ].filter((id) => id != null);

  useEffect(() => {
    const list = galleryRef.current;
    const wanted = [list[index - 1], list[index], list[index + 1]].filter(Boolean);
    const wantedIds = new Set(wanted.map((entry) => entry.portalId).filter((id) => id != null));
    for (const [id, lease] of [...leasesRef.current.entries()]) {
      if (wantedIds.has(id) || seededRef.current.has(id)) continue;
      leasesRef.current.delete(id);
      lease?.release?.();
      setResolvedImages((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Map(prev);
        next.delete(id);
        return next;
      });
    }
    for (const entry of wanted) {
      const id = entry.portalId;
      if (id == null || leasesRef.current.has(id) || seededRef.current.has(id)) continue;
      const candidates = Array.isArray(entry.candidates) && entry.candidates.length
        ? entry.candidates
        : [entry.url, entry.source].filter((value) => typeof value === "string" && value);
      if (!candidates.length) {
        setResolvedImages((prev) => new Map(prev).set(id, { status: "error", error: "没有可显示的图片地址。" }));
        continue;
      }
      const token = { pending: true };
      leasesRef.current.set(id, token);
      setResolvedImages((prev) => new Map(prev).set(id, { status: "loading" }));
      const load = async () => {
        let failure = null;
        for (const candidate of candidates) {
          let lease = null;
          try {
            lease = acquireImage(candidate, false);
            if (!aliveRef.current || leasesRef.current.get(id) !== token) {
              lease.release?.();
              return;
            }
            leasesRef.current.set(id, lease);
            const initialUrl = lease.url;
            if (initialUrl) {
              setResolvedImages((prev) => new Map(prev).set(id, { status: "ready", url: initialUrl, source: candidate }));
            }
            const url = initialUrl || await lease.promise;
            if (!aliveRef.current || leasesRef.current.get(id) !== lease) {
              lease.release?.();
              return;
            }
            setResolvedImages((prev) => new Map(prev).set(id, { status: "ready", url, source: candidate }));
            return;
          } catch (error) {
            const owned = leasesRef.current.get(id);
            lease?.release?.();
            if (!aliveRef.current || (owned !== lease && owned !== token)) return;
            failure = error;
            if (error?.code === "CANCELLED" || error?.code === "ACCOUNT_CHANGED") {
              failure = error;
              break;
            }
            leasesRef.current.set(id, token);
          }
        }
        if (!aliveRef.current || leasesRef.current.get(id) !== token) return;
        leasesRef.current.delete(id);
        setResolvedImages((prev) => new Map(prev).set(id, { status: "error", error: failure?.message || "图片加载失败" }));
      };
      void load();
    }
  }, [index, windowIds.join("|")]);

  useEffect(() => {
    imageGalleryActive.set(true);
    const unreg = registerBackHandler(onClose, 1);
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      imageGalleryActive.set(false);
      unreg();
      window.removeEventListener("keydown", onKey, true);
    };
  }, [onClose]);

  const handleShare = async () => {
    try {
      const share = window.ToolBox?.share;
      if (typeof share?.image === "function" && activeUrl && shareableImageType(activeUrl)) {
        const blob = await readShareableImage(activeUrl);
        await share.image(blob);
        return;
      }
      if (activeSource) {
        await shareText(activeSource);
      } else {
        toast.error("当前图片无法分享。");
      }
    } catch (error) {
      if (error?.code !== "CANCELLED" && error?.name !== "AbortError") {
        toast.error(error?.message || "分享图片失败，请重试。");
      }
    }
  };

  // The lightbox image is centered; getBoundingClientRect().center stays equal to
  // the untransformed center plus our translate, even while scaling around center.
  const baseCenter = () => {
    const img = imageRef.current;
    const view = viewRef.current;
    if (!img) return { x: 0, y: 0 };
    const rect = img.getBoundingClientRect();
    return {
      x: rect.left + rect.width / 2 - view.x,
      y: rect.top + rect.height / 2 - view.y,
    };
  };

  const applyView = (animate = false) => {
    const img = imageRef.current;
    if (!img) return;
    const { scale, x, y } = viewRef.current;
    img.style.transition = animate && !isReducedMotion() ? "transform 240ms var(--sp-spatial)" : "none";
    img.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${scale})`;
    img.style.cursor = scale > 1.05 ? "grab" : "zoom-in";
  };

  const clampView = (scale, x, y) => {
    const img = imageRef.current;
    const boundedScale = Math.min(5, Math.max(1, scale));
    const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 0;
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 0;
    if (!img) return { scale: boundedScale, x, y };
    // The image is not centred in the viewport when the caption and safe-area
    // insets differ, so clamp against its real base centre rather than the
    // viewport centre. This keeps both scaled edges reachable.
    const base = baseCenter();
    const halfW = img.offsetWidth * boundedScale / 2;
    const halfH = img.offsetHeight * boundedScale / 2;
    const maxRight = Math.max(0, halfW - base.x);
    const maxLeft = Math.max(0, halfW - (viewportWidth - base.x));
    const maxDown = Math.max(0, halfH - base.y);
    const maxUp = Math.max(0, halfH - (viewportHeight - base.y));
    return {
      scale: boundedScale,
      x: Math.min(maxRight, Math.max(-maxLeft, x)),
      y: Math.min(maxDown, Math.max(-maxUp, y)),
    };
  };

  const setView = (view, animate) => {
    viewRef.current = view;
    applyView(animate);
  };

  const settleView = (animate = true) => {
    const current = viewRef.current;
    if (current.scale <= 1.02) {
      if (current.scale !== 1 || current.x !== 0 || current.y !== 0) {
        setView({ scale: 1, x: 0, y: 0 }, animate);
      }
      return;
    }
    const clamped = clampView(current.scale, current.x, current.y);
    if (clamped.scale !== current.scale || clamped.x !== current.x || clamped.y !== current.y) {
      setView(clamped, animate);
    }
  };

  // Stop an in-flight zoom transition by taking over the exact painted matrix.
  // Without this, the next gesture starts from the transition's target (1x/2.2x)
  // and the image visibly snaps before it can be dragged.
  const readRenderedView = () => {
    const img = imageRef.current;
    if (!img) return;
    const rendered = getComputedStyle(img).transform;
    if (!rendered || rendered === "none") {
      viewRef.current = { scale: 1, x: 0, y: 0 };
      return;
    }
    try {
      const matrix = new DOMMatrixReadOnly(rendered);
      const scale = Math.hypot(matrix.a, matrix.b);
      if (Number.isFinite(scale) && scale > 0) {
        viewRef.current = { scale, x: matrix.e, y: matrix.f };
      }
    } catch { /* keep the last known view */ }
  };

  const changeIndex = (next) => {
    const bounded = Math.max(0, Math.min(gallery.length - 1, next));
    if (bounded === index) return;
    pointersRef.current.clear();
    gestureRef.current = null;
    lastTapRef.current = { time: 0, x: 0, y: 0 };
    viewRef.current = { scale: 1, x: 0, y: 0 };
    setActivePortalId(gallery[bounded]?.portalId ?? null);
    applyView(false);
  };

  const zoomAt = (clientX, clientY) => {
    const img = imageRef.current;
    const current = viewRef.current;
    if (!img) return;
    if (current.scale > 1.05) {
      setView({ scale: 1, x: 0, y: 0 }, true);
      lastTapRef.current = { time: 0, x: 0, y: 0 };
      return;
    }
    const base = baseCenter();
    const target = 2.2;
    const focusX = clientX - base.x;
    const focusY = clientY - base.y;
    const contentX = (focusX - current.x) / current.scale;
    const contentY = (focusY - current.y) / current.scale;
    setView(clampView(target, focusX - contentX * target, focusY - contentY * target), true);
    lastTapRef.current = { time: 0, x: 0, y: 0 };
  };

  const cancelPointers = () => {
    if (!pointersRef.current.size) return;
    pointersRef.current.clear();
    gestureRef.current = null;
    lastTapRef.current = { time: 0, x: 0, y: 0 };
    settleView(true);
  };

  useEffect(() => {
    const onResize = () => {
      const current = viewRef.current;
      const clamped = clampView(current.scale, current.x, current.y);
      if (clamped.scale !== current.scale || clamped.x !== current.x || clamped.y !== current.y) {
        setView(clamped, false);
      }
    };
    const unsubReset = subscribeGestureReset(cancelPointers);
    window.addEventListener("resize", onResize);
    return () => {
      unsubReset();
      window.removeEventListener("resize", onResize);
    };
  }, []);

  const previousLightboxIndexRef = useRef(index);
  useEffect(() => {
    viewRef.current = { scale: 1, x: 0, y: 0 };
    lastTapRef.current = { time: 0, x: 0, y: 0 };
    applyView(false);
    const switched = previousLightboxIndexRef.current !== index;
    previousLightboxIndexRef.current = index;
    const image = imageRef.current;
    if (switched && image && !isReducedMotion() && typeof image.animate === "function") {
      image.animate([{ opacity: 0.25 }, { opacity: 1 }], { duration: 180, easing: "ease-out" });
    }
  }, [index, activeUrl]);

  useEffect(() => {
    applyView(false);
  }, []);

  const beginPoint = (id, x, y, onStage, onImage) => {
    const img = imageRef.current;
    if (!img) return;
    readRenderedView();
    applyView(false);
    pointersRef.current.set(id, { x, y });
    const count = pointersRef.current.size;
    if (count === 1) {
      gestureRef.current = {
        mode: "pan",
        startX: x,
        startY: y,
        lastX: x,
        lastY: y,
        lastMoveAt: performance.now(),
        startView: { ...viewRef.current },
        startedAt: performance.now(),
        moved: false,
        pinched: false,
        startedOnBackground: onStage,
        startedOnImage: onImage,
      };
    } else if (count === 2) {
      const previous = gestureRef.current;
      const [first, second] = [...pointersRef.current.values()];
      gestureRef.current = {
        mode: "pinch",
        startDist: Math.max(1, Math.hypot(first.x - second.x, first.y - second.y)),
        startMid: { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 },
        startView: { ...viewRef.current },
        base: baseCenter(),
        startedAt: performance.now(),
        moved: true,
        pinched: true,
        startedOnBackground: previous?.startedOnBackground ?? false,
        startedOnImage: previous?.startedOnImage ?? false,
      };
    }
  };

  const movePoint = (id, x, y) => {
    if (!pointersRef.current.has(id)) return;
    pointersRef.current.set(id, { x, y });
    const gesture = gestureRef.current;
    const img = imageRef.current;
    if (!gesture || !img) return;
    if (gesture.mode === "pan" && pointersRef.current.size === 1) {
      const dx = x - gesture.startX;
      const dy = y - gesture.startY;
      if (Math.abs(dx) > 6 || Math.abs(dy) > 6) gesture.moved = true;
      gesture.lastX = x;
      gesture.lastY = y;
      gesture.lastMoveAt = performance.now();
      if (gesture.startView.scale <= 1) return;
      setView(clampView(gesture.startView.scale, gesture.startView.x + dx, gesture.startView.y + dy), false);
      return;
    }
    if (gesture.mode === "pinch" && pointersRef.current.size >= 2) {
      const [first, second] = [...pointersRef.current.values()].slice(0, 2);
      const distance = Math.max(1, Math.hypot(first.x - second.x, first.y - second.y));
      const mid = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
      const nextScale = Math.min(5, Math.max(1, gesture.startView.scale * distance / gesture.startDist));
      const contentX = (gesture.startMid.x - gesture.base.x - gesture.startView.x) / gesture.startView.scale;
      const contentY = (gesture.startMid.y - gesture.base.y - gesture.startView.y) / gesture.startView.scale;
      setView(
        clampView(
          nextScale,
          mid.x - gesture.base.x - contentX * nextScale,
          mid.y - gesture.base.y - contentY * nextScale,
        ),
        false,
      );
    }
  };

  const endPoint = (id, x, y, cancelled) => {
    if (!pointersRef.current.has(id)) return;
    pointersRef.current.delete(id);
    const gesture = gestureRef.current;
    const remaining = pointersRef.current.size;
    if (remaining > 0) {
      if (remaining >= 2 && gesture?.mode === "pinch") {
        const [first, second] = [...pointersRef.current.values()];
        gestureRef.current = {
          mode: "pinch",
          startDist: Math.max(1, Math.hypot(first.x - second.x, first.y - second.y)),
          startMid: { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 },
          startView: { ...viewRef.current },
          base: baseCenter(),
          startedAt: performance.now(),
          moved: true,
          pinched: true,
          startedOnBackground: gesture.startedOnBackground,
          startedOnImage: gesture.startedOnImage,
        };
      } else if (remaining === 1 && gesture?.mode === "pinch") {
        const [point] = [...pointersRef.current.values()];
        gestureRef.current = {
          mode: "pan",
          startX: point.x,
          startY: point.y,
          startView: { ...viewRef.current },
          startedAt: performance.now(),
          moved: true,
          pinched: true,
          startedOnBackground: false,
          startedOnImage: false,
        };
      }
      return;
    }
    let shouldClose = false;
    if (gesture) {
      const now = performance.now();
      const atBaseScale = viewRef.current.scale <= 1.05;
      if (!cancelled && gesture.mode === "pan" && atBaseScale && !gesture.pinched) {
        const dx = x - gesture.startX;
        const dy = y - gesture.startY;
        if (gesture.moved && Math.abs(dx) >= 60 && Math.abs(dx) > Math.abs(dy) * 1.2) {
          if (dx < 0) {
            if (index < gallery.length - 1) changeIndex(index + 1);
          } else if (index > 0) {
            changeIndex(index - 1);
          } else if (Math.abs(dx) >= 90) {
            shouldClose = true;
          }
          gestureRef.current = null;
          lastTapRef.current = { time: 0, x: 0, y: 0 };
          if (shouldClose) onClose();
          return;
        }
        const dt = Math.max(1, now - gesture.lastMoveAt);
        const downwardSpeed = (gesture.lastY - gesture.startY) / dt;
        const flickDown = dy > 24 && dt < 220 && downwardSpeed > 0.5;
        if (gesture.moved && (dy >= 90 || flickDown)) {
          gestureRef.current = null;
          lastTapRef.current = { time: 0, x: 0, y: 0 };
          onClose();
          return;
        }
      }
      settleView(true);
      const isTap = !cancelled && gesture.mode === "pan" && !gesture.moved && !gesture.pinched
        && now - gesture.startedAt < 300;
      if (isTap) {
        if (gesture.startedOnBackground) {
          lastTapRef.current = { time: 0, x: 0, y: 0 };
          shouldClose = true;
        } else if (gesture.startedOnImage) {
          const last = lastTapRef.current;
          if (last.time > 0 && now - last.time < 300
              && Math.hypot(x - last.x, y - last.y) < 28) {
            zoomAt(x, y);
          } else {
            lastTapRef.current = { time: now, x, y };
          }
        } else {
          lastTapRef.current = { time: 0, x: 0, y: 0 };
        }
      } else {
        lastTapRef.current = { time: 0, x: 0, y: 0 };
      }
    }
    gestureRef.current = null;
    if (shouldClose) onClose();
  };

  const onPointerDown = (event) => {
    if (event.pointerType === "touch") return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const img = imageRef.current;
    if (!img) return;
    const onStage = event.target === event.currentTarget;
    const onImage = event.target === img;
    if (!onStage && !onImage) return;
    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch { /* Synthetic pointer events have no capture target. */ }
    beginPoint(event.pointerId, event.clientX, event.clientY, onStage, onImage);
  };

  const onPointerMove = (event) => {
    if (event.pointerType === "touch") return;
    if (!pointersRef.current.has(event.pointerId)) return;
    if (event.cancelable) event.preventDefault();
    movePoint(event.pointerId, event.clientX, event.clientY);
  };

  const onPointerEnd = (event, cancelled) => {
    if (event.pointerType === "touch") return;
    endPoint(event.pointerId, event.clientX, event.clientY, cancelled);
  };

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return undefined;
    const keyFor = (touch) => `touch:${touch.identifier}`;
    const onButtonTarget = (target) => Boolean(target?.closest?.(".lightboxBtn, button"));
    const onTouchStart = (event) => {
      if (event.touches.length === 1 && event.changedTouches.length === 1) cancelPointers();
      const target = event.target;
      if (onButtonTarget(target)) return;
      const img = imageRef.current;
      if (!img) return;
      const onImage = target === img;
      const onStage = target === stage || Boolean(target?.closest?.("p"));
      if (!onStage && !onImage) return;
      if (event.cancelable) event.preventDefault();
      // Drop any stale touch entries whose identifier is no longer active.
      const activeTouchIds = new Set([...event.touches].map((t) => keyFor(t)));
      for (const existingKey of [...pointersRef.current.keys()]) {
        if (existingKey.startsWith("touch:") && !activeTouchIds.has(existingKey)) {
          pointersRef.current.delete(existingKey);
        }
      }
      for (const touch of event.changedTouches) {
        const key = keyFor(touch);
        if (!pointersRef.current.has(key)) {
          beginPoint(key, touch.clientX, touch.clientY, onStage, onImage);
        }
      }
    };
    const onTouchMove = (event) => {
      if (onButtonTarget(event.target) || !pointersRef.current.size) return;
      if (event.cancelable) event.preventDefault();
      for (const touch of event.changedTouches) {
        movePoint(keyFor(touch), touch.clientX, touch.clientY);
      }
    };
    const onTouchEnd = (event) => {
      if (onButtonTarget(event.target) || !pointersRef.current.size) return;
      if (event.cancelable) event.preventDefault();
      for (const touch of event.changedTouches) {
        endPoint(keyFor(touch), touch.clientX, touch.clientY, false);
      }
    };
    const onTouchCancel = (event) => {
      if (onButtonTarget(event.target) || !pointersRef.current.size) return;
      for (const touch of event.changedTouches) {
        endPoint(keyFor(touch), touch.clientX, touch.clientY, true);
      }
    };
    stage.addEventListener("touchstart", onTouchStart, { passive: false });
    stage.addEventListener("touchmove", onTouchMove, { passive: false });
    stage.addEventListener("touchend", onTouchEnd, { passive: false });
    stage.addEventListener("touchcancel", onTouchCancel, { passive: false });
    return () => {
      stage.removeEventListener("touchstart", onTouchStart);
      stage.removeEventListener("touchmove", onTouchMove);
      stage.removeEventListener("touchend", onTouchEnd);
      stage.removeEventListener("touchcancel", onTouchCancel);
    };
  }, [onClose, index, gallery.length]);

  useEffect(() => {
    toast.dismiss();
  }, []);

  const lightboxNode = (
    <div
      ref={stageRef}
      className="lightbox"
      role="dialog"
      aria-modal="true"
      aria-label="图片预览"
      style={{ touchAction: "none" }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => onPointerEnd(e, false)}
      onPointerCancel={(e) => onPointerEnd(e, true)}
      onLostPointerCapture={(e) => {
        if (e.pointerType === "touch") return;
        if (pointersRef.current.has(e.pointerId)) onPointerEnd(e, true);
      }}
    >
      <div className="lightboxBar">
        <button
          type="button"
          className="lightboxBtn"
          aria-label="分享图片"
          onClick={() => { void handleShare(); }}
        >
          <Share2 size={18} />
        </button>
        <button
          type="button"
          className="lightboxBtn"
          aria-label="关闭预览"
          onClick={onClose}
        >
          <X size={20} />
        </button>
      </div>
      {activeUrl ? (
        <img
          ref={imageRef}
          src={activeUrl}
          alt={active.alt || active.title || ""}
          draggable={false}
          onDragStart={(e) => e.preventDefault()}
          onError={() => {
            if (active?.portalId == null) return;
            const lease = leasesRef.current.get(active.portalId);
            leasesRef.current.delete(active.portalId);
            lease?.invalidate?.();
            lease?.release?.();
            setResolvedImages((prev) => new Map(prev).set(active.portalId, { status: "error", error: "图片加载失败" }));
          }}
          style={{
            userSelect: "none",
            WebkitUserSelect: "none",
            cursor: "zoom-in",
          }}
        />
      ) : (
        <p
          role="status"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            margin: "12px 16px 0",
            fontSize: 14,
            color: "rgba(255,255,255,0.78)",
            textAlign: "center",
          }}
        >
          {storedImage?.status === "error" ? "图片加载失败" : (
            <>
              <span className="v2-spin" aria-label="加载图片" />
              加载图片…
            </>
          )}
        </p>
      )}
      {(active.alt || active.title) && (
        <p style={{ margin: "12px 16px 0", fontSize: 13, color: "rgba(255,255,255,0.78)", textAlign: "center", maxWidth: 440 }}>
          {active.alt || active.title}
        </p>
      )}
      {gallery.length > 1 && (
        <div className="lightboxPager" aria-label="图片导航">
          <button
            type="button"
            className="lightboxBtn"
            aria-label="上一张"
            disabled={index === 0}
            onClick={() => changeIndex(index - 1)}
          >
            <ChevronLeft size={18} />
          </button>
          <span className="lightboxCount">{index + 1} / {gallery.length}</span>
          <button
            type="button"
            className="lightboxBtn"
            aria-label="下一张"
            disabled={index === gallery.length - 1}
            onClick={() => changeIndex(index + 1)}
          >
            <ChevronRight size={18} />
          </button>
        </div>
      )}
    </div>
  );
  return typeof document !== "undefined" ? createPortal(lightboxNode, document.body) : lightboxNode;
}

let pendingPullEnter = null;

export default function ReaderView({ articleId, articles = [], nav, isDualPane = false }) {
  const numericId = Number(articleId);
  const currentActive = useStore(activeArticle);
  const revisions = useStore(articleContentRevision);
  const loadingFullTextId = useStore(fullTextLoadingId);
  const summaries = useStore(aiSummaries);
  const settings = useStore(settingsState);
  const allFeeds = useStore(feeds);
  const speech = useStore(speechState);
  const integrationsAvailable = useStore(hasIntegrations);

  const [loadError, setLoadError] = useState("");
  const [notFound, setNotFound] = useState(false);
  const [wordCount, setWordCount] = useState(0);
  const [dockMini, setDockMini] = useState(false);
  const [chromeHidden, setChromeHidden] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const hasOpenedSummaryRef = useRef(false);
  if (summaryOpen) hasOpenedSummaryRef.current = true;
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const appearanceFrameRef = useRef(0);
  const [lightbox, setLightbox] = useState(null);
  const [imageGallery, setImageGallery] = useState([]);
  const [savingThirdParty, setSavingThirdParty] = useState(false);

  const rootRef = useRef(null);
  const scrollRef = useRef(null);
  const copyRef = useRef(null);
  const bodyRef = useRef(null);
  const progressRef = useRef(null);
  const nextRowRef = useRef(null);
  const markedReadIdRef = useRef(null);
  const miniRef = useRef(false);
  const chromeHiddenRef = useRef(false);
  const suppressNextRowClickRef = useRef(0);
  const speechActiveRef = useRef(false);
  const scrollMotionRef = useRef({ last: 0, up: 0, down: 0 });
  const swipeBlockedRef = useRef(false);

  const article = currentActive && Number(currentActive.id) === numericId ? currentActive : null;
  useLayoutEffect(() => {
    if (!pendingPullEnter || !article) return;
    const copy = copyRef.current;
    if (!copy) return;
    const animatePull = pendingPullEnter === numericId;
    pendingPullEnter = null;
    if (!animatePull || !copy.animate || isReducedMotion()) return;
    copy.animate(
      [{ opacity: 0, transform: "translateY(18px)" }, { opacity: 1, transform: "translateY(0)" }],
      { duration: 260, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
  }, [numericId, Boolean(article)]);
  const fallbackSummaryItem = useMemo(
    () => (Array.isArray(articles) ? articles.find((item) => Number(item?.id) === numericId) : null),
    [articles, numericId],
  );
  const revision = revisions[String(numericId)] || 0;

  const speechActive = speech.phase !== "idle";
  speechActiveRef.current = speechActive;
  swipeBlockedRef.current = Boolean(summaryOpen || appearanceOpen || moreOpen || lightbox);

  useEffect(() => {
    const root = document.documentElement;
    const clearance = speechActive ? "speech" : chromeHidden ? "none" : "dock";
    root.dataset.toastClearance = clearance;
    return () => {
      if (root.dataset.toastClearance === clearance) delete root.dataset.toastClearance;
    };
  }, [speechActive, chromeHidden]);

  useEffect(() => {
    if (summaryOpen || appearanceOpen || moreOpen || lightbox) {
      window.getSelection?.()?.removeAllRanges?.();
    }
  }, [summaryOpen, appearanceOpen, moreOpen, lightbox]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;
    const bar = root.querySelector(".v2Bar");
    const dock = root.querySelector(".dock");
    if (bar) bar.inert = chromeHidden;
    if (dock) dock.inert = chromeHidden;
    return () => {
      if (bar) bar.inert = false;
      if (dock) dock.inert = false;
    };
  }, [chromeHidden]);

  // Clear activeArticle and any stale gallery flag when ReaderView unmounts.
  useEffect(() => () => {
    activeArticle.set(null);
    imageGalleryActive.set(false);
  }, []);

  // Load full article from cache whenever articleId or content revision changes.
  // Defer DB read + JSON validation until the phone push animation settles so the
  // entrance glides at 60fps showing the instant header from list metadata.
  useEffect(() => {
    if (!Number.isSafeInteger(numericId) || numericId <= 0) return undefined;
    setLoadError("");
    setNotFound(false);
    let read = null;
    const stopWait = afterReaderMove(() => {
      read = startArticleRead(numericId, {
        load: getArticleById,
        getCurrent: () => activeArticle.get(),
        getAcknowledgedState: getAcknowledgedArticleState,
        publish: (next) => activeArticle.set(next),
        notFound: () => setNotFound(true),
        onError: (err) => {
          if (err?.code !== "ACCOUNT_CHANGED") {
            setLoadError(err?.message || "加载文章失败，请重试。");
          }
        },
      });
    });
    return () => {
      stopWait();
      read?.cancel();
    };
  }, [numericId, revision]);

  // Reset UI scroll / dock / overlays when switching to a different article.
  useEffect(() => {
    window.getSelection?.()?.removeAllRanges?.();
    setSummaryOpen(false);
    setAppearanceOpen(false);
    setMoreOpen(false);
    setLightbox(null);
    miniRef.current = false;
    setDockMini(false);
    chromeHiddenRef.current = false;
    setChromeHidden(false);
    scrollMotionRef.current = { last: 0, up: 0, down: 0 };
    if (progressRef.current) {
      progressRef.current.style.setProperty("--p", "0");
      progressRef.current.dataset.bottom = "false";
    }
    if (scrollRef.current && scrollRef.current.scrollTop !== 0) scrollRef.current.scrollTop = 0;
    setWordCount(0);
  }, [numericId]);

  // Queue mark-as-read once per opened unread article, after the push transition lands
  // so ListView underneath never re-renders mid-slide.
  useEffect(() => {
    if (!article || Number(article.id) !== numericId) return undefined;
    if (markedReadIdRef.current === numericId) return undefined;
    return afterReaderMove(() => {
      if (markedReadIdRef.current === numericId) return;
      markedReadIdRef.current = numericId;
      if (article.status !== "read") {
        void handleMarkRead(article);
      }
    });
  }, [article, numericId]);

  // Track and restore reading position per article after the slide settles.
  useEffect(() => {
    if (!article || Number(article.id) !== numericId) return undefined;
    const area = scrollRef.current;
    const root = bodyRef.current;
    if (!area || !root) return undefined;
    let alive = true;
    let cleanup = null;
    const stopWait = afterReaderMove(() => {
      if (!alive) return;
      void loadReadingPosition({ forRestore: true })
        .catch(() => null)
        .then((saved) => {
          if (!alive) return;
          cleanup = trackReadingPosition(area, root, numericId, saved) || null;
        });
    });
    return () => {
      alive = false;
      stopWait();
      cleanup?.();
    };
  }, [article?.id, numericId, settings.rememberReading]);

  // Per-feed 进入自动全文 and Telegram posts: opening an article extracts
  // the full text once, exactly like tapping the 全文 button. Telegram posts
  // default to this without opting the feed in. One attempt per article per
  // reader mount: a failure never loops, and the manual toggle (including
  // switching back to the subscription version) stays untouched.
  const autoFullAttemptedRef = useRef(new Set());
  useEffect(() => {
    const feedId = article?.feedId ?? article?.feed?.id ?? article?.feed_id;
    if (article?.id == null || article.shownOriginal) return;
    if (autoFullAttemptedRef.current.has(article.id)) return;
    if (loadingFullTextId != null) return;
    if (!shouldAutoFullText({
      article,
      feedId,
      feedEnabled: feedId != null && feedAutoFullTextEnabled(settings, feedId),
    })) return;
    autoFullAttemptedRef.current.add(article.id);
    void handleToggleContent(article);
  }, [article?.id, article?.url, article?.shownOriginal, article?.feedId, article?.feed?.id, article?.feed_id, settings.feedAutoFullText, loadingFullTextId]);

  // Load online reading font subsets incrementally after the push animation lands.
  useEffect(() => {
    if (!article || Number(article.id) !== numericId) return undefined;
    let alive = true;
    let stopFonts = null;
    const stopWait = afterReaderMove(() => {
      if (!alive) return;
      stopFonts = startReadingFontLoader(settings.fontFamily, { articleId: numericId });
    });
    return () => {
      alive = false;
      stopWait();
      stopFonts?.();
    };
  }, [settings.fontFamily, article?.id, numericId]);

  // Register system back handler on mobile single-pane mode.
  useEffect(() => {
    if (isDualPane) return undefined;
    return registerBackHandler(() => nav?.closeArticle?.(), 0);
  }, [isDualPane, nav]);

  // Passive scroll handler: 2px progress bar, dock mini, and reader chrome hide/reveal.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    const onScroll = () => {
      const now = el.scrollTop;
      const motion = scrollMotionRef.current;
      if (el.dataset.readingRestoring === "true") {
        motion.last = now;
        motion.up = 0;
        motion.down = 0;
        if (chromeHiddenRef.current) {
          chromeHiddenRef.current = false;
          setChromeHidden(false);
        }
        return;
      }
      const delta = now - motion.last;
      motion.last = now;
      const range = Math.max(0, el.scrollHeight - el.clientHeight);
      const progress = range > 0 ? Math.min(1, Math.max(0, now / range)) : 0;
      if (progressRef.current) {
        progressRef.current.style.setProperty("--p", progress.toFixed(4));
        progressRef.current.dataset.bottom = progress >= 0.995 ? "true" : "false";
      }
      if (delta < 0) {
        motion.up += -delta;
        motion.down = 0;
      } else if (delta > 0) {
        motion.down += delta;
        motion.up = 0;
      }
      if (now <= 24 || motion.up > 12) {
        if (chromeHiddenRef.current) {
          chromeHiddenRef.current = false;
          setChromeHidden(false);
        }
      } else if (motion.down > 16 && now > 48 && !chromeHiddenRef.current) {
        chromeHiddenRef.current = true;
        setChromeHidden(true);
      }
      if (speechActiveRef.current) {
        if (miniRef.current) {
          miniRef.current = false;
          setDockMini(false);
        }
        return;
      }
      if (motion.up >= 18 || now <= 24 || (range > 0 && range - now < 24)) {
        if (miniRef.current) {
          miniRef.current = false;
          setDockMini(false);
        }
        motion.down = 0;
      } else if (motion.down > 64 && now > 88) {
        if (!miniRef.current) {
          miniRef.current = true;
          setDockMini(true);
        }
      }
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [numericId]);

  // Compute prev/next articles and next unread article from the route's own sequence.
  const { prevArticle, nextArticle, nextUnread } = useMemo(() => {
    if (!Array.isArray(articles) || !articles.length) {
      return { prevArticle: null, nextArticle: null, nextUnread: null };
    }
    const idx = articles.findIndex((item) => Number(item?.id) === numericId);
    if (idx < 0) return { prevArticle: null, nextArticle: null, nextUnread: null };
    const prev = idx > 0 ? articles[idx - 1] : null;
    const next = idx < articles.length - 1 ? articles[idx + 1] : null;
    const isRead = (item) => (getOptimisticArticleState(item?.id)?.status
      ?? getAcknowledgedArticleState(item?.id)?.status ?? item?.status) === "read";
    let unread = null;
    for (let i = idx + 1; i < articles.length; i += 1) {
      if (!isRead(articles[i])) {
        unread = articles[i];
        break;
      }
    }
    return { prevArticle: prev, nextArticle: next, nextUnread: unread };
  }, [articles, numericId, currentActive?.status]);

  // While the current article settles, idle-prefetch adjacent unread articles
  // from local storage only (no network, bounded LRU, automatically bypassed
  // in background/extreme tiers).
  useEffect(() => {
    if (!article) return undefined;
    const targets = [nextUnread, nextArticle, prevArticle].filter(Boolean);
    if (!targets.length) return undefined;
    const run = () => {
      for (const target of targets) void prefetchArticleReading(target);
    };
    let idle = null;
    let timer = null;
    if (typeof requestIdleCallback === "function") {
      idle = requestIdleCallback(run, { timeout: 1200 });
    } else {
      timer = setTimeout(run, 450);
    }
    return () => {
      if (idle != null) cancelIdleCallback(idle);
      if (timer) clearTimeout(timer);
    };
  }, [article?.id, numericId, nextUnread?.id, nextArticle?.id, prevArticle?.id]);

  // Dedicated Pull-to-Next-Unread mounted ONLY on bottom .nextRow.
  useLayoutEffect(() => {
    const row = nextRowRef.current;
    if (!row || !nextUnread) return undefined;
    let cancelLeave;
    const detach = attachPullNext({
      row,
      scroller: scrollRef.current,
      getCopy: () => copyRef.current,
      canPull: () => !swipeBlockedRef.current,
      canStartPull: () => bodyRef.current?.dataset.readingComplete === "true",
      onCommit: () => {
        lightHaptic();
        const scroller = scrollRef.current;
        const enter = () => {
          if (nav?.openArticle?.(nextUnread, numericId) !== false) {
            pendingPullEnter = Number(nextUnread.id);
          }
        };
        if (!scroller?.animate || isReducedMotion()) {
          enter();
          return;
        }
        if (scroller.dataset.pullLeaving === "true") return;
        scroller.dataset.pullLeaving = "true";
        const releaseMove = acquireMoving();
        let timer = 0;
        let animation;
        const cleanup = () => {
          if (cancelLeave !== cleanup) return false;
          cancelLeave = null;
          clearTimeout(timer);
          delete scroller.dataset.pullLeaving;
          releaseMove();
          try { animation?.cancel(); } catch { /* animation already torn down */ }
          return true;
        };
        const finish = () => {
          if (cleanup()) enter();
        };
        cancelLeave = cleanup;
        try {
          animation = scroller.animate(
            [{ opacity: 1, transform: "translateY(0)" }, { opacity: 0, transform: "translateY(-14px)" }],
            { duration: 150, easing: "ease-out", fill: "forwards" },
          );
          Promise.resolve(animation.finished).then(finish, cleanup);
          timer = setTimeout(finish, 330);
        } catch {
          finish();
        }
      },
    });
    const unsubReset = subscribeGestureReset(() => cancelLeave?.());
    return () => {
      cancelLeave?.();
      unsubReset();
      detach();
    };
  }, [numericId, nextUnread, nav, Boolean(article), notFound, Boolean(loadError)]);

  // Top-level, capture-phase right-swipe back for the phone reader
  // (!isDualPane). Window capture keeps the gesture alive no matter which
  // descendant receives the touch (links, media, wrappers that call
  // stopPropagation, stale selection, entrance animation); only chrome, form
  // fields, pre/table scrollers and open overlays opt out.
  useLayoutEffect(() => {
    if (isDualPane) return undefined;
    const root = rootRef.current;
    if (!root) return undefined;
    const pane = root.closest(".nf-pane-reader") || root;
    const list = pane.previousElementSibling;
    let gesture = null;
    let settleTimer = 0;

    const clearSettle = () => {
      if (settleTimer) {
        clearTimeout(settleTimer);
        settleTimer = 0;
      }
    };

    const resetStyle = () => {
      pane.style.transition = "";
      pane.style.transform = "";
      if (list) Object.assign(list.style, { transition: "", transform: "", opacity: "" });
    };

    const interrupt = () => {
      const prev = gesture;
      gesture = null;
      clearSettle();
      prev?.releaseMoving?.();
      resetStyle();
    };

    const OVERLAY_SELECTOR = ".sheetVeil, .veil, .lightbox, dialog[open], [role='dialog'][aria-modal='true'], [data-nf-popover='open'], .fontMenuVeil";
    const OVERLAY_CANDIDATE = ".sheetVeil, .veil, .lightbox, dialog, [role='dialog'], .fontMenuVeil";
    const overlayOpen = () => {
      const layers = document.querySelectorAll(OVERLAY_SELECTOR);
      for (const el of layers) {
        if (el.closest("[data-exiting='true'], [data-nextflux-released]")) continue;
        const style = window.getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden" || style.pointerEvents === "none") continue;
        return true;
      }
      return false;
    };
    const blocked = () => swipeBlockedRef.current || overlayOpen();
    const ignoreTarget = (target) => target instanceof Element
      && Boolean(target.closest(".v2Bar, .dock, .speechBar, input, textarea, select, [contenteditable]:not([contenteditable='false'])"));
    const horizontalScroller = (start) => {
      let node = start instanceof Element ? start : null;
      while (node && node !== pane && node !== document.body) {
        if (node.scrollWidth > node.clientWidth + 2) {
          const overflowX = window.getComputedStyle(node).overflowX;
          if (overflowX === "auto" || overflowX === "scroll") return node;
        }
        node = node.parentElement;
      }
      return null;
    };

    const onTouchStart = (e) => {
      if (e.touches.length !== 1 || blocked()) return interrupt();
      const touch = e.changedTouches[0];
      if (!touch) return interrupt();
      suppressNextRowClickRef.current = 0;
      // A single changed touch is a new contact, even when WebView reuses
      // its identifier after dropping the preceding end or cancel event.
      if (gesture) interrupt();
      if (ignoreTarget(e.target)) return;
      // Code blocks and tables keep native horizontal scrolling, but still run
      // through this controller so an edge drag cannot fall through to the
      // browser's overscroll history navigation.
      const block = e.target instanceof Element ? e.target.closest("pre, table") : null;
      if (block) {
        const scroller = horizontalScroller(block);
        gesture = {
          mode: "horizontal",
          id: touch.identifier,
          startX: touch.clientX,
          startY: touch.clientY,
          axis: "",
          scroller,
          scrollLeft: scroller ? scroller.scrollLeft : 0,
        };
        return;
      }
      const tuning = resolveSurfaceTuning("swipeBack");
      // Left-edge starts are accepted with a larger axis lock below instead
      // of being ignored: real finger contact centers often land inside the
      // system zone, and an OS takeover arrives as touchcancel (safe abort).
      gesture = {
        id: touch.identifier,
        width: pane.offsetWidth || window.innerWidth || 390,
        parallax: list && !isReducedMotion() && document.documentElement.dataset.nfPerf !== "true",
        tuning,
        edgeStart: touch.clientX < tuning.systemEdgePx,
        startX: touch.clientX,
        startY: touch.clientY,
        axis: "",
      };
    };

    const onTouchMove = (e) => {
      if (!gesture) return;
      if (e.touches.length !== 1 || swipeBlockedRef.current) return interrupt();
      const touch = [...e.changedTouches].find((item) => item.identifier === gesture.id);
      if (!touch) return;
      const dx = touch.clientX - gesture.startX;
      const dy = touch.clientY - gesture.startY;
      if (gesture.mode === "horizontal") {
        if (!gesture.axis) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) < 8) return;
          if (Math.abs(dx) > Math.abs(dy) * 1.2) gesture.axis = "h";
          else { gesture = null; return; }
        }
        if (e.cancelable) e.preventDefault();
        if (gesture.scroller) {
          const max = Math.max(0, gesture.scroller.scrollWidth - gesture.scroller.clientWidth);
          gesture.scroller.scrollLeft = Math.max(0, Math.min(max, gesture.scrollLeft - dx));
        }
        return;
      }
      if (!gesture.axis) {
        const lockPx = gesture.edgeStart
          ? Math.max(gesture.tuning.axisLockPx, 18)
          : gesture.tuning.axisLockPx;
        if (Math.max(Math.abs(dx), Math.abs(dy)) < lockPx) return;
        // A lingering text selection must not veto the back swipe; a clear
        // horizontal pull clears it and locks below.
        if (dx > 0 && dx > Math.abs(dy) * 1.2) {
          gesture.axis = "x";
          gesture.releaseMoving = acquireMoving();
          window.getSelection?.()?.removeAllRanges?.();
          toast.dismiss();
          clearSettle();
          gesture.base = Math.max(0, grabReader(pane));
          if (gesture.parallax) list.style.transition = "none";
          pane.style.transition = "none";
        } else if (dx > 0 && dx >= Math.abs(dy) * 0.8) {
          // Diagonal right swipe: keep the WebView from starting a vertical
          // pan/touchcancel before the horizontal axis locks.
          if (e.cancelable) e.preventDefault();
          return;
        } else {
          gesture = null;
          return;
        }
      }
      if (gesture.axis !== "x") return;
      if (e.cancelable) e.preventDefault();
      const width = gesture.width;
      const nextX = Math.max(0, Math.min(width, gesture.base + dx));
      if (gesture.parallax) Object.assign(list.style, listFrame(nextX / width));
      pane.style.transform = `translate3d(${nextX.toFixed(1)}px, 0, 0)`;
    };

    // Once a right swipe locks the horizontal axis, releasing it always
    // returns to the list; only cancellation, interruption or an overlay that
    // appeared after the last move keeps the reader in place.
    const finishSwipe = (cancelled) => {
      const g = gesture;
      gesture = null;
      g?.releaseMoving?.();
      if (!g || g.axis !== "x") return;
      const reduce = isReducedMotion();
      const commit = !cancelled && !blocked();

      if (commit) {
        // A right swipe that began on .nextRow must not also activate its click.
        suppressNextRowClickRef.current = performance.now() + 450;
        // Keep the dragged frame until App unmounts the pane. Resetting to
        // zero before React commits causes a one-frame flash on slower phones.
        nav?.closeArticle?.();
      } else {
        if (reduce) {
          resetStyle();
          return;
        }
        if (g.parallax) Object.assign(list.style, {
          transition: "transform 280ms var(--sp-press-release), opacity 280ms ease",
          ...listFrame(0),
        });
        pane.style.transition = "transform 280ms var(--sp-press-release)";
        pane.style.transform = "translate3d(0, 0, 0)";
        settleTimer = setTimeout(() => {
          settleTimer = 0;
          resetStyle();
        }, 290);
      }
    };

    const onTouchEnd = (e) => {
      if (!gesture) return;
      const match = [...e.changedTouches].find((item) => item.identifier === gesture.id);
      if (!match) return;
      if (gesture.mode === "horizontal") { gesture = null; return; }
      finishSwipe(false);
    };
    const onTouchCancel = (e) => {
      if (!gesture) return;
      const match = [...e.changedTouches].find((item) => item.identifier === gesture.id);
      if (!match) return;
      if (gesture.mode === "horizontal") { gesture = null; return; }
      finishSwipe(true);
    };

    // Interrupt in the same frame an overlay appears mid-drag. The observer
    // only reacts to overlay candidates, so pane/list style updates stay cheap.
    const observer = typeof MutationObserver === "function"
      ? new MutationObserver((records) => {
          if (!gesture || gesture.mode === "horizontal") return;
          for (const record of records) {
            if (record.type === "childList") {
              for (const node of record.addedNodes) {
                if (node.nodeType === 1
                  && (node.matches?.(OVERLAY_CANDIDATE) || node.querySelector?.(OVERLAY_CANDIDATE))
                  && overlayOpen()) {
                  interrupt();
                  return;
                }
              }
            } else if (record.target instanceof Element
              && record.target.matches?.(OVERLAY_CANDIDATE)
              && overlayOpen()) {
              interrupt();
              return;
            }
          }
        })
      : null;
    observer?.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["open", "class", "style", "hidden"],
    });

    const unsubReset = subscribeGestureReset(() => {
      suppressNextRowClickRef.current = 0;
      interrupt();
    });
    // Capture on window so descendants cannot stop propagation before us and
    // the touch origin does not need to be inside the article DOM.
    window.addEventListener("touchstart", onTouchStart, { capture: true, passive: true });
    window.addEventListener("touchmove", onTouchMove, { capture: true, passive: false });
    window.addEventListener("touchend", onTouchEnd, { capture: true, passive: true });
    window.addEventListener("touchcancel", onTouchCancel, { capture: true, passive: true });
    window.addEventListener("resize", interrupt);
    window.addEventListener("blur", interrupt);
    return () => {
      observer?.disconnect();
      unsubReset();
      window.removeEventListener("resize", interrupt);
      window.removeEventListener("blur", interrupt);
      interrupt();
      window.removeEventListener("touchstart", onTouchStart, true);
      window.removeEventListener("touchmove", onTouchMove, true);
      window.removeEventListener("touchend", onTouchEnd, true);
      window.removeEventListener("touchcancel", onTouchCancel, true);
    };
  }, [isDualPane, nav, numericId]);

  const feedId = article?.feedId ?? article?.feed_id ?? article?.feed?.id ?? fallbackSummaryItem?.feedId ?? null;
  const feedRecord = useMemo(
    () => (feedId != null ? allFeeds.find((f) => Number(f.id) === Number(feedId)) : null),
    [allFeeds, feedId],
  );
  const feedTitle = article?.feed?.title || feedRecord?.title || fallbackSummaryItem?.feedTitle || "订阅源";
  const articleLangRaw = article?.language || feedRecord?.language || "";
  const articleLang = /^[a-zA-Z]{2,8}(-[a-zA-Z0-9]{1,8})*$/.test(articleLangRaw) ? articleLangRaw : undefined;

  const displayTitle = article?.titleText || article?.title || fallbackSummaryItem?.titleText || fallbackSummaryItem?.title || "";
  const publishIso = article?.published_at || article?.created_at || fallbackSummaryItem?.published_at || "";
  const displayDate = publishIso && Number.isFinite(Date.parse(publishIso))
    ? (generateReadableDate(publishIso) || formatRelativeTime(publishIso))
    : "";
  const effectiveWords = wordCount || countFallbackWords(article?.content);

  const isStarred = article?.starred === 1 || article?.starred === true;
  const isRead = article?.status === "read";
  const isFullTextLoading = loadingFullTextId === numericId;
  const summaryEntry = summaries[String(numericId)];
  const isSummaryLoading = Boolean(summaryEntry?.loading);
  const isSummaryReady = Boolean(!isSummaryLoading && summaryEntry?.summary);
  const isSpeakingThis = speechActive && String(speech.articleId) === String(numericId);
  const speechRate = Number(settings.speechPlaybackRate) || 1;

  const handleWordCount = useCallback((count) => {
    setWordCount(count);
  }, []);

  const handleReextractMedia = useCallback(() => {
    if (article) void handleReloadFullText(article);
  }, [article?.id]);

  const openAppearanceFromMore = useCallback(() => {
    setMoreOpen(false);
    cancelAnimationFrame(appearanceFrameRef.current);
    appearanceFrameRef.current = requestAnimationFrame(() => {
      appearanceFrameRef.current = 0;
      setAppearanceOpen(true);
    });
  }, []);

  useEffect(() => () => cancelAnimationFrame(appearanceFrameRef.current), []);

  const imageGalleryRef = useRef([]);
  const handleImageGallery = useCallback((items) => {
    imageGalleryRef.current = items;
    setImageGallery(items);
  }, []);

  const handleOpenLightbox = useCallback((img) => {
    if (!img) return;
    const gallery = imageGalleryRef.current;
    let entry = img.portalId != null ? gallery.find((item) => item.portalId === img.portalId) : null;
    let images = gallery;
    if (!entry) {
      entry = {
        portalId: img.portalId ?? `fallback-${gallery.length}`,
        candidates: Array.isArray(img.candidates) ? img.candidates : [],
        alt: img.alt || "",
        title: img.title || "",
      };
      images = [...gallery, entry];
    }
    const index = Math.max(0, images.findIndex((item) => item.portalId === entry.portalId));
    setLightbox({ ...img, portalId: entry.portalId, candidates: entry.candidates, images, index });
  }, []);

  const handleBodyTap = (e) => {
    if (e.target.closest?.("a, button, img, video, audio")) return;
    if (window.getSelection?.()?.toString()) return;
    if (chromeHiddenRef.current) {
      chromeHiddenRef.current = false;
      setChromeHidden(false);
      scrollMotionRef.current.up = 0;
      scrollMotionRef.current.down = 0;
    }
    if (miniRef.current) {
      miniRef.current = false;
      setDockMini(false);
    }
  };

  const handleSpeechToggle = () => {
    if (!article) return;
    setMoreOpen(false);
    void speechController.toggle(article).catch((err) => {
      if (err?.code !== "CANCELLED") {
        toast.error(err?.message || "无法启动语音朗读，请检查 MiniMax 语音配置。");
      }
    });
  };

  const handleShareArticle = () => {
    if (!article) return;
    setMoreOpen(false);
    const payload = [displayTitle, article.url].filter(Boolean).join("\n");
    void shareText(payload);
  };

  const handleSaveThirdParty = async () => {
    if (!article || savingThirdParty) return;
    setSavingThirdParty(true);
    try {
      await minifluxAPI.saveToThirdParty(article.id);
      toast.success("已保存到第三方服务");
      setMoreOpen(false);
    } catch (err) {
      toast.error(err?.message || "保存失败，请重试。");
    } finally {
      setSavingThirdParty(false);
    }
  };

  const copyStyle = useMemo(
    () => ({
      "--reader-font": getFontFamilyValue(settings.fontFamily),
      "--reader-size": `${Number(settings.fontSize) || 16}px`,
      "--reader-leading": String(Number(settings.lineHeight) || 1.8),
      "--reader-measure": `${Number(settings.maxWidth) || 65}ch`,
      "--reader-title-scale": String(Number(settings.titleFontSize) || 1.52),
    }),
    [settings.fontFamily, settings.fontSize, settings.lineHeight, settings.maxWidth, settings.titleFontSize],
  );

  return (
    <section
      ref={rootRef}
      aria-label="正文阅读"
      className={chromeHidden ? "readerChromeHidden" : undefined}
      style={{
        position: "relative",
        flex: "1 1 0",
        minHeight: 0,
        display: "flex",
        flexDirection: "column",
        width: "100%",
        height: "100%",
        background: "var(--paper)",
        overflow: "hidden",
        "--reader-pad-x": `${readerSidePadding(settings.maxWidth)}px`,
      }}
    >
      <div ref={progressRef} className="readerProgress" aria-hidden="true" />

      <header className="v2Bar">
        {!isDualPane && (
          <button
            type="button"
            className="glassOrb"
            aria-label="返回"
            onClick={() => nav?.closeArticle?.()}
          >
            <ChevronLeft size={22} />
          </button>
        )}
        <button
          type="button"
          className="authorPill"
          aria-label={`查看订阅源 ${feedTitle}`}
          onClick={() => {
            if (feedId != null) nav?.goFeed?.(feedId);
          }}
        >
          <FeedDot
            feedId={feedId}
            title={feedTitle}
            round={settings.feedIconShape === "circle"}
            gray={Boolean(settings.useGrayIcon)}
          />
          <span className="authorName">{feedTitle}</span>
          <ChevronRight size={14} />
        </button>
        <span className="flexSpacer" />
        <button
          type="button"
          className="glassOrb"
          aria-label="阅读外观"
          onClick={() => setAppearanceOpen(true)}
        >
          <span className="aaGlyph" aria-hidden="true">A<b>A</b></span>
        </button>
      </header>

      <div
        ref={scrollRef}
        className="articleScroll"
        onClick={handleBodyTap}
        style={speechActive ? { paddingBottom: "calc(176px + var(--safe-bottom))" } : undefined}
      >
        {notFound ? (
          <div className="v2Empty">
            <h3>文章已不在本地缓存</h3>
            <p>该文章可能已被清理或删除，请返回列表刷新后查看。</p>
            <button
              type="button"
              className="listFootBtn"
              style={{ maxWidth: 200 }}
              onClick={() => nav?.closeArticle?.()}
            >
              返回列表
            </button>
          </div>
        ) : loadError && !article ? (
          <div className="v2Empty">
            <h3>暂时无法打开文章</h3>
            <p>{loadError}</p>
            <button
              type="button"
              className="listFootBtn"
              style={{ maxWidth: 200 }}
              onClick={() => nav?.closeArticle?.()}
            >
              返回列表
            </button>
          </div>
        ) : (
          <>
            <article
              ref={copyRef}
              className="copy"
              lang={articleLang}
              style={copyStyle}
              data-justify={settings.alignJustify ? "true" : undefined}
              data-cjk-spacing={settings.cjkSpacing !== false ? "true" : "false"}
              data-paragraph-indent={settings.paragraphIndent ? "true" : undefined}
              data-dim-images={settings.dimImagesInDark ? "true" : undefined}
            >
              <h1 className="articleTitle" data-font-block="">
                {article?.url ? (
                  <a
                    href={article.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => {
                      if (window.ToolBox?.browser?.open) {
                        e.preventDefault();
                        void openInBrowser(article.url);
                      }
                    }}
                  >
                    {displayTitle}
                  </a>
                ) : (
                  displayTitle
                )}
              </h1>

              <div className="articleMeta">
                {displayDate && <span>{displayDate}</span>}
                {article?.author && <span>· {article.author}</span>}
                {article?.shownOriginal && <span>· 全文模式</span>}
                {effectiveWords > 0 && <span className="wordBadge">{effectiveWords} 字</span>}
              </div>

              {article ? (
                <SafeArticleBody
                  articleId={article.id}
                  html={article.content || ""}
                  baseUrl={article.fullTextBaseUrl || article.url || ""}
                  title={displayTitle}
                  shownOriginal={Boolean(article.shownOriginal)}
                  revision={revision}
                  bodyRef={bodyRef}
                  onWordCount={handleWordCount}
                  onOpenLightbox={handleOpenLightbox}
                  onImageGallery={handleImageGallery}
                  lightboxOpen={Boolean(lightbox)}
                  onReextractMedia={handleReextractMedia}
                  enclosures={article.enclosures}
                  embedUrl={telegramPostEmbedUrl(article.url)}
                />
              ) : (
                <div className="v2Empty" style={{ padding: "48px 0" }}>
                  <span className="v2-spin" aria-label="加载中" />
                </div>
              )}
            </article>

            {!article ? null : nextUnread ? (
              <button
                ref={nextRowRef}
                type="button"
                className="nextRow"
                onClick={(e) => {
                  if (performance.now() < suppressNextRowClickRef.current) {
                    e.preventDefault();
                    return;
                  }
                  nav?.openArticle?.(nextUnread);
                }}
              >
                <span className="nextRowEyebrow">继续上拉或点击 · 下一篇未读</span>
                <span className="nextRowTitle">{nextUnread.titleText || nextUnread.title}</span>
              </button>
            ) : (
              <div className="listFoot">
                <button
                  type="button"
                  className="listFootBtn"
                  onClick={() => nav?.closeArticle?.()}
                >
                  没有更多未读 · 返回列表
                </button>
              </div>
            )}
          </>
        )}
      </div>

      <div className="toolWrap">
        {speechActive && (
          <div className="speechBar glass" role="region" aria-label="语音朗读控制">
            <button
              type="button"
              className="speechBtn primary"
              aria-label={speech.phase === "playing" ? "暂停朗读" : "播放朗读"}
              onClick={() => {
                if (speech.phase === "playing") {
                  speechController.pause();
                } else if (speech.phase === "preparing" || speech.phase === "buffering") {
                  speechController.stop();
                } else if ((speech.phase === "ended" || speech.phase === "error") && article) {
                  void speechController.toggle(article).catch(() => {});
                } else {
                  void speechController.play().catch(() => {});
                }
              }}
            >
              {speech.phase === "preparing" || speech.phase === "buffering" ? (
                <span className="v2-spin sm" style={{ borderTopColor: "#fff", borderColor: "rgba(255,255,255,0.3)" }} />
              ) : speech.phase === "playing" ? (
                <Pause size={15} fill="currentColor" />
              ) : (
                <Play size={15} fill="currentColor" />
              )}
            </button>
            <div className="speechMeta">
              <strong>{speech.title || displayTitle || "语音朗读"}</strong>
              <small>
                {speech.error
                  ? speech.error
                  : speech.phase === "preparing"
                    ? "正在合成语音…"
                    : speech.phase === "buffering"
                      ? "正在缓冲…"
                      : speech.phase === "ended"
                        ? "朗读完成"
                        : `第 ${speech.segmentIndex + 1} / ${Math.max(1, speech.segmentCount)} 段`}
              </small>
            </div>
            <button
              type="button"
              className="speechBtn"
              aria-label="上一段"
              disabled={speech.segmentIndex <= 0}
              onClick={() => { void speechController.previousSegment().catch(() => {}); }}
            >
              <SkipBack size={14} />
            </button>
            <button
              type="button"
              className="speechBtn"
              aria-label="下一段"
              disabled={speech.segmentIndex >= speech.segmentCount - 1}
              onClick={() => { void speechController.nextSegment().catch(() => {}); }}
            >
              <SkipForward size={14} />
            </button>
            <button
              type="button"
              className="speechBtn"
              aria-label="切换倍速"
              style={{ width: "auto", padding: "0 8px", borderRadius: 999 }}
              onClick={() => { void speechController.cyclePlaybackRate().catch(() => {}); }}
            >
              {speechRate}×
            </button>
            <button
              type="button"
              className="speechBtn"
              aria-label="停止朗读"
              onClick={() => speechController.stop()}
            >
              <X size={15} />
            </button>
          </div>
        )}

        <div className={`dock glass${dockMini && !speechActive ? " mini" : ""}`} role="toolbar" aria-label="阅读工具栏">
          <button
            type="button"
            className={`dockItem${article?.shownOriginal ? " blue" : ""}`}
            aria-label={article?.shownOriginal ? "切回订阅版" : "提取全文"}
            aria-pressed={Boolean(article?.shownOriginal)}
            disabled={!article}
            onClick={() => {
              if (article) void handleToggleContent(article);
            }}
          >
            {isFullTextLoading ? <span className="v2-spin sm" aria-hidden="true" /> : <FileText size={20} />}
            <span className="dockLabel">
              {isFullTextLoading ? "提取中" : article?.shownOriginal ? "订阅版" : "提取全文"}
            </span>
          </button>

          <button
            type="button"
            className={`dockItem${summaryOpen || isSummaryReady ? " blue" : ""}${isSummaryLoading ? " ai-running" : ""}`}
            aria-label="AI 摘要"
            aria-pressed={summaryOpen}
            disabled={!article}
            onClick={() => setSummaryOpen(true)}
          >
            {isSummaryLoading ? <span className="ai-orb ai-dock-orb" aria-hidden="true" /> : <Sparkles size={20} />}
            <span className="dockLabel">{isSummaryLoading ? "生成中" : "AI 摘要"}</span>
          </button>

          <button
            type="button"
            className={`dockItem${isStarred ? " gold" : ""}`}
            aria-label={isStarred ? "取消收藏" : "收藏"}
            aria-pressed={isStarred}
            disabled={!article}
            onClick={(e) => {
              if (!article) return;
              animateStarButton(e.currentTarget, !isStarred);
              void handleToggleStar(article);
            }}
          >
            <Star size={20} fill={isStarred ? "currentColor" : "none"} />
            <span className="dockLabel">{isStarred ? "已收藏" : "收藏"}</span>
          </button>

          <button
            type="button"
            className="dockItem"
            aria-label="更多操作"
            disabled={!article}
            onClick={() => setMoreOpen(true)}
          >
            <Ellipsis size={20} />
            <span className="dockLabel">更多</span>
          </button>
        </div>
      </div>

      {hasOpenedSummaryRef.current && (
        <LazyChunkBoundary onDismiss={() => setSummaryOpen(false)}>
          <Suspense fallback={summaryOpen ? <LazyBackFallback onDismiss={() => setSummaryOpen(false)} /> : null}>
            <SummarySheet
              open={summaryOpen}
              onClose={() => setSummaryOpen(false)}
              article={article}
              onOpenAiSettings={() => {
                setSummaryOpen(false);
                nav?.openSettings?.("ai");
              }}
            />
          </Suspense>
        </LazyChunkBoundary>
      )}

      <QuickAppearanceSheet
        open={appearanceOpen}
        onClose={() => setAppearanceOpen(false)}
      />

      <Sheet open={moreOpen} onClose={() => setMoreOpen(false)} title="更多操作">
        <div className="moreGrid">
          <button type="button" className="moreCell" onClick={handleSpeechToggle}>
            <span className={`moreIcon${isSpeakingThis ? " accent" : ""}`}>
              <Headphones size={20} />
            </span>
            <span>{isSpeakingThis ? "朗读中" : "朗读文章"}</span>
          </button>

          <button
            type="button"
            className="moreCell"
            onClick={openAppearanceFromMore}
          >
            <span className="moreIcon">
              <BookOpen size={20} />
            </span>
            <span>阅读外观</span>
          </button>

          <button
            type="button"
            className="moreCell"
            onClick={() => {
              if (!article) return;
              setMoreOpen(false);
              void handleMarkStatus(article);
            }}
          >
            <span className={`moreIcon${isRead ? "" : " accent"}`}>
              {isRead ? <Circle size={20} /> : <CheckCircle2 size={20} />}
            </span>
            <span>{isRead ? "标为未读" : "标为已读"}</span>
          </button>

          <button type="button" className="moreCell" onClick={handleShareArticle}>
            <span className="moreIcon">
              <Share2 size={20} />
            </span>
            <span>分享</span>
          </button>
        </div>

        <div className="v2Group">
          {article?.url && (
            <button
              type="button"
              className="v2Row"
              onClick={() => {
                setMoreOpen(false);
                void openInBrowser(article.url);
              }}
            >
              <ExternalLink size={18} />
              <span>在浏览器中打开原文</span>
            </button>
          )}

          <button
            type="button"
            className="v2Row"
            onClick={() => {
              setMoreOpen(false);
              nav?.openModal?.("titleFilter", article);
            }}
          >
            <ListFilter size={18} />
            <span>标题过滤</span>
          </button>

          <button
            type="button"
            className="v2Row"
            onClick={() => {
              setMoreOpen(false);
              nav?.openModal?.("fulltextAdapt", article);
            }}
          >
            <ScanText size={18} />
            <span>全文适配</span>
          </button>

          {integrationsAvailable && (
            <button
              type="button"
              className="v2Row"
              disabled={savingThirdParty}
              onClick={() => { void handleSaveThirdParty(); }}
            >
              <BookmarkPlus size={18} />
              <span>{savingThirdParty ? "正在保存…" : "保存到第三方"}</span>
            </button>
          )}
        </div>

        <div className="aiActions">
          <button
            type="button"
            disabled={!prevArticle}
            onClick={() => {
              if (!prevArticle) return;
              setMoreOpen(false);
              nav?.openArticle?.(prevArticle);
            }}
            style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6, opacity: prevArticle ? 1 : 0.4 }}
          >
            <ArrowLeft size={16} />
            上一篇
          </button>
          <button
            type="button"
            disabled={!nextArticle}
            onClick={() => {
              if (!nextArticle) return;
              setMoreOpen(false);
              nav?.openArticle?.(nextArticle);
            }}
            style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6, opacity: nextArticle ? 1 : 0.4 }}
          >
            下一篇
            <ArrowRight size={16} />
          </button>
        </div>
      </Sheet>

      {lightbox && (
        <Lightbox
          image={lightbox}
          images={
            imageGallery.some((item) => item.portalId === lightbox.portalId)
              ? imageGallery
              : lightbox.images
          }
          initialIndex={lightbox.index || 0}
          onClose={() => setLightbox(null)}
        />
      )}
    </section>
  );
}
