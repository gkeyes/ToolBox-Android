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
import { useState } from "react";
import { useStore } from "@nanostores/react";
import { categories } from "@/stores/feedsStore";
import { addFeedModalOpen } from "@/stores/modalStore";
import minifluxAPI from "@/api/miniflux";
import { backgroundSync, refreshSingleFeed, requestForegroundPriority } from "@/stores/syncStore";
import { useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { Search, Rss, Loader2, Podcast } from "lucide-react";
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

  const source = sources[searchType];
  const selectFeed = (url) => setFormData((current) => ({
    ...current, feed_url: url, rewrite_rules: source.rewriteRule ?? "",
  }));

  const handleSearch = async () => {
    if (!searchQuery) return;
    requestForegroundPriority();

    try {
      setSearching(true);
      const discover = source.discover ?? minifluxAPI.discoverFeeds;
      const feeds = await discover(searchQuery);
      setResults(feeds);
      if (feeds.length === 1) selectFeed(feeds[0].url);
    } catch (e) {
      toast.error(e.code === "PERMISSION_DENIED" ? "请先开启小工具的网络权限。" : "搜索失败，请检查输入后重试。");
      if (e.response?.status === 404) {
        toast.error(t("search.searchResultsPlaceholder"));
      }
      setResults([]);
    } finally {
      setSearching(false);
    }
  };

  const onClose = () => {
    addFeedModalOpen.set(false);
    setSearchType("feed");
    setSearchQuery("");
    setResults([]);
    setFormData(EMPTY_FEED);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    requestForegroundPriority();
    try {
      setLoading(true);
      const { feed_url, category_id, ...options } = formData;
      const response = await minifluxAPI.createFeed(feed_url, category_id, options);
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

  const isDiscoverMode = !formData.feed_url;

  return (
    <CustomModal
      open={$addFeedModalOpen}
      onOpenChange={onClose}
      title={t("sidebar.addFeed")}
      footer={
        isDiscoverMode ? (
          <Button
            fullWidth
            isDisabled={searchQuery === "" || searchType === "" || searching}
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
              onPress={() => setFormData(EMPTY_FEED)}
              variant="tertiary"
            >
              {t("common.back")}
            </Button>
            <Button
              type="submit"
              form="add-feed-form"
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
          {!formData.feed_url ? (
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
                <Select.Popover>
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
                      </ListBoxItem>
                    ))}
                  </ListBox>
                </Select.Popover>
              </Select>
              <TextField isRequired variant="secondary">
                <Label>{t("feed.searchQuery")}</Label>
                <Input
                  placeholder={searchType === "feed" ? "https://www.example.com" : t(source.label + "Placeholder")}
                  value={searchQuery}
                  onChange={(event) => {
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
              <ResultListbox
                results={results}
                searchType={searchType}
                handleSelect={(keys) => selectFeed(Array.from(keys)[0])}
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
              <TextField isRequired name="feed_url" variant="secondary">
                <Label>{t("feed.feedUrl")}</Label>
                <Input
                  placeholder={t("feed.feedUrlPlaceholder")}
                  value={formData.feed_url}
                  onChange={(event) =>
                    setFormData({ ...formData, feed_url: event.target.value })
                  }
                />
                <FieldError>{t("feed.feedUrlRequired")}</FieldError>
              </TextField>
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
