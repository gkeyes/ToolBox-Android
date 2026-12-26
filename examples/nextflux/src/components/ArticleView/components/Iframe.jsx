import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { Download, ExternalLink, Link2, LoaderCircle, Maximize, Minimize, Play, Share2, Video, X } from "lucide-react";
import { imageSourceCandidates, safeContentUrl } from "@/toolbox/content.js";
import { approvedImageSource, downloadProxyMedia, loadProxyMedia, useSafeImage } from "@/toolbox/media.js";
import { mediaDownloadError, mediaDownloadName } from "@/toolbox/mediaDownload.mjs";
import { isHlsPlaylist, isMediaPlaylist, mediaPosterSources, mediaSourceCandidates } from "@/reading/media-sources.mjs";
import StreamingMedia, { keepMediaInline } from "./StreamingMedia.jsx";
import EmbeddedVideo from "./EmbeddedVideo.jsx";
import { MediaPlaybackContext } from "./MediaPlaybackContext.js";
import { youtubeEmbedSource } from "@/reading/embedded-video.mjs";
import { expandVideoStage, leaveVideoStage } from "@/toolbox/mediaFullscreen.js";
import "./Iframe.css";

export default function Iframe({ domNode, sources, posterSources }) {
  const [status, setStatus] = useState("");
  const [media, setMedia] = useState(null);
  const [stream, setStream] = useState(null);
  const [embedded, setEmbedded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState(null);
  const [download, setDownload] = useState(null);
  const source = domNode?.attribs?.["data-media-url"] || domNode?.attribs?.src;
  const url = safeContentUrl(source);
  const kind = domNode?.attribs?.["data-media-kind"] || domNode?.name;
  const label = kind === "audio" ? "音频" : "视频";
  const playbackAllowed = useContext(MediaPlaybackContext);
  const youtube = kind === "iframe" ? youtubeEmbedSource(url) : null;
  const canEmbed = Boolean(youtube && typeof window.ToolBox?.browser?.openEmbedded === "function");
  const candidates = mediaSourceCandidates(sources?.length ? {} : { url }, Array.isArray(sources) ? sources : []);
  const hlsSources = candidates.filter(isHlsPlaylist);
  const directSources = candidates.filter((item) => !isMediaPlaylist(item) && approvedImageSource(item.url)?.kind === "proxy" && (!item.type || item.type.toLowerCase().startsWith(`${kind}/`) || /^(?:application\/octet-stream|binary\/octet-stream)$/i.test(item.type)));
  const sourceKey = JSON.stringify(candidates);
  const canLoad = ["audio", "video"].includes(kind) && (directSources.length > 0 || hlsSources.length > 0);
  const downloadable = kind === "video" && directSources.length > 0;
  const posters = kind === "audio" ? [] : posterSources?.length
    ? imageSourceCandidates({ "data-image-candidates": JSON.stringify(posterSources) }, url)
    : mediaPosterSources(domNode?.attribs, url);
  const { containerRef: posterRef, url: posterUrl, onError: posterError } = useSafeImage(posters, false, Boolean(media || stream || embedded));
  const handleRef = useRef(null);
  const controllerRef = useRef(null);
  const downloadRef = useRef(null);
  const downloadGeneration = useRef(0);
  const loadingRef = useRef(false);
  const generation = useRef(0);
  const stageRef = useRef(null);
  const activeVideo = kind === "video" && (media?.url || stream?.source);
  useEffect(() => {
    if (!activeVideo) return;
    const stage = stageRef.current;
    const release = () => leaveVideoStage(stage, { restoreFocus: false });
    const onEscape = (event) => {
      if (event.key !== "Escape" || !stage?.hasAttribute("popover")) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      leaveVideoStage(stage);
    };
    window.addEventListener("keydown", onEscape, true);
    window.addEventListener("pagehide", release);
    return () => {
      window.removeEventListener("keydown", onEscape, true);
      window.removeEventListener("pagehide", release);
      release();
    };
  }, [activeVideo]);
  useEffect(() => {
    generation.current += 1;
    setMedia(null);
    setStream(null);
    setEmbedded(false);
    setLoading(false);
    setStatus("");
    setProgress(null);
    setDownload(null);
    downloadGeneration.current += 1;
    downloadRef.current?.abort();
    downloadRef.current = null;
    loadingRef.current = false;
    return () => {
      generation.current += 1;
      controllerRef.current?.abort();
      handleRef.current?.release();
      handleRef.current = null;
      downloadGeneration.current += 1;
      downloadRef.current?.abort();
      downloadRef.current = null;
    };
  }, [sourceKey, kind]);
  const load = async (start = 0, failure = null) => {
    if (loadingRef.current) return;
    const currentGeneration = ++generation.current;
    const controller = new AbortController();
    controllerRef.current = controller;
    loadingRef.current = true;
    handleRef.current?.release(); handleRef.current = null;
    setMedia(null);
    setLoading(true);
    setStatus("");
    setProgress(null);
    try {
      for (let index = start; index < directSources.length; index += 1) {
        setProgress(null);
        try {
          const handle = await loadProxyMedia(directSources[index].url, kind, { signal: controller.signal, onProgress(value) {
            if (generation.current === currentGeneration) setProgress(value);
          } });
          if (generation.current !== currentGeneration) { handle.release(); return; }
          handleRef.current = handle;
          setMedia({ url: handle.url, source: directSources[index].url, index });
          return;
        } catch (error) {
          if (generation.current !== currentGeneration) return;
          failure = error;
          if (["CANCELLED", "ACCOUNT_CHANGED", "PERMISSION_DENIED", "NOT_DECLARED", "UNSUPPORTED"].includes(error.code)) break;
        }
      }
      if (generation.current === currentGeneration) setStatus(failure?.message || `设备不支持此${label}格式，请用链接播放。`);
    } finally {
      if (generation.current === currentGeneration) { loadingRef.current = false; setLoading(false); setProgress(null); controllerRef.current = null; }
    }
  };
  const close = useCallback(() => {
    generation.current += 1;
    controllerRef.current?.abort(); controllerRef.current = null;
    handleRef.current?.release(); handleRef.current = null;
    loadingRef.current = false;
    setMedia(null); setStream(null); setEmbedded(false); setLoading(false); setProgress(null); setStatus("");
  }, []);
  useEffect(() => { if (!playbackAllowed) close(); }, [playbackAllowed, close]);
  const start = () => {
    if (loadingRef.current || !playbackAllowed) return;
    if (canEmbed) {
      generation.current += 1;
      loadingRef.current = true;
      setEmbedded(true); setLoading(true); setStatus(""); setProgress(null);
      return;
    }
    if (!hlsSources.length) { void load(); return; }
    generation.current += 1;
    loadingRef.current = true;
    setLoading(true); setStatus(""); setProgress(null);
    setStream({ source: hlsSources[0].url, index: 0, generation: generation.current });
  };
  const embeddedFailure = (error) => {
    loadingRef.current = false;
    setEmbedded(false); setLoading(false);
    setStatus(["PERMISSION_DENIED", "NOT_DECLARED"].includes(error?.code)
      ? "请在小工具权限中开启浏览器后重试。"
      : error?.code === "UNSUPPORTED"
        ? "更新 ToolBox 后可在正文播放，也可用浏览器观看。"
        : "播放器加载失败，请重试，或在浏览器中观看。");
  };
  const streamFailure = (error) => {
    if (!stream || stream.generation !== generation.current) return;
    loadingRef.current = false;
    if (!["CANCELLED", "ACCOUNT_CHANGED", "PERMISSION_DENIED", "NOT_DECLARED"].includes(error.code) && hlsSources[stream.index + 1]) {
      loadingRef.current = true;
      setStream({ source: hlsSources[stream.index + 1].url, index: stream.index + 1, generation: generation.current });
    } else {
      setStream(null);
      if (directSources.length && !["CANCELLED", "ACCOUNT_CHANGED", "PERMISSION_DENIED", "NOT_DECLARED"].includes(error.code)) void load();
      else { setLoading(false); setStatus(error.message); }
    }
  };
  const playbackError = () => {
    if (media && handleRef.current?.url === media.url && handleRef.current.isActive?.() !== false) void load(media.index + 1, new Error(`设备不支持此${label}格式，请用链接播放。`));
  };
  const act = async (action) => {
    setStatus("");
    try {
      const link = stream?.source || media?.source || url;
      if (!link) throw new Error("媒体地址无效。");
      if (action === "open") {
        if (!window.ToolBox?.browser?.open) throw new Error("browser unavailable");
        close();
        await window.ToolBox.browser.open(youtube?.watchUrl || link);
      } else if (action === "copy") {
        if (!window.ToolBox?.clipboard?.writeText) throw new Error("clipboard unavailable");
        await window.ToolBox.clipboard.writeText(link);
        setStatus("链接已复制。");
      } else {
        if (!window.ToolBox?.share?.text) throw new Error("share unavailable");
        await window.ToolBox.share.text(link);
      }
    } catch { setStatus(action === "open" ? "浏览器打开失败，请复制链接重试。" : action === "copy" ? "复制失败，请检查剪贴板写入权限后重试。" : "分享失败，请检查分享权限后重试。"); }
  };
  const downloadVideo = async () => {
    if (!downloadable || !playbackAllowed || downloadRef.current) return;
    const controller = new AbortController();
    downloadRef.current = controller;
    const run = ++downloadGeneration.current;
    setStatus("");
    setDownload({ phase: "loading", receivedBytes: 0, totalBytes: null });
    let blob = null;
    let chosen = null;
    let failure = null;
    try {
      for (let index = media?.index ?? 0; index < directSources.length; index += 1) {
        try {
          blob = await downloadProxyMedia(directSources[index].url, kind, {
            signal: controller.signal,
            onProgress(value) {
              if (downloadGeneration.current === run) setDownload({ phase: "loading", ...value });
            },
          });
          chosen = directSources[index];
          break;
        } catch (error) {
          failure = error;
          if (downloadGeneration.current !== run || ["CANCELLED", "ACCOUNT_CHANGED", "PERMISSION_DENIED", "NOT_DECLARED", "UNSUPPORTED"].includes(error?.code)) break;
        }
      }
      if (downloadGeneration.current !== run) return;
      if (!blob || !chosen) throw failure || new Error("没有可下载的视频。");
      if (!window.ToolBox?.files?.save) throw Object.assign(new Error("更新 ToolBox 后可保存视频。"), { code: "UNSUPPORTED" });
      setDownload({ phase: "saving", receivedBytes: blob.size, totalBytes: blob.size });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (downloadGeneration.current !== run) return;
      const saved = await window.ToolBox.files.save(
        mediaDownloadName(chosen.url, blob.type || chosen.type, kind),
        blob.type || chosen.type || `${kind}/mp4`,
        bytes,
      );
      if (downloadGeneration.current !== run) return;
      setDownload({ phase: saved ? "saved" : "cancelled" });
    } catch (error) {
      if (downloadGeneration.current !== run) return;
      setDownload({ phase: "error", message: mediaDownloadError(error) });
    } finally {
      if (downloadGeneration.current === run) downloadRef.current = null;
    }
  };
  const linkActions = (compact = false) => url && <>
    <button type="button" className={compact ? "nf-action article-video-icon" : "nf-action"} data-tone="neutral" aria-label="复制链接" title="复制链接" onClick={() => act("copy")}><Link2 aria-hidden="true" />{!compact && "复制链接"}</button>
    <button type="button" className={compact ? "nf-action article-video-icon" : "nf-action"} data-tone="neutral" aria-label="分享链接" title="分享链接" onClick={() => act("share")}><Share2 aria-hidden="true" />{!compact && "分享链接"}</button>
  </>;
  if (kind !== "audio") return (
    <div ref={posterRef} className="article-video-card not-prose">
      <div className="article-video-frame">
        <div className="article-video-stage" ref={stageRef} data-swipe-exclude="">
          {/* Only exposed in the manual popover. Let the browser tab through
              the video's native controls and wrap only at the two edges. */}
          {activeVideo && <span className="article-video-focus-edge" tabIndex={0}
            onFocus={() => stageRef.current?.querySelector(".article-video-exit")?.focus({ preventScroll: true })} />}
          {posterUrl && <img className="article-video-poster" src={posterUrl} alt="" decoding="async" onError={() => posterError(posterUrl)} />}
          {embedded && playbackAllowed && canEmbed ? (
            <EmbeddedVideo source={youtube.embedUrl} onReady={() => { loadingRef.current = false; setLoading(false); }} onFailure={embeddedFailure} onClose={close} />
          ) : stream ? (
            <div className="article-video-player"><StreamingMedia source={stream.source} kind={kind} poster={posterUrl || undefined} autoPlay onReady={() => { if (stream.generation === generation.current) { loadingRef.current = false; setLoading(false); } }} onFailure={streamFailure} /></div>
          ) : media ? (
            <video controls playsInline autoPlay preload="metadata" className="article-video-player" poster={posterUrl || undefined} src={media.url} onError={playbackError} ref={keepMediaInline} />
          ) : (
            <>
              <span className="article-video-shade" aria-hidden="true" />
              <span className="article-video-badge"><Video aria-hidden="true" />视频</span>
              {canLoad || canEmbed ? <button type="button" className="article-video-launch" disabled={loading || !playbackAllowed} onClick={start} aria-label={loading ? "正在加载视频" : "播放视频"}>
                <span className="article-video-play">{loading ? <LoaderCircle className="article-video-spinner" aria-hidden="true" /> : <Play fill="currentColor" aria-hidden="true" />}</span>
                <span className="article-video-caption">{loading ? "正在加载…" : "播放视频"}</span>
              </button> : youtube ? <div className="article-video-unavailable"><Video aria-hidden="true" /><span>更新 ToolBox 后可在正文播放</span></div> : url ? <button type="button" className="article-video-launch" disabled={!playbackAllowed} onClick={() => act("open")} aria-label="在浏览器中播放视频">
                <span className="article-video-play"><Play fill="currentColor" aria-hidden="true" /></span>
                <span className="article-video-caption">在浏览器中播放</span>
              </button> : <div className="article-video-unavailable"><Video aria-hidden="true" /><span>暂无可用视频</span></div>}
            </>
          )}
          {activeVideo && <button type="button" className="article-video-exit" aria-label="退出全屏" onClick={() => leaveVideoStage(stageRef.current)}><Minimize aria-hidden="true" /></button>}
          {activeVideo && <span className="article-video-focus-edge" tabIndex={0}
            onFocus={() => stageRef.current?.querySelector("video")?.focus({ preventScroll: true })} />}
        </div>
      </div>
      {url && <div className="article-video-actions">
        {activeVideo && <button type="button" className="nf-action article-video-expand article-video-icon" aria-label="全屏播放" title="全屏播放" onClick={async () => {
          if (!await expandVideoStage(stageRef.current)) setStatus("当前环境不支持全屏，请更新 ToolBox 和 WebView。");
        }}><Maximize aria-hidden="true" /></button>}
        {(loading || media || stream || embedded) && <button type="button" className="nf-action article-video-close article-video-icon" data-tone="neutral" onClick={close} aria-label={loading ? "取消加载" : "关闭媒体"} title={loading ? "取消加载" : "关闭媒体"}><X aria-hidden="true" /></button>}
        {downloadable && <button type="button" className="nf-action article-video-download" disabled={!playbackAllowed || loading || download?.phase === "loading" || download?.phase === "saving"} aria-label={download?.phase === "saving" ? "保存中…" : download?.phase === "loading" ? "下载中…" : "下载视频"} title={download?.phase === "saving" ? "保存中…" : download?.phase === "loading" ? "下载中…" : "下载视频"} onClick={downloadVideo}>{download?.phase === "loading" ? <LoaderCircle className="article-video-spinner" aria-hidden="true" /> : <Download aria-hidden="true" />}<span>下载</span></button>}
        {youtube && <button type="button" className="nf-action article-video-icon" disabled={!playbackAllowed} onClick={() => act("open")} aria-label="在浏览器中观看" title="在浏览器中观看"><ExternalLink aria-hidden="true" /></button>}
        {linkActions(true)}
      </div>}
      {embedded && loading && <p role="status" className="article-video-status">正在加载播放器…</p>}
      {loading && progress && <p role="status" className="article-video-status">已下载 {(progress.receivedBytes / 1048576).toFixed(1)} MB{progress.totalBytes ? ` / ${(progress.totalBytes / 1048576).toFixed(1)} MB` : ""}</p>}
      {download?.phase === "loading" && <p role="status" className="article-video-status">正在下载视频… {(download.receivedBytes / 1048576).toFixed(1)} MB{download.totalBytes ? ` / ${(download.totalBytes / 1048576).toFixed(1)} MB` : ""}</p>}
      {download?.phase === "saving" && <p role="status" className="article-video-status">请选择保存位置…</p>}
      {download?.phase === "saved" && <p role="status" className="article-video-status">视频已保存。</p>}
      {download?.phase === "cancelled" && <p role="status" className="article-video-status">已取消保存。</p>}
      {download?.phase === "error" && <p role="alert" className="article-video-status">{download.message}</p>}
      {status && <p role="status" className="article-video-status">{status}</p>}
    </div>
  );
  return (
    <div className="my-4 rounded-xl bg-default p-4 text-sm not-prose">
      {stream ? <StreamingMedia source={stream.source} kind={kind} onReady={() => { if (stream.generation === generation.current) { loadingRef.current = false; setLoading(false); } }} onFailure={streamFailure} />
        : media ? <audio controls preload="metadata" className="w-full" src={media.url} onError={playbackError} ref={keepMediaInline} />
        : <p>{canLoad ? `${label}按需加载${hlsSources.length || window.ToolBox?.network?.openMedia ? "，支持流式播放" : "，下载后播放"}。` : `${label}需用浏览器播放。`}{url ? "可复制或分享链接。" : "暂无可用链接。"}</p>}
      {(url || media || stream) && <div className="article-audio-actions">
        {(media || stream) && <button type="button" className="nf-action" data-tone="neutral" onClick={close}><X aria-hidden="true" />关闭媒体</button>}
        {url && canLoad && !media && !stream && <button type="button" disabled={loading} className="nf-action" onClick={start}><Play aria-hidden="true" />{loading ? "正在加载…" : `加载${label}`}</button>}
        {url && loading && <button type="button" className="nf-action" data-tone="neutral" onClick={close}>取消加载</button>}
        {linkActions()}
      </div>}
      {loading && progress && <p role="status" className="mt-2 text-muted">已下载 {(progress.receivedBytes / 1048576).toFixed(1)} MB{progress.totalBytes ? ` / ${(progress.totalBytes / 1048576).toFixed(1)} MB` : ""}</p>}
      {status && <p role="status" className="mt-2 text-muted">{status}</p>}
    </div>
  );
}
