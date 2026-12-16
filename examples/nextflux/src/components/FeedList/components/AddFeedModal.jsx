import {
  Button,
  Input,
  ScrollShadow,
  Select,
  Label,
  ListBox,
  ListBoxItem,
  TextField,
  FieldError,
  Spinner,
} from "@heroui/react";
import { toast } from "sonner";
import { useEffect, useRef, useState } from "react";
import { useStore } from "@nanostores/react";
import { categories, feeds as cachedFeeds } from "@/stores/feedsStore";
import { addFeedModalOpen } from "@/stores/modalStore";
import minifluxAPI from "@/api/miniflux";
import { backgroundSync, refreshSingleFeed, requestForegroundPriority } from "@/stores/syncStore";
import { useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { directFeed } from "@/lib/directFeed.mjs";
import { Search, Rss, Loader2, Podcast, ClipboardPaste, Link2 } from "lucide-react";
import GlassYellow from "@/assets/glass-yellow.svg";
import {
  SiYoutube,
  SiReddit,
  SiMastodon,
} from "@icons-pack/react-simple-icons";
import CustomModal from "@/components/ui/CustomModal.jsx";
import { motion, AnimatePresence } from "framer-motion";
import ResultListbox from "./ResultListbox";
import { AdvancedFeedFields, emptyFeedOptions, FeedCategorySelect } from "@/components/FeedList/components/FeedFormFields.jsx";

const EMPTY_FEED = { feed_url: "", category_id: "", ...emptyFeedOptions };

async function discoverPodcasts(query) {
  const response = await window.ToolBox.network.request({
    url: `https://itunes.apple.com/search?media=podcast&entity=podcast&term=${encodeURIComponent(query)}`,
    method: "GET",
  });
  if (response.status !== 200 || response.bodyEncoding !== "text") throw new Error("播客搜索暂时不可用，请稍后重试。");
  const { results } = JSON.parse(response.body);
  return results.filter((item) => item.feedUrl).map((item) => ({ url: item.feedUrl, title: item.collectionName }));
}

const sources = {
  feed: { label: "feed.feed", icon: <Rss strokeWidth={3} className="size-4 text-[#FFA500]" /> },
  youtube: {
    label: "feed.youtubeChannel", icon: <SiYoutube className="size-4 text-[#FF0000]" />,
    discover: (name) => minifluxAPI.discoverFeeds(`https://www.youtube.com/@${name}`),
  },
  reddit: {
    label: "feed.reddit", icon: <SiReddit className="size-4 text-[#FF4500]" />, rewriteRule: "remove_tables",
    discover: (name) => minifluxAPI.discoverFeeds(`https://www.reddit.com/r/${name}/top.rss`),
  },
  podcast: { label: "feed.podcast", icon: <Podcast className="size-4 text-[#9933CC]" />, discover: discoverPodcasts },
  mastodon: { label: "feed.mastodon", icon: <SiMastodon className="size-4 text-[#6364FF]" /> },
  glass: { label: "feed.glass", icon: <img src={GlassYellow} className="size-4" alt="glass" /> },
};

export default function AddFeedModal() {
  const { t } = useTranslation();
  const $categories = useStore(categories);
  const $addFeedModalOpen = useStore(addFeedModalOpen);
  const [loading, setLoading] = useState(false); // 调用添加接口加载状态
  const [results, setResults] = useState([]); // 搜索结果
  const [searchType, setSearchType] = useState("feed"); // 搜索类型
  const [searchQuery, setSearchQuery] = useState(""); // 搜索关键字
  const [isComposing, setIsComposing] = useState(false); // 是否正在使用输入法输入中文
  const [searching, setSearching] = useState(false); // 调用搜索接口加载状态
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const navigate = useNavigate();
  const [formData, setFormData] = useState(EMPTY_FEED);

  const [direct, setDirect] = useState(false);
  const [pasteError, setPasteError] = useState("");
  const [pasting, setPasting] = useState(false);
  const [reveal, setReveal] = useState(false);
  const request = useRef(0);
  const queryInput = useRef(null);
  const subscriptions = useStore(cachedFeeds);
  const preview = direct ? directFeed(formData.feed_url) : null;
  const duplicate = preview && subscriptions.some(feed => feed.url === preview.href);
  const invalid = direct && (!preview || duplicate);
  const source = sources[searchType];
  const selectFeed = (url) => setFormData((current) => ({
    ...current, feed_url: url, rewrite_rules: source.rewriteRule ?? "",
  }));

  // Reading the clipboard is always initiated by a press. Editing the input,
  // switching source or leaving the sheet invalidates outstanding replies.
  const cancelPending = () => {
    request.current++;
    setPasting(false);
    setSearching(false);
    setPasteError("");
  };
  useEffect(() => () => { request.current++; }, []);
  const previewLink = async () => {
    const serial = ++request.current;
    let value = searchQuery.trim();
    if (!value) {
      setPasting(true);
      try {
        value = await window.ToolBox.clipboard.readText();
      } catch {
        if (serial === request.current && addFeedModalOpen.get()) {
          setPasteError(t("feed.pasteFailed"));
          queryInput.current?.focus();
        }
        return;
      } finally {
        if (serial === request.current) setPasting(false);
      }
    }
    if (serial !== request.current || !addFeedModalOpen.get()) return;
    const link = directFeed(value);
    if (!link) { setPasteError(t("feed.invalidLink")); return; }
    setPasteError("");
    setDirect(true);
    setReveal(!link.sensitive);
    setFormData({ ...EMPTY_FEED, feed_url: link.href });
  };

  const handleSearch = async () => {
    if (!searchQuery || searching || pasting) return;
    const serial = ++request.current;
    setPasteError("");
    requestForegroundPriority();

    try {
      setSearching(true);
      const discover = source.discover ?? minifluxAPI.discoverFeeds;
      const feeds = await discover(searchQuery);
      if (serial !== request.current || !addFeedModalOpen.get()) return;
      setResults(feeds);
      if (feeds.length === 1) selectFeed(feeds[0].url);
    } catch (e) {
      if (serial !== request.current || !addFeedModalOpen.get()) return;
      toast.error(e.code === "PERMISSION_DENIED" ? "请先开启小工具的网络权限。" : "搜索失败，请检查输入后重试。");
      if (e.response?.status === 404) {
        toast.error(t("search.searchResultsPlaceholder"));
      }
      setResults([]);
    } finally {
      if (serial === request.current) setSearching(false);
    }
  };

  const goBack = () => {
    cancelPending();
    setDirect(false);
    setReveal(false);
    setFormData(EMPTY_FEED);
    setAdvancedOpen(false);
  };
  const onClose = () => {
    addFeedModalOpen.set(false);
    setSearchType("feed");
    setSearchQuery("");
    setResults([]);
    goBack();
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (loading || invalid || !addFeedModalOpen.get()) return;
    requestForegroundPriority();
    try {
      setLoading(true);
      const { feed_url, category_id, ...options } = formData;
      const response = await minifluxAPI.createFeed(preview?.href ?? feed_url, category_id, options);
      const feedId = Number(response.feed_id);
      // Server creation is the completion point for this dialog. Do not hold
      // the UI open behind an account-wide article synchronization.
      onClose();
      navigate(`/feed/${feedId}`);
      toast.success("订阅已添加，正在后台获取文章。");
      void refreshSingleFeed(feedId)
        .catch(() => {})
        .finally(() => backgroundSync().catch(() => {}));
    } catch (error) {
      console.error("添加订阅源失败:", error);
      toast.error(error.message || "添加订阅失败，请重试。");
    } finally {
      setLoading(false);
    }
  };

  const isDiscoverMode = !direct && !formData.feed_url;

  return (
    <CustomModal
      open={$addFeedModalOpen}
      onOpenChange={onClose}
      title={t("sidebar.addFeed")}
      footer={
        isDiscoverMode ? (
          <Button
            fullWidth
            isDisabled={searchQuery === "" || searchType === "" || searching || pasting}
            onPress={handleSearch}
          >
            {searching ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Search className="size-4" />
            )}
            {t("common.search")}
          </Button>
        ) : (
          <div className="flex gap-2 w-full">
            <Button
              fullWidth
              isDisabled={loading}
              onPress={goBack}
              variant="tertiary"
            >
              {t("common.back")}
            </Button>
            <Button
              type="submit"
              form="add-feed-form"
              isDisabled={Boolean(invalid)}
              isPending={loading}
              fullWidth
            >
              {loading && <Spinner color="current" size="sm" />}
              {t("common.save")}
            </Button>
          </div>
        )
      }
    >
      <ScrollShadow size={10} className="w-full overflow-y-auto px-4 pb-4">
        <AnimatePresence initial={false} mode="wait">
          {isDiscoverMode ? (
            <motion.div
              key="discover"
              className="flex flex-col gap-3"
              initial={{ opacity: 0, x: "-100%" }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ type: "spring", bounce: 0, duration: 0.2 }}
            >
              <Select
                isRequired
                variant="secondary"
                placeholder={t("feed.feedTypePlaceholder")}
                value={searchType}
                onChange={(value) => {
                  if (!Object.hasOwn(sources, value)) return;
                  cancelPending();
                  setSearchType(value);
                  setSearchQuery("");
                  setResults([]);
                }}
              >
                <Label>{t("feed.feedType")}</Label>
                <Select.Trigger>
                  <Select.Value />
                  <Select.Indicator />
                </Select.Trigger>
                <Select.Popover className="nf-feed-picker">
                  <ListBox>
                    {Object.entries(sources).map(([id, type]) => (
                      <ListBoxItem
                        key={id}
                        id={id}
                        textValue={t(type.label)}
                      >
                        <div className="flex items-center gap-2">
                          {type.icon}
                          <span>{t(type.label)}</span>
                        </div>
                        <ListBox.ItemIndicator />
                      </ListBoxItem>
                    ))}
                  </ListBox>
                </Select.Popover>
              </Select>
              <TextField isRequired variant="secondary">
                <Label>{t("feed.searchQuery")}</Label>
                <Input
                  placeholder={searchType === "feed" ? "https://www.example.com" : t(source.label + "Placeholder")}
                  ref={queryInput}
                  value={searchQuery}
                  onChange={(event) => {
                    cancelPending();
                    setSearchQuery(event.target.value);
                    setResults([]);
                  }}
                  onCompositionStart={() => setIsComposing(true)}
                  onCompositionEnd={() => setIsComposing(false)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !isComposing) {
                      event.preventDefault();
                      handleSearch();
                    }
                  }}
                />
              </TextField>
              {searchType === "feed" && <>
                <Button type="button" variant="secondary" fullWidth isDisabled={searching} isPending={pasting} onPress={previewLink}>
                  {searchQuery.trim() ? <Link2 className="size-4" /> : <ClipboardPaste className="size-4" />}
                  {t(searchQuery.trim() ? "feed.previewLink" : "feed.pasteLink")}
                </Button>
                {pasteError && <p role="alert" className="text-sm text-danger">{pasteError}</p>}
              </>}
              <ResultListbox
                results={results}
                searchType={searchType}
                handleSelect={(keys) => { cancelPending(); selectFeed(Array.from(keys)[0]); }}
              />
            </motion.div>
          ) : (
            <motion.form
              id="add-feed-form"
              key="submit"
              onSubmit={handleSubmit}
              className="w-full flex flex-col gap-4"
              initial={{ opacity: 0, x: "100%" }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ type: "spring", bounce: 0, duration: 0.2 }}
            >
              {direct && <p className="text-sm break-words" role="status">
                {invalid ? t(duplicate ? "feed.alreadySubscribed" : "feed.invalidLink")
                  : t(preview.sensitive ? "feed.privateLink" : "feed.previewNotice", { host: preview.host })}
              </p>}
              {preview?.sensitive && !reveal ? (
                <Button type="button" variant="secondary" fullWidth onPress={() => setReveal(true)}>
                  {t("feed.revealLink")}
                </Button>
              ) : <TextField isRequired name="feed_url" variant="secondary">
                <Label>{t("feed.feedUrl")}</Label>
                <Input
                  placeholder={t("feed.feedUrlPlaceholder")}
                  autoComplete="off" spellCheck={false}
                  value={formData.feed_url}
                  onChange={(event) =>
                    setFormData({ ...formData, feed_url: event.target.value })
                  }
                />
                <FieldError>{t("feed.feedUrlRequired")}</FieldError>
              </TextField>}
              <FeedCategorySelect
                categories={$categories}
                value={formData.category_id ?? null}
                onChange={(category_id) => setFormData((current) => ({ ...current, category_id }))}
              />
              <AdvancedFeedFields open={advancedOpen} onOpenChange={setAdvancedOpen}
                form={formData} setForm={setFormData} />
            </motion.form>
          )}
        </AnimatePresence>
      </ScrollShadow>
    </CustomModal>
  );
}
