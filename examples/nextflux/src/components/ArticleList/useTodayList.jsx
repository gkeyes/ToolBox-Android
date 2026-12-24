import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStore } from "@nanostores/react";
import { useParams } from "react-router";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import CustomAlertDialog from "@/components/ui/CustomAlertDialog.jsx";
import { authState } from "@/stores/authStore.js";
import { settingsState } from "@/stores/settingsStore.js";
import { settingsModalOpen, settingsStartPage } from "@/stores/modalStore.js";
import { mergeState, mergeResult, mergeScope, mergeCheckpoint, unavailable, cancelMerge, runMerge } from "@/stores/todayMerge.js";
import { filter, filteredArticles, loading, hasMore, queryTotal, markArticlesAsRead,
  resetArticleQuery, getArticleQueryGeneration } from "@/stores/articlesStore.js";
import { loadTodayRows, localDay, todayDay, todaySettings, todayAccount, todayUnread, todayVisibility, todayRevision,
  persistMerge, restoreMerge } from "@/stores/todayStore.js";
import { runtimeClosing } from "@/toolbox/foreground.js";
import { todayOrder } from "@/toolbox/today/order.js";
import { resumePlan, scopeKey } from "@/toolbox/today/continuity.mjs";
import { emptyMerge, detachGroup, mergeCandidates, projectToday, validMerge } from "@/toolbox/today/projection.mjs";

const EMPTY = [];
const unreadIds = rows => rows.filter(row => row.status === "unread").map(row => row.id);

export function useTodayList() {
  const { t, i18n } = useTranslation();
  const { articleId } = useParams();
  const account = todayAccount(useStore(authState));
  const day = useStore(todayDay);
  const settings = useStore(todaySettings);
  const visibility = useStore(todayVisibility);
  const latest = useStore(todayRevision);
  const [atTop, setAtTop] = useState(true);
  const mode = useStore(filter);
  const starred = mode === "starred";
  const stored = useStore(filteredArticles);
  const [saved, setSaved] = useState(null);
  const [pending, setPending] = useState(null);
  const [original, setOriginal] = useState(false);
  const [expanded, setExpanded] = useState(() => new Set());
  const state = useStore(mergeState);
  const target = useStore(mergeScope);
  const disabled = useStore(unavailable);
  const busy = !!state.busy;
  const [saving, setSaving] = useState(false);
  const [prompt, setPrompt] = useState(null);
  const [loaded, setLoaded] = useState(null);
  const writing = useRef(false);
  const consent = useRef(null);
  const scope = useMemo(() => ({ account, day, settings, starred, visibility }), [account, day, settings, starred, visibility]);
  const ready = loaded?.scope === scope;
  // Keep the reader's viewport stable while a sync adds rows above it.
  const revision = !atTop && ready ? loaded.revision : latest;
  const fresh = ready && loaded.revision === revision;
  const rows = ready ? stored : EMPTY;
  const cache = useMemo(() => validMerge(saved, rows), [saved, rows]);
  // Like an ordinary query, freeze unread membership, not status. The live
  // status still drives card styling, counts, next-unread and AI input.
  const session = useMemo(() => new Set(), [scope, mode]);
  useLayoutEffect(() => {
    if (mode === "unread") for (const row of rows) if (row.status === "unread") session.add(row.id);
  }, [session, rows, mode]);
  const projected = useMemo(() => projectToday(rows, original ? EMPTY : cache.groups, expanded, mode, Number(articleId), session),
    [rows, original, cache, expanded, mode, articleId, session]);

  useLayoutEffect(() => {
    todayOrder.set(projected.reading);
  }, [projected]);
  useLayoutEffect(() => () => {
    todayOrder.set(null);
    resetArticleQuery();
    filteredArticles.set([]);
    loading.set(false);
  }, []);

  const deferred = useRef(null);
  const top = useRef(true);
  useLayoutEffect(() => {
    let active = true;
    deferred.current = null;
    setSaved(null);
    setPending(null);
    setOriginal(false);
    setExpanded(new Set());
    consent.current = null;
    if (account) restoreMerge(account, day).then(value => {
      if (active) { setSaved(value ?? emptyMerge()); setPending(value?.pending); }
    }).catch(() => {
      if (active) { setSaved(emptyMerge()); toast.error(t("today.cacheFailed")); }
    });
    const stopCheckpoint = mergeCheckpoint.listen(result => {
      if (result?.account !== account || result.day !== day) return;
      active = false;
      // Checkpoints must not publish partial groups or reset the reader.
      setPending(result.value.pending);
      setSaved(previous => previous ?? result.value);
    });
    const stop = mergeResult.listen(result => {
      if (result?.account !== account || result.day !== day) return;
      active = false;
      setPending(null);
      if (!result.manual && !top.current) { deferred.current = result.value; return; }
      setSaved(result.value);
      if (result.manual) setOriginal(false);
    });
    return () => { active = false; stop(); stopCheckpoint(); };
  }, [account, day]);
  useLayoutEffect(() => {
    if (atTop && deferred.current) { setSaved(deferred.current); deferred.current = null; }
  }, [atTop]);

  // The reader remains mounted during a sync or local midnight. A changed
  // visibility scope, however, must not expose even one frame of old actions.
  useLayoutEffect(() => {
    const token = resetArticleQuery();
    const live = () => token === getArticleQueryGeneration() && account === todayAccount() && day === localDay();
    hasMore.set(false);
    if (!ready) { filteredArticles.set([]); loading.set(true); }
    if (account) loadTodayRows(day, starred, live).then(items => {
      if (!items || !live()) return;
      filteredArticles.set(items);
      queryTotal.set(items.length);
      setLoaded({ scope, revision, token });
    }).catch(() => {
      if (live()) toast.error(t("today.loadingFailed"));
    }).finally(() => { if (live()) loading.set(false); });
    return () => { if (live()) resetArticleQuery(); };
  }, [scope, revision]);

  const current = () => fresh && loaded.token === getArticleQueryGeneration() && account === todayAccount() && day === localDay() &&
    settings === todaySettings.get() && visibility === todayVisibility.get() &&
    !runtimeClosing.get() && /^#\/today(?:\/|$|\?)/.test(location.hash);
  // A stale confirmation may never start work. A confirmed job is owned by
  // the merge store, so leaving Today or refreshing this list cannot stop it.
  useEffect(() => { setPrompt(null); }, [scope, revision, target]);

  const save = next => {
    setSaved(next);
    setPending(next.pending);
    void persistMerge(account, day, next).catch(() => { if (current()) toast.error(t("today.cacheFailed")); });
  };
  const read = async ids => {
    if (writing.current || !ids.length || !current() || mode !== filter.get()) return;
    writing.current = true;
    setSaving(true);
    try {
      await markArticlesAsRead(ids, () => current() && mode === filter.get());
    } catch (failure) {
      if (current() && failure.code !== "ACCOUNT_CHANGED") toast.error(failure.message || t("common.error"));
    } finally {
      writing.current = false;
      setSaving(false);
    }
  };

  const candidates = useMemo(() => mergeCandidates(rows, cache), [rows, cache]);
  const language = i18n.language;
  const [stamp, setStamp] = useState(null);
  useEffect(() => {
    if (!pending?.stage) return;
    let live = true;
    scopeKey(target, language).catch(() => null).then(key => { if (live) setStamp({ target, language, key }); });
    return () => { live = false; };
  }, [target, language, pending?.stage]);
  const checking = pending?.stage && (stamp?.target !== target || stamp.language !== language);
  const resume = useMemo(() => !starred && !checking && resumePlan(pending, candidates, stamp?.key),
    [starred, checking, pending, candidates, stamp]);
  const startMerge = () => {
    if (!saved || starred || checking || !current() || disabled || busy || writing.current || deferred.current) return;
    if (candidates.length < 2) { toast.info(t("today.noMatches")); return; }
    const configuration = settingsState.get();
    const run = () => {
      if (settingsState.get() !== configuration || target !== mergeScope.get() || language !== i18n.language ||
          !current() || revision !== todayRevision.get() || filter.get() === "starred" || rows !== filteredArticles.get() || writing.current) return;
      consent.current = target;
      void runMerge({ rows: resume ? resume.rows : rows, cache, resume: resume && { ...pending, stage: resume.stage } });
    };
    if (!resume && (consent.current === target || (!pending && configuration.autoTodayMerge === true))) { run(); return; }
    setPrompt({ merge: true, resume: !!resume, count: resume ? resume.rows.length : candidates.length, confirm: run });
  };

  const remaining = unreadIds(rows);
  // Only explicit layout transitions reset scroll-to-read. Acknowledging one
  // ordinary card must not forget the other cards still in the viewport.
  const observation = useMemo(() => ({}), [loaded, mode, articleId, saved, original, expanded, saving, busy]);
  const today = {
    observation,
    state, disabled, checked: !original && !starred && !cache.groups.length && !cache.detached.length &&
      candidates.length > 1 && candidates.every(row => cache.fingerprints[row.id]),
    groupCount: projected.items.filter(item => item.members).length,
    onSettings() { settingsStartPage.set("ai"); settingsModalOpen.set(true); },
    onTop(value) { top.current = value; setAtTop(value); },
    unread: remaining.length, eligible: candidates.length, filter: mode, busy, saving: saving || !saved || !fresh,
    checking, resume: !!resume, interrupted: !!pending,
    merged: cache.groups.length > 0, original, children: projected.children,
    added: !starred && saved && Object.keys(saved.fingerprints).length ? candidates.filter(row => !cache.fingerprints[row.id]).length : 0,
    onMerge: startMerge, onCancel: cancelMerge, onOriginal: () => setOriginal(value => !value),
    onReadAll() {
      if (!starred && remaining.length && current()) setPrompt({ count: remaining.length, confirm: () => read(remaining) });
    },
    onRead: group => { if (!starred) void read(unreadIds(group.members)); },
    onAbove(id) {
      const end = projected.items.findIndex(row => row.id === id);
      if (end >= 0) void read(unreadIds(projected.items.slice(0, end + 1)));
    },
    onToggle(group) {
      setExpanded(previous => {
        const next = new Set(previous);
        if (next.has(group.key)) next.delete(group.key); else next.add(group.key);
        return next;
      });
    },
    onSplit(group) {
      if (!starred && !mergeState.get().busy && !deferred.current && current()) {
        const next = detachGroup(cache, group.key);
        save(pending ? { ...next, pending: {} } : next);
      }
    },
  };
  useEffect(() => {
    if (!starred && fresh && revision === latest) todayUnread.set(remaining.length);
  }, [fresh, starred, remaining.length, revision, latest]);
  const mergeLabel = prompt?.resume ? "today.resume" : "today.merge";
  const dialog = prompt && <CustomAlertDialog isOpen title={t(prompt.merge ? mergeLabel : "today.readAll", { count: prompt.count })}
    content={t(prompt.resume ? "today.confirmResume" : prompt.merge ? "today.confirmMerge" : "today.confirmRead", { count: prompt.count })}
    details={prompt.merge && { label: t("today.detailsLabel"), text: t(prompt.resume ? "today.resumeDetails" : "today.mergeDetails") }}
    status={prompt.merge ? "default" : "danger"} confirmVariant={prompt.merge ? "primary" : "danger"}
    confirmText={t(prompt.merge ? mergeLabel : "common.confirm")} cancelText={t("common.cancel")}
    onClose={() => setPrompt(null)} onConfirm={prompt.confirm} />;
  return { items: projected.items, today, dialog };
}
