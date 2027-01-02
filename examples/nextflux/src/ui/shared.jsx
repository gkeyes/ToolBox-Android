import { Component, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "@nanostores/react";
import { toast } from "sonner";
import { Check, ChevronDown, ChevronLeft, X } from "lucide-react";
import { authState } from "@/stores/authStore.js";
import { settingsState, updateSettings } from "@/stores/settingsStore.js";
import { resolveGestureTuning } from "@/toolbox/gesture-tuning.mjs";
import { loadAccountFeedIcon, syncCommitted } from "@/stores/syncStore.js";
import { useSafeImage, onMediaCacheCleared } from "@/toolbox/media.js";
import { registerBackHandler } from "@/toolbox/systemBack.js";
import { getFontFamilyValue, getFontStatus, loadFont, subscribeFontStatus } from "@/lib/fontLoader.js";
import { usePanelMotion } from "./usePanelMotion.js";
import { subscribeGestureReset } from "./gestureLifecycle.js";
import { feedIconUrl } from "@/lib/feedIcon.mjs";

const PALETTE = ["#0066db", "#228064", "#c96218", "#7c4dff", "#c43e52", "#2d6ea3", "#8a5a18"];
const iconCache = new Map();
const failedIcons = new Set();
const failedThumbs = new Set();
const loadedThumbs = new Set();
const THUMB_FAILURE_LIMIT = 512;
const THUMB_LOADED_LIMIT = 2048;
const accountKey = (auth = authState.get()) => `${auth?.serverUrl || ""}|${auth?.userId || ""}`;
const rememberThumbFailure = (key) => {
  if (!key) return;
  if (failedThumbs.size >= THUMB_FAILURE_LIMIT) {
    const oldest = failedThumbs.values().next().value;
    if (oldest !== undefined) failedThumbs.delete(oldest);
  }
  failedThumbs.add(key);
};
const rememberThumbLoaded = (key) => {
  if (!key) return;
  if (loadedThumbs.size >= THUMB_LOADED_LIMIT && !loadedThumbs.has(key)) {
    const oldest = loadedThumbs.values().next().value;
    if (oldest !== undefined) loadedThumbs.delete(oldest);
  }
  loadedThumbs.add(key);
};
onMediaCacheCleared(() => {
  failedThumbs.clear();
  loadedThumbs.clear();
});

// Never let one account's icon (or a failed decode) leak into another account or session.
let activeAccount = accountKey();
authState.subscribe((next) => {
  const key = accountKey(next);
  if (key === activeAccount) return;
  activeAccount = key;
  iconCache.clear();
  failedIcons.clear();
  failedThumbs.clear();
  loadedThumbs.clear();
});
syncCommitted.subscribe((event) => {
  if (event?.outcome === "committed") failedIcons.clear();
});

export function FeedDot({ feedId, title = "", round = false, gray = false }) {
  const auth = useStore(authState);
  const account = accountKey(auth);
  const cacheKey = feedId != null ? `${account}:${feedId}` : null;
  const [loaded, setLoaded] = useState(() => ({
    key: cacheKey,
    url: cacheKey ? iconCache.get(cacheKey) ?? null : null,
  }));

  useEffect(() => {
    if (feedId == null || !cacheKey) {
      setLoaded({ key: cacheKey, url: null });
      return undefined;
    }
    if (failedIcons.has(cacheKey)) {
      setLoaded({ key: cacheKey, url: null });
      return undefined;
    }
    const cached = iconCache.get(cacheKey);
    if (cached) {
      setLoaded({ key: cacheKey, url: cached });
      return undefined;
    }
    let alive = true;
    const requestAccount = accountKey();
    setLoaded({ key: cacheKey, url: null });
    void loadAccountFeedIcon(feedId).then((icon) => {
      if (!alive || accountKey() !== requestAccount) return;
      const url = feedIconUrl(icon);
      if (!url) {
        failedIcons.add(cacheKey);
        return;
      }
      iconCache.set(cacheKey, url);
      setLoaded({ key: cacheKey, url });
    }).catch(() => {
      if (alive && accountKey() === requestAccount) failedIcons.add(cacheKey);
    });
    return () => { alive = false; };
  }, [feedId, cacheKey]);

  const src = cacheKey && loaded.key === cacheKey ? loaded.url : null;
  const color = PALETTE[Math.abs(Number(feedId) || 0) % PALETTE.length];
  const letter = (title || "N").trim().slice(0, 1).toUpperCase();
  const [shownUrl, setShownUrl] = useState("");

  return (
    <span
      className={`feedDot${round ? " round" : ""}${gray ? " gray" : ""}`}
      style={{ background: color }}
    >
      <span className="feedDotLetter" aria-hidden="true">{letter}</span>
      {src && (
        <img
          className={shownUrl === src ? "loaded" : ""}
          src={src}
          alt=""
          loading="eager"
          decoding="async"
          onLoad={() => setShownUrl(src)}
          onError={() => {
            setShownUrl("");
            if (cacheKey) {
              iconCache.delete(cacheKey);
              failedIcons.add(cacheKey);
            }
            setLoaded({ key: cacheKey, url: null });
          }}
        />
      )}
    </span>
  );
}

export function SafeThumb({ imageUrl, imageSources, bigger = false }) {
  const sources = imageSources?.length ? imageSources : imageUrl;
  const auth = useStore(authState);
  const sourceKey = JSON.stringify([...new Set((Array.isArray(sources) ? sources : [sources]).filter((value) => typeof value === "string" && value))].slice(0, 32));
  const failureKey = `${accountKey(auth)}|${sourceKey}`;
  const failed = failedThumbs.has(failureKey);
  const { containerRef, url, error, onError } = useSafeImage(failed ? null : sources);
  const [loadedUrl, setLoadedUrl] = useState("");
  useEffect(() => {
    if (error) {
      loadedThumbs.delete(failureKey);
      rememberThumbFailure(failureKey);
    }
  }, [error, failureKey]);
  if ((!imageUrl && !imageSources?.length) || !sourceKey || sourceKey === "[]" || failed || error) return null;
  const ready = Boolean(url && loadedUrl === url);
  const known = loadedThumbs.has(failureKey);
  const stateClass = ready ? " loaded" : known ? " reserved" : " pending";
  return (
    <span ref={containerRef} className={`rowThumb${bigger ? " bigger" : ""}${stateClass}`}>
      {url && (
        <img
          src={url}
          alt=""
          loading="lazy"
          decoding="async"
          onLoad={() => {
            rememberThumbLoaded(failureKey);
            setLoadedUrl(url);
          }}
          onError={() => {
            loadedThumbs.delete(failureKey);
            onError(url);
          }}
        />
      )}
    </span>
  );
}

export function Sheet({ open, onClose, onBack, title, page, glass = false, children }) {
  const { panel, dismiss, grip } = usePanelMotion(open, onClose, { onBack });
  const wasOpenRef = useRef(false);
  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = Boolean(open);
    if (!wasOpen && open) toast.dismiss();
  }, [open]);
  if (!open) return null;
  const content = (
    <div className="sheetVeil" onClick={(e) => { if (e.target === e.currentTarget) dismiss(); }}>
      <div ref={panel} className="sheetBox glassPanel" role="dialog" aria-modal="true" aria-label={title}>
        <div className="sheetHandle" {...grip}>
          <div className="sheetGrab" aria-hidden="true" />
          <div className="sheetHead">
            {onBack && (
              <button type="button" className="sheetClose" aria-label="返回设置目录" onClick={onBack}>
                <ChevronLeft size={17} />
              </button>
            )}
            <h2>{title}</h2>
            <button type="button" className="sheetClose" aria-label="关闭" onClick={dismiss}>
              <X size={16} />
            </button>
          </div>
        </div>
        <div
          key={page}
          data-page={page}
          className="sheetBody"
          onScroll={(event) => event.currentTarget.classList.toggle("scrolled", event.currentTarget.scrollTop > 4)}
        >{children}</div>
      </div>
    </div>
  );
  return typeof document !== "undefined" ? createPortal(content, document.body) : content;
}

export const READING_FONT_OPTIONS = [
  { value: "system-ui", label: "系统默认" },
  { value: "serif", label: "系统衬线" },
  { value: "Noto Sans SC", label: "思源黑体" },
  { value: "Noto Serif SC", label: "思源宋体" },
  { value: "LXGW WenKai", label: "霞鹜文楷" },
];

const FONT_PREVIEW_SAMPLE_TEXT = "街道还没有睡着夜里的电车慢慢驶过路口，我从车窗里认出了那家书店。Aa 中文";

export function OptionPicker({
  label,
  ariaLabel,
  value,
  options,
  fallbackLabel = "",
  menuWidth = 232,
  disabled = false,
  onSelect,
  renderValue = null,
  renderOption = null,
  triggerClassName = "",
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const listId = useId();
  const currentOption = options.find((opt) => opt.value === value) || null;
  const displayLabel = currentOption?.label || fallbackLabel || String(value ?? "");

  const closeMenu = useCallback((returnFocus = false) => {
    setOpen(false);
    if (returnFocus) {
      requestAnimationFrame(() => triggerRef.current?.focus?.());
    }
  }, []);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return false;
    const rect = trigger.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > window.innerHeight) return false;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(menuWidth, Math.max(180, vw - 24));
    const estHeight = Math.min(320, options.length * 48 + 12);
    const spaceBelow = vh - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const flipUp = spaceBelow < estHeight && spaceAbove > spaceBelow;
    const maxHeight = Math.max(140, Math.min(320, flipUp ? spaceAbove : spaceBelow));
    const right = Math.max(12, Math.min(vw - width - 12, vw - rect.right));
    setPos({
      right,
      width,
      maxHeight,
      flipUp,
      top: flipUp ? undefined : Math.round(rect.bottom + 6),
      bottom: flipUp ? Math.round(vh - rect.top + 6) : undefined,
    });
    return true;
  }, [menuWidth, options.length]);

  useLayoutEffect(() => {
    if (!open) return;
    if (!updatePosition()) {
      setOpen(false);
      return;
    }
    const activeBtn = menuRef.current?.querySelector('[aria-selected="true"]') || menuRef.current?.querySelector('[role="option"]');
    activeBtn?.focus?.({ preventScroll: true });
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return undefined;
    const unreg = registerBackHandler(() => closeMenu(true), 30);
    const onKey = (event) => {
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) closeMenu(true);
        return;
      }
      if (event.key === "Tab") {
        const items = [...(menuRef.current?.querySelectorAll('[role="option"]') || [])];
        if (!items.length) return;
        event.preventDefault();
        const idx = items.indexOf(document.activeElement);
        const next = event.shiftKey
          ? (idx <= 0 ? items.length - 1 : idx - 1)
          : (idx < 0 || idx === items.length - 1 ? 0 : idx + 1);
        items[next]?.focus?.();
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
        const items = [...(menuRef.current?.querySelectorAll('[role="option"]') || [])];
        if (!items.length) return;
        event.preventDefault();
        const idx = items.indexOf(document.activeElement);
        let next = 0;
        if (event.key === "ArrowDown") next = idx < 0 ? 0 : (idx + 1) % items.length;
        else if (event.key === "ArrowUp") next = idx <= 0 ? items.length - 1 : idx - 1;
        else if (event.key === "End") next = items.length - 1;
        items[next]?.focus?.();
      }
    };
    const onViewportChange = (event) => {
      if (event?.type === "scroll" && menuRef.current?.contains(event.target)) return;
      if (!updatePosition()) closeMenu(false);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("scroll", onViewportChange, true);
    return () => {
      unreg();
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("scroll", onViewportChange, true);
    };
  }, [open, closeMenu, updatePosition]);

  const handleSelect = (nextValue) => {
    closeMenu(true);
    onSelect?.(nextValue);
  };

  const menu = open && pos ? (
    <div
      className="fontMenuVeil"
      onClick={(event) => {
        event.stopPropagation();
        closeMenu(true);
      }}
    >
      <div
        ref={menuRef}
        id={listId}
        className={`fontMenu${pos.flipUp ? " flipUp" : ""}`}
        role="listbox"
        aria-label={ariaLabel || label}
        data-nf-popover="open"
        style={{
          top: pos.top,
          bottom: pos.bottom,
          right: pos.right,
          width: pos.width,
          maxHeight: pos.maxHeight,
        }}
        onClick={(event) => event.stopPropagation()}
      >
        {options.map((opt) => {
          const active = value === opt.value;
          return (
            <button
              key={String(opt.value)}
              type="button"
              role="option"
              aria-selected={active}
              className={`fontMenuOpt${active ? " on" : ""}`}
              onClick={() => handleSelect(opt.value)}
            >
              {renderOption ? renderOption(opt, active) : (
                <>
                  <span className="fontMenuOptName">{opt.label}</span>
                  <span className="fontMenuOptState" aria-hidden="true">
                    {active ? <Check size={16} /> : null}
                  </span>
                </>
              )}
            </button>
          );
        })}
      </div>
    </div>
  ) : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        className={`v2Row fontPickerRow${triggerClassName ? ` ${triggerClassName}` : ""}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => {
          if (disabled) return;
          if (open) closeMenu(false);
          else {
            updatePosition();
            setOpen(true);
          }
        }}
      >
        <span className="fontPickerLabel">{label}</span>
        <span className="fontPickerValue">
          {renderValue ? renderValue(currentOption, displayLabel) : (
            <span className="fontPickerName">{displayLabel}</span>
          )}
          <ChevronDown size={16} className={`fontPickerChevron${open ? " open" : ""}`} aria-hidden="true" />
        </span>
      </button>
      {menu && (typeof document !== "undefined" ? createPortal(menu, document.body) : menu)}
    </>
  );
}

export function FontPicker({ value = "system-ui", sampleText = FONT_PREVIEW_SAMPLE_TEXT }) {
  const [loadingMap, setLoadingMap] = useState(() => {
    const init = {};
    for (const opt of READING_FONT_OPTIONS) {
      if (getFontStatus(opt.value).loading) init[opt.value] = true;
    }
    return init;
  });
  const [failedMap, setFailedMap] = useState(() => {
    const init = {};
    for (const opt of READING_FONT_OPTIONS) {
      if (getFontStatus(opt.value).error) init[opt.value] = true;
    }
    return init;
  });
  const currentValue = value || "system-ui";
  const currentOption = READING_FONT_OPTIONS.find((opt) => opt.value === currentValue) || READING_FONT_OPTIONS[0];
  const currentLoading = Boolean(loadingMap[currentValue]);
  const currentFailed = Boolean(failedMap[currentValue]) && !currentLoading;

  useEffect(() => {
    return subscribeFontStatus((family, status) => {
      setLoadingMap((prev) => {
        const nextVal = Boolean(status?.loading);
        if (Boolean(prev[family]) === nextVal) return prev;
        const copy = { ...prev };
        if (nextVal) copy[family] = true;
        else delete copy[family];
        return copy;
      });
      setFailedMap((prev) => {
        const nextErr = Boolean(status?.error) && !status?.loading;
        if (Boolean(prev[family]) === nextErr) return prev;
        const copy = { ...prev };
        if (nextErr) copy[family] = true;
        else delete copy[family];
        return copy;
      });
    });
  }, []);

  const handleSelect = (family) => {
    void updateSettings({ fontFamily: family });
    if (family !== "system-ui" && family !== "serif") {
      void loadFont(family, sampleText).catch((error) => {
        if (error?.name !== "AbortError") {
          toast.error(error?.message || "在线字体加载失败，当前使用系统字体。", {
            duration: 6000,
            action: {
              label: "切回系统默认",
              onClick: () => { void updateSettings({ fontFamily: "system-ui" }); },
            },
          });
        }
      });
    }
  };

  return (
    <OptionPicker
      label="正文字体"
      ariaLabel="正文字体"
      value={currentOption.value}
      options={READING_FONT_OPTIONS}
      onSelect={handleSelect}
      renderValue={() => (
        <>
          {currentLoading && <span className="v2-spin sm" aria-label="加载中" />}
          <span className="fontPickerName" style={{ fontFamily: getFontFamilyValue(currentOption.value) }}>
            {currentOption.label}{currentFailed ? "（已回退）" : ""}
          </span>
        </>
      )}
      renderOption={(opt, active) => {
        const busy = Boolean(loadingMap[opt.value]);
        const failed = Boolean(failedMap[opt.value]) && !busy;
        return (
          <>
            <span className="fontMenuOptName" style={{ fontFamily: getFontFamilyValue(opt.value) }}>
              {opt.label}
            </span>
            <span className={`fontMenuOptState${failed ? " warn" : ""}`} aria-hidden={!failed}>
              {busy ? <span className="v2-spin sm" /> : failed ? "回退" : active ? <Check size={16} /> : null}
            </span>
          </>
        );
      }}
    />
  );
}

export class LazyChunkBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      const onDismiss = this.props.onDismiss;
      return (
        <div
          className="sheetVeil"
          role="alertdialog"
          aria-modal="true"
          aria-label="模块加载失败"
          onClick={(e) => { if (e.target === e.currentTarget) onDismiss?.(); }}
        >
          <div className="sheetBox glassPanel" style={{ padding: 20, gap: 12, textAlign: "center" }}>
            <p style={{ margin: 0, color: "var(--ink)", fontSize: 15 }}>界面模块加载失败，请重试。</p>
            <div style={{ display: "flex", gap: 10, justifyContent: "center" }}>
              <button type="button" className="v2PrimaryBtn" onClick={() => window.location.reload()}>
                重试
              </button>
              {onDismiss && (
                <button type="button" className="v2Chip" onClick={onDismiss}>
                  关闭
                </button>
              )}
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export function LazyBackFallback({ onDismiss }) {
  useEffect(() => {
    if (!onDismiss) return undefined;
    return registerBackHandler(onDismiss, 20);
  }, [onDismiss]);
  return null;
}

export function SwitchRow({ label, checked, onChange, icon = null }) {
  return (
    <button type="button" role="switch" aria-checked={Boolean(checked)} className="v2Row" onClick={() => onChange(!checked)}>
      {icon}
      <span>{label}</span>
      <span className={`v2Switch${checked ? " on" : ""}`} aria-hidden="true" />
    </button>
  );
}

export function readerSidePadding(maxWidth) {
  const width = Math.min(84, Math.max(36, Number(maxWidth) || 65));
  const padding = width <= 65
    ? 52 - ((width - 36) * 32) / 29
    : 20 - ((width - 65) * 10) / 19;
  return Math.round(Math.min(52, Math.max(10, padding)) * 10) / 10;
}

function sliderDragLockPx() {
  const tuning = resolveGestureTuning(settingsState.get());
  return Math.max(2, tuning.axisLockPx * tuning.scale);
}

export function SliderRow({ label, valueText, min, max, step, value, onChange }) {
  const trackRef = useRef(null);
  const thumbRef = useRef(null);
  const inputRef = useRef(null);
  const dragRef = useRef(null);
  const stateRef = useRef({ min, max, step, value, onChange });
  stateRef.current = { min, max, step, value, onChange };

  const bounded = (raw) => {
    const { min: lo, max: hi, step: size } = stateRef.current;
    const numericMin = Number(lo);
    const numericMax = Number(hi);
    const increment = Math.abs(Number(size)) || 1;
    const clamped = Math.min(numericMax, Math.max(numericMin, Number(raw)));
    const steps = Math.round((clamped - numericMin) / increment);
    const decimals = Math.max(0, (String(increment).split(".")[1] || "").length);
    return Number(Math.min(numericMax, Math.max(numericMin, numericMin + steps * increment)).toFixed(decimals));
  };

  const beginDrag = (id, clientX, startValue = bounded(stateRef.current.value)) => {
    const track = trackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    if (!rect.width) return;
    dragRef.current = {
      id,
      startX: clientX,
      startValue,
      lastValue: startValue,
      width: rect.width,
      locked: true,
    };
  };

  const valueAtClientX = (clientX) => {
    const track = trackRef.current;
    if (!track) return bounded(stateRef.current.value);
    const rect = track.getBoundingClientRect();
    if (!rect.width) return bounded(stateRef.current.value);
    const { min: lo, max: hi } = stateRef.current;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return bounded(Number(lo) + ratio * (Number(hi) - Number(lo)));
  };

  const moveDrag = (clientX) => {
    const drag = dragRef.current;
    if (!drag || !drag.locked) return;
    const { min: lo, max: hi } = stateRef.current;
    const next = bounded(drag.startValue + ((clientX - drag.startX) / drag.width) * (Number(hi) - Number(lo)));
    if (next === drag.lastValue) return;
    drag.lastValue = next;
    stateRef.current.onChange?.(next);
  };

  const endDrag = (id) => {
    if (id != null && dragRef.current?.id !== id) return;
    dragRef.current = null;
  };

  useEffect(() => {
    const track = trackRef.current;
    const thumb = thumbRef.current;
    if (!track || !thumb) return undefined;
    const touchKey = (touch) => `touch:${touch.identifier}`;
    const onThumbTouchStart = (event) => {
      if (event.touches.length !== 1) { endDrag(null); return; }
      const touch = event.changedTouches[0];
      if (!touch) return;
      const existing = dragRef.current;
      if (existing) {
        // A pointer-kind drag owns the slider; a stale touch drag (missed
        // touchend, possibly with a reused identifier) is rebased, mirroring
        // the track path instead of being silently overwritten mid-flight.
        if (!String(existing.id).startsWith("touch:")) return;
        endDrag(null);
      }
      if (event.cancelable) event.preventDefault();
      event.stopPropagation();
      beginDrag(touchKey(touch), touch.clientX);
    };
    // Track touch supports intentional horizontal drag without changing value on
    // tap or blocking vertical Sheet scrolling.
    const onTrackTouchStart = (event) => {
      if (event.touches.length !== 1) { endDrag(null); return; }
      const touch = event.changedTouches[0];
      if (!touch) return;
      if (dragRef.current && String(dragRef.current.id).startsWith("touch:")) {
        // A fresh contact reusing the stale drag's identifier is a new
        // gesture, not the old one still being down: rebase (endDrag below
        // still runs because stillActive stays false for the reused id).
        const stillActive = touchKey(touch) !== dragRef.current.id
          && [...event.touches].some((item) => touchKey(item) === dragRef.current.id);
        if (!stillActive) endDrag(null);
      }
      if (thumb.contains(event.target)) return;
      const rect = track.getBoundingClientRect();
      if (!rect.width) return;
      dragRef.current = {
        id: touchKey(touch),
        startX: touch.clientX,
        startY: touch.clientY,
        startValue: bounded(stateRef.current.value),
        lastValue: bounded(stateRef.current.value),
        width: rect.width,
        locked: false,
      };
    };
    const onTouchMove = (event) => {
      const drag = dragRef.current;
      if (!drag || !String(drag.id).startsWith("touch:")) return;
      if (!event.touches.length) {
        endDrag(null);
        return;
      }
      const touch = [...event.changedTouches].find((item) => touchKey(item) === drag.id);
      if (!touch) return;
      if (!drag.locked) {
        const dx = touch.clientX - drag.startX;
        const dy = touch.clientY - drag.startY;
        if (Math.max(Math.abs(dx), Math.abs(dy)) < sliderDragLockPx()) return;
        if (Math.abs(dx) > Math.abs(dy) * 1.2) {
          drag.locked = true;
          const next = valueAtClientX(touch.clientX);
          drag.startX = touch.clientX;
          drag.startValue = next;
          if (next !== drag.lastValue) {
            drag.lastValue = next;
            stateRef.current.onChange?.(next);
          }
        } else {
          // Vertical scroll on the track: yield to .sheetBody immediately.
          endDrag(drag.id);
          return;
        }
      }
      if (event.cancelable) event.preventDefault();
      moveDrag(touch.clientX);
    };
    const onTouchEnd = (event) => {
      const drag = dragRef.current;
      if (!drag || !String(drag.id).startsWith("touch:")) return;
      const touch = [...event.changedTouches].find((item) => touchKey(item) === drag.id);
      if (touch) endDrag(touchKey(touch));
    };
    const unsubReset = subscribeGestureReset(() => endDrag(null));
    thumb.addEventListener("touchstart", onThumbTouchStart, { passive: false });
    track.addEventListener("touchstart", onTrackTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("touchend", onTouchEnd);
    window.addEventListener("touchcancel", onTouchEnd);
    return () => {
      unsubReset();
      thumb.removeEventListener("touchstart", onThumbTouchStart);
      track.removeEventListener("touchstart", onTrackTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", onTouchEnd);
      endDrag(null);
    };
  }, []);

  const handlePointerDown = (event) => {
    if (event.pointerType === "touch" || (event.button !== undefined && event.button !== 0)) return;
    if (dragRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch { /* synthetic events have no capturable target */ }
    inputRef.current?.focus?.({ preventScroll: true });
    beginDrag(`pointer:${event.pointerId}`, event.clientX);
  };
  // Mouse/stylus track drag mirrors the touch track path: record an unlocked
  // drag first so vertical intent yields to sheet scrolling and only a
  // horizontal lock commits values.
  const handleTrackPointerDown = (event) => {
    if (event.pointerType === "touch" || (event.button !== undefined && event.button !== 0)) return;
    if (dragRef.current) return;
    if (event.target.closest?.(".v2SliderHit")) return;
    const track = trackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    if (!rect.width) return;
    try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch { /* synthetic events have no capturable target */ }
    inputRef.current?.focus?.({ preventScroll: true });
    dragRef.current = {
      id: `pointer:${event.pointerId}`,
      startX: event.clientX,
      startY: event.clientY,
      startValue: bounded(stateRef.current.value),
      lastValue: bounded(stateRef.current.value),
      width: rect.width,
      locked: false,
    };
  };
  const handlePointerMove = (event) => {
    const drag = dragRef.current;
    if (drag?.id !== `pointer:${event.pointerId}`) return;
    if (!drag.locked) {
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (Math.max(Math.abs(dx), Math.abs(dy)) < sliderDragLockPx()) return;
      if (Math.abs(dx) > Math.abs(dy) * 1.2) {
        drag.locked = true;
        const next = valueAtClientX(event.clientX);
        drag.startX = event.clientX;
        drag.startValue = next;
        if (next !== drag.lastValue) {
          drag.lastValue = next;
          stateRef.current.onChange?.(next);
        }
      } else {
        endDrag(drag.id);
        return;
      }
    }
    if (event.cancelable) event.preventDefault();
    moveDrag(event.clientX);
  };
  const handlePointerEnd = (event) => {
    const id = `pointer:${event.pointerId}`;
    if (dragRef.current?.id !== id) return;
    endDrag(id);
    try {
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch { /* synthetic or already-released capture */ }
  };

  const numericMin = Number(min);
  const numericMax = Number(max);
  const span = numericMax - numericMin;
  const ratio = span > 0 ? Math.min(1, Math.max(0, (Number(value) - numericMin) / span)) : 0;
  const percent = `${(ratio * 100).toFixed(2)}%`;

  return (
    <div className="v2Slider">
      <div className="v2SliderHead">
        <span>{label}</span>
        <small>{valueText}</small>
      </div>
      <div
        ref={trackRef}
        className="v2SliderTrack"
        onPointerDown={handleTrackPointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onLostPointerCapture={handlePointerEnd}
      >
        <span className="v2SliderRail" aria-hidden="true">
          <span className="v2SliderFill" style={{ width: percent }} />
        </span>
        <span
          ref={thumbRef}
          className="v2SliderHit"
          style={{ left: percent }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
          onLostPointerCapture={handlePointerEnd}
        >
          <span className="v2SliderThumb" aria-hidden="true" />
        </span>
        <input
          ref={inputRef}
          className="v2SliderInput"
          type="range"
          aria-label={label}
          aria-valuetext={valueText}
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(event) => stateRef.current.onChange?.(Number(event.target.value))}
        />
      </div>
    </div>
  );
}

export function formatRelativeTime(iso) {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (diffMin < 1) return "刚刚";
  if (diffMin < 60) return `${diffMin} 分钟`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay} 天`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function formatEditionDate() {
  const d = new Date();
  const wk = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 · ${wk[d.getDay()]}`;
}

export function updateScrollProgress(bar, scroller) {
  if (!bar) return;
  const range = scroller ? Math.max(0, scroller.scrollHeight - scroller.clientHeight) : 0;
  const progress = range > 0 ? Math.min(1, Math.max(0, scroller.scrollTop / range)) : 0;
  bar.style.setProperty("--p", progress.toFixed(4));
  bar.dataset.bottom = progress >= 0.995 ? "true" : "false";
}

export function revealInScroller(scroller, target, { topInset = 72, bottomInset = 16 } = {}) {
  if (!scroller || !target) return false;
  const sr = scroller.getBoundingClientRect();
  const er = target.getBoundingClientRect();
  if (!sr.height || !er.height) return false;
  const visibleTop = sr.top + topInset;
  const visibleBottom = sr.bottom - bottomInset;
  if (er.top >= visibleTop && er.bottom <= visibleBottom) return true;
  const usableHeight = Math.max(0, visibleBottom - visibleTop);
  const delta = (er.top + er.height / 2) - (visibleTop + usableHeight / 2);
  const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  scroller.scrollTop = Math.max(0, Math.min(maxTop, scroller.scrollTop + delta));
  return true;
}
