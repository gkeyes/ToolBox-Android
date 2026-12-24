import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, CircleAlert, Layers2, Check, Sparkle } from "lucide-react";
import { useStore } from "@nanostores/react";
import { mergeProgress } from "@/stores/todayMerge.js";
import { backlogProgress } from "@/toolbox/backlog/view.js";
import { AISummaryIcon, MarkAllReadIcon, CheckIcon } from "@/components/ui/icons.jsx";
import FeedIcon from "@/components/ui/FeedIcon.jsx";
import { ContextMenu } from "@/components/ui/ContextMenu.jsx";
import "./TodayControls.css";

function Wave() {
  return <span className="nf-merge-wave" aria-hidden="true">
    {[0, 1, 2, 3, 4].map(i => <i key={i} style={{ animationDelay: `${-i * 137}ms` }} />)}
  </span>;
}

function useSeconds(started) {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (started == null) return;
    const timer = setInterval(() => setNow(performance.now()), 1000);
    return () => clearInterval(timer);
  }, [started]);
  return Math.max(0, Math.floor((now - started) / 1000)) || 0;
}

// Subscribe here so a streaming response never invalidates the virtual list.
function MergeWindow() {
  const { t } = useTranslation();
  const progress = useStore(mergeProgress);
  const { request, phase, retry, size, thought, output, title, started } = progress ?? {};
  const seconds = useSeconds(started);
  const stage = t(`backlog.${retry || phase || "titles"}`) + (request > 1 ? ` · #${request}` : "");
  const detail = title || (output ? t("today.output", { count: output }) :
    thought ? t("today.thinking", { count: thought }) : size ? t("backlog.size", { count: size }) : t("today.comparing"));
  return <span className="nf-merge-window" role="progressbar" aria-label={stage} aria-valuetext={detail}>
    <Wave />
    <span className="nf-merge-stage">{stage} · {seconds}s</span>
    <span className="nf-merge-flow" key={title || (output ? "answer" : thought ? "analysis" : "wait")}>
      <span data-title={title ? true : undefined}>{detail}</span>
    </span>
  </span>;
}

export function BacklogProgress({ inList = false }) {
  const { t } = useTranslation();
  const progress = useStore(backlogProgress);
  const seconds = useSeconds(progress?.started);
  if (!progress) return null;
  const { batch, total, request, size, phase, retry, output, thought, sample, title, checking, saving } = progress;
  const stage = t("backlog.current", { batch, total });
  const activity = saving ? t("backlog.saving") : checking ? t("backlog.checking") :
    output ? t("today.output", { count: output }) : thought ? t("today.thinking", { count: thought }) : t("backlog.waiting");
  const action = !saving && t(`backlog.${phase}`);
  const detail = saving ? "" : title || (retry ? t(`backlog.${retry}`) :
    `${t("backlog.size", { count: size })}${request > 1 ? ` · #${request}` : ""}`);
  return <div className="nf-merge-window nf-backlog-live ds-tnum" data-in-list={inList || undefined}
    role="progressbar" aria-label={stage} aria-valuetext={[action, activity, detail].filter(Boolean).join(" · ")}>
    <Wave />
    <span className="nf-merge-stage">{stage}{!saving && ` · ${seconds}s`}</span>
    <span className="nf-live-output"><span>{activity}</span>{sample && <code dir="ltr">{sample}</code>}</span>
    <span className="nf-merge-flow">{action && `${action} · `}{detail}</span>
  </div>;
}

export function MergeStats({ stats }) {
  const { t } = useTranslation();
  if (!stats) return null;
  return <span className="nf-merge-stats ds-tnum" dir="auto">
    {t("today.requestCount", { count: stats.requests })} · {stats.seconds}s{stats.tokens != null ? ` · ${stats.tokens.toLocaleString()} tokens` : ""}
  </span>;
}

export function TodayToolbar({ today }) {
  const { t } = useTranslation();
  const { unread, added, busy, saving, merged, original, filter, groupCount, disabled, state } = today;
  const starred = filter === "starred";
  const issue = !starred && !busy && (disabled === "offline" ? t("today.offline") : state.reason || (disabled && t(`today.${disabled}`)));
  const grouped = groupCount > 0 && !original;
  return (
    <div className="nf-today-toolbar ds-tnum" data-working={busy || undefined}>
      <span className="nf-today-summary" role="status">
        <span className="nf-today-counts">
          <span>{t("today.unread", { count: unread })}</span>
          {!busy && added > 0 && <span>{t("today.added", { count: added })}</span>}
        </span>
        {!busy && (grouped || (today.checked && !state.reason)) && <span className="nf-merge-badge" data-checked={!grouped || undefined}>
          {grouped ? <span aria-hidden="true"><Layers2 size={14} /><Sparkle size={9} fill="currentColor" /></span> : <Check size={13} />}
          {t(grouped ? (state.reason ? "today.previous" : "today.merged") : "today.none")}
        </span>}
      </span>
      {busy ? (<>
        <MergeWindow />
        <button className="nf-action" data-tone="neutral" type="button" onClick={() => today.onCancel()}>
          {t("today.cancel")}
        </button>
      </>) : !busy && (merged || !starred) && (
        <div className="nf-today-actions">
          {merged && <button className="nf-action" data-tone="neutral" type="button" disabled={saving} onClick={() => today.onOriginal()}>
            {t(original ? "today.grouped" : "today.original")}
          </button>}
          {!starred && <button className="nf-action nf-merge-action" type="button" disabled={!!disabled || saving || today.checking || today.eligible < 2} onClick={() => today.onMerge()}>
            <AISummaryIcon className="size-4 shrink-0" aria-hidden="true" />{t(today.resume ? "today.resume" : merged ? "today.again" : "today.merge")}
          </button>}
        </div>
      )}
      {!busy && !starred && !issue && <MergeStats stats={state.runStats} />}
      {!busy && !starred && !today.checking && today.interrupted && <span className="nf-merge-stats" role="status">
        {t(today.resume ? "today.resumeHint" : "today.interrupted")}
      </span>}
      {issue && <div className="nf-merge-issue" role="alert">
        <CircleAlert size={15} aria-hidden="true" />
        <span>{state.batch > 0 && disabled !== "offline" && <b>{t("today.batchFailed", { count: state.batch })} · </b>}{issue}</span>
        {disabled !== "offline" && <button className="nf-action" type="button" onClick={today.onSettings}>{t("today.settings")}</button>}
      </div>}
    </div>
  );
}

export function BacklogToolbar({ backlog }) {
  const { t } = useTranslation();
  return <div className="nf-today-toolbar ds-tnum" data-backlog-toolbar="true">
    <span className="nf-today-summary" role="status">
      {backlog.count > 0 && t("backlog.loaded", { count: backlog.count })}
    </span>
    <button type="button" className="nf-action" data-tone="neutral" disabled={backlog.saving} onClick={backlog.onOriginal}>
      {t(backlog.original ? "backlog.grouped" : "backlog.original")}
    </button>
  </div>;
}

export function TodayGroup({ group, today }) {
  const { t } = useTranslation();
  const [menu, setMenu] = useState(null);
  const suppressClick = useRef(false);
  const unread = group.members.filter((item) => item.status !== "read").length;
  const sources = [...new Set(group.members.map((item) => item.feedId))].slice(0, 3);
  const readLocked = today.saving || today.filter === "starred";
  const locked = today.busy || readLocked;
  const readLabel = unread ? t("today.readGroup", { count: unread }) : t("today.done");

  // Use the same native long-press event as ArticleCard. The release can
  // produce a click too: never let it expand the group or split it directly.
  const openMenu = (event) => {
    event.preventDefault();
    suppressClick.current = true;
    if (!locked) setMenu({ anchor: event.currentTarget.parentElement, x: event.clientX, y: event.clientY });
  };

  return (
    <div className="article-card ds-press-row relative nf-today-group select-none" data-read={!unread || undefined}>
      <button type="button" className="nf-today-toggle" aria-expanded={group.expanded}
        aria-keyshortcuts={locked ? undefined : "Shift+F10"}
        title={locked ? undefined : t("today.splitHint")}
        onPointerDown={() => { suppressClick.current = false; }}
        onContextMenu={openMenu}
        onKeyDown={(event) => {
          if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) openMenu(event);
          else if (event.key === "Enter" || event.key === " ") suppressClick.current = false;
        }}
        onClick={() => {
          if (!suppressClick.current && !menu) today.onToggle(group);
          suppressClick.current = false;
        }}>
        <span className="nf-today-meta ds-tnum">
          <span aria-hidden="true" className="nf-today-sources">
            <ChevronRight className="size-4 shrink-0" />
            {sources.map((id) => <FeedIcon key={id} feedId={id} />)}
          </span>
          <span>{t("today.members", { count: group.members.length })}</span>
          <span className="nf-today-unread">{t("today.groupUnread", { count: unread })}</span>
        </span>
        <span className="card-title">{group.title}</span>
      </button>
      <button type="button" className="nf-action nf-today-read" aria-label={readLabel} title={readLabel}
        disabled={!unread || readLocked} onClick={() => today.onRead(group)}>
        {unread ? <MarkAllReadIcon className="size-5" /> : <CheckIcon className="size-5" />}
        {unread > 0 && <span>{t("common.markAsRead")}</span>}
      </button>
      {menu && <ContextMenu isOpen position={menu} onClose={() => setMenu(null)}>
        <button type="button" className="nf-action w-full"
          autoFocus disabled={locked} onClick={() => { setMenu(null); today.onSplit(group); }}>
          {t("today.split")}
        </button>
      </ContextMenu>}
    </div>
  );
}
