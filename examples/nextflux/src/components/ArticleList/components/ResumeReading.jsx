import { selectSettings } from "@/lib/selectSettings.mjs";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { useStore } from "@nanostores/react";
import { useTranslation } from "react-i18next";
import { BookOpen, X } from "lucide-react";
import { toast } from "sonner";
import { getCachedArticleMetadata } from "@/db/storage.js";
import { clearReadingPosition, isCurrentPosition, loadReadingPosition } from "@/stores/readingPosition.js";
import { authState } from "@/stores/authStore.js";
import { settingsState } from "@/stores/settingsStore.js";
import { lastSync } from "@/stores/syncStore.js";

const viewSettings = selectSettings(settingsState, ["rememberReading", "showHiddenFeeds"]);

const lookup = async (id, hidden) => (await getCachedArticleMetadata({
  ids: [id], catalogScope: hidden ? "all" : "visible",
}))[0];

export default function ResumeReading() {
  const { feedId, categoryId, articleId } = useParams();
  const auth = useStore(authState);
  const { rememberReading, showHiddenFeeds } = useStore(viewSettings);
  const sync = useStore(lastSync);
  const navigate = useNavigate();
  const { t } = useTranslation();
  const [entry, setEntry] = useState(null);
  const action = useRef(0);
  const home = !feedId && !categoryId && rememberReading !== false;
  useEffect(() => {
    if (!home) { setEntry(null); return; }
    if (articleId) return;
    const revision = ++action.current;
    const restore = async () => {
      const saved = await loadReadingPosition();
      const row = saved && await lookup(saved.id, showHiddenFeeds);
      if (revision === action.current) setEntry(row ? { saved, title: row.titleText || row.title, hidden: showHiddenFeeds } : null);
    };
    void restore().catch(() => { if (revision === action.current) setEntry(null); });
    return () => { action.current++; };
  }, [home, articleId, auth, showHiddenFeeds, sync]);
  if (!home || !entry || entry.hidden !== showHiddenFeeds || !isCurrentPosition(entry.saved)) return null;

  const dismiss = () => { action.current++; setEntry(null); clearReadingPosition(); };
  const resume = async () => {
    const request = ++action.current;
    const hash = window.location.hash;
    try {
      const row = await lookup(entry.saved.id, showHiddenFeeds);
      if (request !== action.current || hash !== window.location.hash || !isCurrentPosition(entry.saved) ||
          showHiddenFeeds !== settingsState.get().showHiddenFeeds) return;
      if (!row) { dismiss(); toast.error(t("articleList.resumeMissing")); return; }
      navigate("/article/" + row.id, { state: { resumeReading: entry.saved } });
    } catch {
      if (request === action.current && hash === window.location.hash && isCurrentPosition(entry.saved)) {
        toast.error(t("articleList.resumeFailed"));
      }
    }
  };
  return <div className="mx-3 my-2 flex items-center rounded-2xl bg-surface">
    <button type="button" className="flex min-h-14 min-w-0 flex-1 items-center gap-3 px-3 py-2 text-left disabled:opacity-60" onClick={resume} disabled={Boolean(articleId)}>
      <BookOpen className="size-5 shrink-0 text-accent" aria-hidden="true" />
      <span className="min-w-0">
        <span className="block ds-caption text-accent">{t("articleList.resume")}</span>
        <span className="block truncate ds-subhead font-medium">{entry.title}</span>
      </span>
    </button>
    <button type="button" aria-label={t("articleList.dismissResume")} className="grid size-11 shrink-0 place-items-center text-muted" onClick={dismiss}>
      <X className="size-4" aria-hidden="true" />
    </button>
  </div>;
}
