import SaveFormButtons from "@/components/ui/SaveFormButtons.jsx";
import { copyText } from "@/toolbox/actions.js";
import {
  Button,
  Input,
  Label,
  Form,
  Fieldset,
  FieldGroup,
  TextField,
  FieldError,
  InputGroup,
} from "@heroui/react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { useStore } from "@nanostores/react";
import { categories, feeds } from "@/stores/feedsStore";
import { editFeedModalOpen, currentFeedId } from "@/stores/modalStore";
import { useParams } from "react-router";
import minifluxAPI from "@/api/miniflux";
import { backgroundSync, refreshSingleFeed, requestForegroundPriority } from "@/stores/syncStore";
import { Check, Copy } from "lucide-react";
import { useTranslation } from "react-i18next";
import CustomModal from "@/components/ui/CustomModal.jsx";
import { AdvancedFeedFields, FeedCategorySelect } from "@/components/FeedList/components/FeedFormFields.jsx";

export default function EditFeedModal() {
  const { t } = useTranslation();
  const { feedId: routeFeedId } = useParams();
  const $feeds = useStore(feeds);
  const $categories = useStore(categories);
  const $editFeedModalOpen = useStore(editFeedModalOpen);
  const $currentFeedId = useStore(currentFeedId);
  // 优先使用 store 中的 feedId，如果没有则使用路由参数中的 feedId
  const feedId = $currentFeedId || routeFeedId;
  const [loading, setLoading] = useState(false);
  const [feedUrl, setFeedUrl] = useState("");
  const [isCopied, setIsCopied] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [formData, setFormData] = useState({
    title: "",
    category_id: "",
    hide_globally: false,
    crawler: false,
    scraper_rules: "",
    keeplist_rules: "",
    blocklist_rules: "",
    rewrite_rules: "",
  });

  const resetFromFeed = useCallback(() => {
    const feed = $feeds.find((item) => item.id === parseInt(feedId));
    if (!feed) return;
    const { title, categoryId, hide_globally, crawler, scraper_rules, keeplist_rules, blocklist_rules, rewrite_rules } = feed;
    setFormData({ title, category_id: categoryId, hide_globally, crawler, scraper_rules, keeplist_rules, blocklist_rules, rewrite_rules });
    setFeedUrl(feed.url);
  }, [feedId, $feeds]);

  useEffect(resetFromFeed, [resetFromFeed]);

  const onClose = () => {
    editFeedModalOpen.set(false);
    currentFeedId.set(null);
    resetFromFeed();
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    requestForegroundPriority();
    try {
      setLoading(true);
      await minifluxAPI.updateFeed(feedId, formData);
      await refreshSingleFeed(feedId);
      onClose();
      void backgroundSync().catch(() => {});
    } catch (error) {
      console.error("更新订阅源失败:", error);
      if (error.code !== "ACCOUNT_CHANGED") toast.error(error.message || "更新订阅源失败，请重试。");
    } finally {
      setLoading(false);
    }
  };

  return (
    <CustomModal
      open={$editFeedModalOpen}
      onOpenChange={onClose}
      title={t("articleList.editFeed")}
      footer={<SaveFormButtons form="edit-feed-form" loading={loading} onClose={onClose} />}
    >
      <div className="w-full px-4 pb-4">
        <Form id="edit-feed-form" className="w-full" onSubmit={handleSubmit}>
          <Fieldset>
            <FieldGroup>
              <TextField isRequired name="title" variant="secondary">
                <Label>{t("feed.feedTitle")}</Label>
                <Input
                  placeholder={t("feed.feedTitlePlaceholder")}
                  value={formData.title}
                  onChange={(event) =>
                    setFormData({ ...formData, title: event.target.value })
                  }
                />
                <FieldError>{t("feed.feedTitlePlaceholder")}</FieldError>
              </TextField>
              <FeedCategorySelect
                categories={$categories}
                value={formData.category_id === "" ? null : formData.category_id}
                onChange={(category_id) => setFormData((current) => ({ ...current, category_id }))}
              />
              <TextField fullWidth variant="secondary" name="feedUrl">
                <Label>{t("feed.feedUrl")}</Label>
                <InputGroup>
                  <InputGroup.Input value={feedUrl} readOnly />
                  <InputGroup.Suffix className="pr-0.5">
                    <Button
                      size="sm"
                      isIconOnly

                      variant="ghost"
                      className="rounded-field"
                      onPress={() => {
                        copyText(feedUrl);
                        setIsCopied(true);
                        setTimeout(() => setIsCopied(false), 3000);
                      }}
                    >
                      {isCopied ? (
                        <Check className="size-3 shrink-0 text-muted" />
                      ) : (
                        <Copy className="size-3 shrink-0 text-muted" />
                      )}
                    </Button>
                  </InputGroup.Suffix>
                </InputGroup>
              </TextField>
              <AdvancedFeedFields open={advancedOpen} onOpenChange={setAdvancedOpen}
                form={formData} setForm={setFormData} showHideOption />
            </FieldGroup>
          </Fieldset>
        </Form>
      </div>
    </CustomModal>
  );
}
