import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { atom } from "nanostores";
import { useStore } from "@nanostores/react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { parseHashRoute } from "@/lib/hashRoute.mjs";
import { authState } from "@/stores/authStore.js";
import { todayAccount, todaySettings, todayVisibility } from "@/stores/todayStore.js";
import { currentUnreadGeneration, getAcknowledgedArticleState, loading, markArticlesAsRead } from "@/stores/articlesStore.js";
import { unreadCounts } from "@/stores/feedsStore.js";
import { lastSync, isSyncing } from "@/stores/syncStore.js";
import { openArticleQuery, readArticleQueryPage, closeArticleQuery } from "@/db/storage.js";
import { runtimeClosing } from "@/toolbox/foreground.js";
import { backlogPublished } from "@/toolbox/backlog/view.js";
import { backlogOrder } from "@/toolbox/backlog/order.js";
import { indexBacklog, planBacklog, loadBacklogMembers, projectBacklog } from "@/toolbox/backlog/projection.mjs";

const inactive = atom(null);
const empty = new Map();
const query = { open: openArticleQuery, read: readArticleQueryPage, close: closeArticleQuery };

export function useBacklogList(rows, enabled, sync, articleId) {
  const { t } = useTranslation();
  const published = useStore(enabled ? backlogPublished : inactive);
  const auth = useStore(published ? authState : inactive);
  const busy = useStore(published ? loading : inactive);
  const generation = published && !busy && published.account === todayAccount(auth) ? currentUnreadGeneration() : null;
  const saved = generation !== null ? published : null;
  const settings = useStore(saved ? todaySettings : inactive);
  const visibility = useStore(saved ? todayVisibility : inactive);
  const syncing = useStore(saved ? isSyncing : inactive);
  // Acknowledging a sibling from a later page need not update filteredArticles.
  const counts = useStore(saved ? unreadCounts : inactive);
  const scope = useMemo(() => saved ? { session: new Set() } : null, [generation, saved?.account, settings]);
  const revision = useMemo(() => ({ scope, sync, visibility }), [scope, sync, visibility]);
  const visibleFeeds = useMemo(() => new Set(visibility?.split(",").map(Number)), [visibility]);
  const index = useMemo(() => saved && indexBacklog(saved), [saved]);
  const [loaded, setLoaded] = useState(null);
  const checked = loaded?.revision === revision ? loaded.members : empty;
  const [display, setDisplay] = useState(null);
  const original = display?.scope === scope && display.original;
  const expanded = display?.scope === scope ? display.expanded : empty;
  const [saving, setSaving] = useState(false);
  const writing = useRef(false);
  const capture = useRef(null);
  const plan = useMemo(() => saved && planBacklog(rows, index, checked), [saved, rows, index, checked]);
  const current = () => !!saved && generation === currentUnreadGeneration() && saved === backlogPublished.get() &&
    saved.account === todayAccount() && sync === lastSync.get() && settings === todaySettings.get() &&
    visibility === todayVisibility.get() && !runtimeClosing.get() && parseHashRoute(location.hash).basePath === "";

  useEffect(() => {
    if (!scope) { setLoaded(null); setDisplay(null); }
  }, [scope]);
  useLayoutEffect(() => {
    if (!scope) return;
    for (const row of rows) if (row.status === "unread" && index.has(row.id)) scope.session.add(row.id);
  }, [scope, rows, index]);
  useLayoutEffect(() => {
    if (scope) return backlogPublished.listen(() => capture.current?.());
  }, [scope]);
  useEffect(() => {
    if (!plan?.ids.length || original) return;
    let stale = false;
    const live = () => !stale && current();
    const commit = result => {
      if (!result || !live()) return;
      const members = new Map(checked);
      for (const [id, entry] of result) {
        members.set(id, entry);
        if (entry?.row.status === "unread") scope.session.add(id);
      }
      capture.current?.();
      setLoaded({ revision, members });
    };
    void loadBacklogMembers(plan.ids, settings, live, query).then(commit).catch(() => {
      // Fail open to the ordinary list, without retrying on every render.
      commit(new Map(plan.ids.map(id => [id, null])));
    });
    return () => { stale = true; };
  }, [plan, revision, original]);

  const projected = useMemo(() => saved && projectBacklog({ rows, saved, groups: plan.groups, index, checked,
    session: scope.session, acknowledged: getAcknowledgedArticleState, expanded, original, settings, visibleFeeds }),
  [saved, rows, plan, checked, counts, expanded, original, settings, visibleFeeds]);
  const grouped = projected && !original && (projected.count > 0 || projected.pending.size > 0);
  const layout = useMemo(() => ({}), [revision, saved, expanded, original]);
  const observation = useMemo(() => ({}), [revision, saved, checked, expanded, original, articleId]);
  useLayoutEffect(() => {
    if (!grouped) { backlogOrder.set(null); return; }
    backlogOrder.set({ reading: projected.reading, layout,
      current: () => current() && backlogOrder.get()?.layout === layout });
  }, [grouped, projected, layout]);
  useLayoutEffect(() => () => backlogOrder.set(null), []);
  if (!saved) return null;

  const perform = async (group, split) => {
    if (writing.current || isSyncing.get() || !current()) return;
    writing.current = true;
    setSaving(true);
    try {
      if (split) {
        const { detachBacklog } = await import("@/stores/backlog.js");
        if (current()) await detachBacklog(group.key);
      } else {
        const ids = group.members.filter(row => row.status === "unread").map(row => row.id);
        if (ids.length) await markArticlesAsRead(ids, current);
      }
    } catch (failure) {
      if (current() && failure.code !== "ACCOUNT_CHANGED") {
        toast.error(split ? t("backlog.splitFailed") : failure.message || t("common.error"));
      }
    } finally {
      writing.current = false;
      setSaving(false);
    }
  };
  return {
    ...projected, observation, original, saving, busy: syncing, current, capture,
    onOriginal() { capture.current?.(); setDisplay({ scope, original: !original, expanded }); },
    onToggle(group) {
      capture.current?.();
      const next = new Set(expanded);
      if (next.has(group.key)) next.delete(group.key); else next.add(group.key);
      setDisplay({ scope, expanded: next, original });
    },
    onRead: group => void perform(group, false),
    onSplit: group => void perform(group, true),
  };
}
