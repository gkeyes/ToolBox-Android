import { memo, useMemo, useState } from "react";
import { Folder, Trash2 } from "lucide-react";
import { useStore } from "@nanostores/react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { feeds, categories } from "@/stores/feedsStore.js";
import minifluxAPI from "@/api/miniflux.js";
import { deleteCategory } from "@/db/storage";
import CustomAlertDialog from "@/components/ui/CustomAlertDialog.jsx";

// A single feed index and confirmation dialog for the entire category list.
// Typing a new title must not rescan every existing subscription.
export default memo(function CategoryList() {
  const { t } = useTranslation();
  const items = useStore(categories);
  const subscriptions = useStore(feeds);
  const [pendingId, setPendingId] = useState(null);
  const occupied = useMemo(() => new Set(subscriptions.map(feed => feed.categoryId)), [subscriptions]);
  const pending = items.find(item => item.id === pendingId);
  if (!items.length) return null;

  const remove = async () => {
    if (!pending || feeds.get().some(feed => feed.categoryId === pending.id)) return;
    await minifluxAPI.deleteCategory(pending.id);
    await deleteCategory(pending.id);
    categories.set(categories.get().filter(item => item.id !== pending.id));
    toast.success(t("common.success"));
  };

  return <section className="nf-category-list">
    <h3 className="ds-section-header">{t("common.category")} · {items.length}</h3>
    <ul className="ds-group-card">
      {items.map(item => <li key={item.id}>
        <Folder size={18} aria-hidden="true" />
        <span>{item.title}</span>
        {!occupied.has(item.id) && <button type="button" aria-label={`${t("common.delete")} ${item.title}`}
          onClick={() => setPendingId(item.id)}>
          <Trash2 size={17} aria-hidden="true" />
        </button>}
      </li>)}
    </ul>
    <CustomAlertDialog title={`${t("common.delete")} · ${t("common.category")}`} content={pending?.title}
      isOpen={Boolean(pending && !occupied.has(pending.id))} confirmText={t("common.delete")}
      onClose={() => setPendingId(null)} onConfirm={remove} />
  </section>;
});
