import { useWindowClass } from "@/hooks/use-window-class.js";
import { selectSettings } from "@/lib/selectSettings.mjs";
import { todayOrder } from "@/toolbox/today/order.js";
import { backlogOrder } from "@/toolbox/backlog/order.js";
import { openListArticle, returnToList } from "@/lib/hashRoute.mjs";
import ReaderToolbarButton from "./ReaderToolbarButton.jsx";
import { shareText } from "@/toolbox/actions.js";
import ArticleTitleFilterButton from "./ArticleTitleFilterButton.jsx";
import FullTextAdaptButton from "./FullTextAdaptButton.jsx";
import { ArticleSpeechBar, ArticleSpeechButton } from "./ArticleSpeech.jsx";
import AISummary from "./AISummary.jsx";
import {
  ArrowLeft,
  ArrowRight,
} from "lucide-react";
import {
  ReadStateEmptyIcon as Circle,
  ReadStateIcon as CircleDot,
  FullTextIcon as FileText,
  ShareIcon as Share,
  StarIcon as Star,
  SaveIcon as CloudUpload,
  AISummaryIcon as Sparkles,
  MoreIcon as Ellipsis,
  TitleFilterIcon as Funnel,
  AdaptIcon as WandSparkles,
} from "@/components/ui/icons.jsx";
import MobileSheet from "@/components/ui/MobileSheet.jsx";
import {
  handleMarkStatus,
  handleMarkRead,
  handleToggleStar,
  handleToggleContent,
} from "@/handlers/articleHandlers.js";
import { Button, CloseButton, cn, Spinner, Tooltip } from "@heroui/react";
import { useNavigate } from "react-router";
import { useStore } from "@nanostores/react";
import { computed } from "nanostores";
import {
  activeArticle,
  filteredArticles,
  fullTextLoadingId,
} from "@/stores/articlesStore";
import Confetti from "@/components/ui/Confetti";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import minifluxAPI from "@/api/miniflux";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { hasIntegrations } from "@/stores/basicInfoStore.js";
import { effectivePerformanceMode, settingsState } from "@/stores/settingsStore.js";
import {
  aiSummaries, openArticleSummary, stopArticleSummary, summaryAccount,
} from "@/stores/aiStore.js";
import { summarizeArticleStream } from "@/api/openai.js";

const viewSettings = selectSettings(settingsState, ["aiApiKey", "floatingSidebar", "maxWidth"]);

// Memoised: the bar takes no props, and ArticleView re-renders several times
// while an article opens (load state, reading readiness), which re-rendered
// all fourteen toolbar buttons and their tooltips each time.
export default memo(ActionButtons);
function ActionButtons() {
  const windowClass = useWindowClass();
  const showClose = windowClass !== "expanded";
  const { t } = useTranslation();
  const navigate = useNavigate();
  const today = useStore(todayOrder);
  const backlog = useStore(backlogOrder);
  const order = today ?? backlog?.reading;
  const stored = useStore(filteredArticles);
  const $articles = order ?? stored;
  const $activeArticle = useStore(activeArticle);
  const buttonRef = useRef(null);
  const loadingArticleId = useStore(fullTextLoadingId);
  const fetchLoading = loadingArticleId != null && loadingArticleId === $activeArticle?.id;
  const fullTextLabel = fetchLoading ? t("articleView.stopWaitingForFullText") :
    t($activeArticle?.shownOriginal ? "articleView.showSummary" : "articleView.getFullText");
  const [saveLoading, setSaveLoading] = useState(false);
  const $hasIntegrations = useStore(hasIntegrations);
  const { aiApiKey, floatingSidebar, maxWidth } = useStore(viewSettings);
  const articleId = $activeArticle?.id;
  const summaryIndicator = useStore(useMemo(() => computed(aiSummaries, states => {
    const state = states[articleId];
    if (state?.loading) return "loading";
    return state?.summary && !state.interrupted ? "ready" : "idle";
  }), [articleId]));
  const account = useStore(summaryAccount);
  // Retire the overlay, not the request, when the reader changes source. The
  // token holds no article text and does not change on a read/star update.
  const summarySource = useMemo(() => ({ articleId, account }),
    [articleId, account, $activeArticle?.feedId, $activeArticle?.url, $activeArticle?.title, $activeArticle?.content]);
  const [summaryView, setSummaryView] = useState(null);
  const [summaryTipOpen, setSummaryTipOpen] = useState(false);
  const summaryOpen = summaryView === summarySource;
  const [moreOpen, setMoreOpen] = useState(false);
  const rootRef = useRef(null);
  // The title filter applies to the article's own feed.
  const hasTitleFilter = Boolean($activeArticle?.feedId);

  // Wait for the outgoing portal to detach, including reduced-motion
  // exits. Do not let a delayed press apply to a different article.
  const [moreGrid, setMoreGrid] = useState(null);
  const nextAction = useRef(null);
  const pressAfterSheet = (selector) => {
    nextAction.current = { selector, articleId };
    setMoreOpen(false);
  };
  useEffect(() => {
    const action = nextAction.current;
    if (!action || moreGrid || moreOpen) return;
    nextAction.current = null;
    if (articleId !== action.articleId) return;
    rootRef.current?.querySelector(`.reader-secondary ${action.selector}`)?.click();
  }, [moreGrid, moreOpen, articleId]);

  // Loading, tooltip and summary updates do not change the article order.
  const currentIndex = useMemo(() => $articles.findIndex(article => article.id === articleId),
    [$articles, articleId]);

  const previous = $articles[currentIndex - 1];
  const next = order && currentIndex < 0 ? undefined : $articles[currentIndex + 1];
  const handleClose = () => returnToList(navigate);
  const step = article => {
    if (backlog && (!backlog.current() || backlog !== backlogOrder.get())) return;
    return openListArticle(navigate, article, handleMarkRead);
  };
  const handlePrevious = () => step(previous);
  const handleNext = () => step(next);

  const handleShare = async () => {
    if (!$activeArticle) return;
    await shareText(`${$activeArticle.title}\n${$activeArticle.url}`);
  };

  const openAISummary = (regenerate = false) => {
    if (!$activeArticle || activeArticle.get() !== $activeArticle || account !== summaryAccount.get()) return;
    // A cache read can yield to a profile switch. Keep the original provider
    // and prompt; merely returning to a running job must not replace either.
    const configuration = settingsState.get();
    const opened = openArticleSummary($activeArticle, (article, callbacks) =>
      summarizeArticleStream(article, { ...callbacks, configuration }), { regenerate });
    if (opened) setSummaryView(summarySource);
    else if (opened === false) toast.info("另一版正文的摘要生成中，请稍后重试。");
  };

  // 处理保存到第三方服务
  const handleSaveToThirdParty = async () => {
    if (!$activeArticle) return;
    setSaveLoading(true);
    try {
      await minifluxAPI.saveToThirdParty($activeArticle.id);
      toast.success(t("common.success"));
    } catch (error) {
      console.error("保存到第三方服务失败:", error);
      if (error.code !== "ACCOUNT_CHANGED") toast.error(error.message || "保存失败，请重试。");
    } finally {
      setSaveLoading(false);
    }
  };

  return (
    <div
      ref={rootRef}
      className={cn(
        "action-buttons reader-topbar py-2 standalone:pt-safe-or-2.5 px-2 sticky top-0 z-50",
        floatingSidebar ? "" : "reader-topbar-card",
      )}
    >
      <div className="reader-topbar-row flex flex-nowrap items-center gap-0 overflow-hidden" style={{ maxWidth: `${maxWidth}ch` }}>
        {showClose && (
          <Tooltip
            content={t("common.close")}
            classNames={{ content: "shadow-custom!" }}
          >
            <CloseButton onPress={handleClose} className="nextflux-close-button shrink-0" aria-label={t("common.close")} />
            <Tooltip.Content showArrow>
              <Tooltip.Arrow />
              {t("common.close")}
            </Tooltip.Content>
          </Tooltip>
        )}
        <div className="reader-article-navigation hidden shrink-0 items-center gap-1 md:flex">
          <ReaderToolbarButton
            label={t("common.previous")}
            onPress={handlePrevious}
            isDisabled={!previous}
          >
            <ArrowLeft className="h-4 w-4 text-muted" />
          </ReaderToolbarButton>
          <ReaderToolbarButton
            label={t("common.next")}
            onPress={handleNext}
            isDisabled={!next}
          >
            <ArrowRight className="h-4 w-4 text-muted" />
          </ReaderToolbarButton>
        </div>
        <div className="nextflux-toolbar-groups ml-auto min-w-0 flex-1">
          {/* Lower-frequency actions: inline on wide screens; on phones these
              buttons are hidden and reached through the "More" sheet, which
              presses them so their own dialogs and notices keep working. */}
          <div className="reader-secondary nextflux-toolbar-group" aria-label="更多功能">
            <ReaderToolbarButton
              label={$activeArticle?.status === "read" ? t("common.unread") : t("common.read")}
              onPress={() => handleMarkStatus($activeArticle)}
            >
              {$activeArticle?.status === "unread" ? (
                <CircleDot className="size-4 text-muted" />
              ) : (
                <Circle className="size-4 text-muted" />
              )}
            </ReaderToolbarButton>
            <ArticleTitleFilterButton />
            <FullTextAdaptButton />
            <ReaderToolbarButton
              label={t("common.share")}
              onPress={handleShare}
            >
              <Share className="size-4 text-muted" />
            </ReaderToolbarButton>
            {$hasIntegrations && (
              <ReaderToolbarButton
                label={t("articleView.saveToThirdParty")}
                onPress={handleSaveToThirdParty}
                isPending={saveLoading}
              >
                {saveLoading ? (
                  <Spinner color="current" size="sm" />
                ) : (
                  <CloudUpload className="size-4 text-muted" />
                )}
              </ReaderToolbarButton>
            )}
          </div>
        </div>
      </div>
      {/* Reader dock: the six high-frequency actions. On phones it floats at
          the bottom with text labels; on wide screens it sits in this bar. */}
      <div className="reader-dock" role="toolbar" aria-label="文章操作">
        <div className="nextflux-toolbar-group nextflux-toolbar-group-native" aria-label="默认功能">
          <ReaderToolbarButton
            label={fullTextLabel}
            onPress={() => handleToggleContent($activeArticle)}
          >
            {fetchLoading ? (
              <Spinner color="current" size="sm" />
            ) : (
              <FileText
                className={cn(
                  "size-4",
                  $activeArticle?.shownOriginal ? "text-accent" : "text-muted",
                )}
              />
            )}
          </ReaderToolbarButton>

          <ReaderToolbarButton
            label={$activeArticle?.starred === 1 ? t("common.unstar") : t("common.star")}
            ref={buttonRef}
            onPress={() => {
              if ($activeArticle?.starred === 0 && !effectivePerformanceMode.get()) Confetti(buttonRef);
              handleToggleStar($activeArticle);
            }}
          >
            <Star className={`size-4 ${$activeArticle?.starred === 1 ? "fill-current text-accent" : "text-muted"}`} />
          </ReaderToolbarButton>
        </div>

        <div className="nextflux-toolbar-group nextflux-toolbar-group-ai" aria-label="AI 功能">
          {aiApiKey && (
            <Tooltip
              delay={0}
              isOpen={summaryTipOpen && !summaryOpen}
              onOpenChange={next => setSummaryTipOpen(next && document.documentElement.dataset.nfInput !== "touch")}
            >
              <Button
                className="nextflux-toolbar-button"
                onPress={() => openAISummary()}
                variant="ghost"
                isIconOnly
                size="sm"
                aria-label="AI 摘要"
                aria-haspopup="dialog"
                aria-expanded={summaryOpen}
              >
                {summaryIndicator === "loading" ? (
                  <Spinner color="current" size="sm" />
                ) : (
                  <Sparkles
                    className={`size-4 ${summaryIndicator === "ready" ? "text-accent" : "text-muted"}`}
                  />
                )}
              </Button>
              <Tooltip.Content showArrow>
                <Tooltip.Arrow />
                {t("articleView.aiSummarize")}
              </Tooltip.Content>
            </Tooltip>
          )}
          <ArticleSpeechButton article={$activeArticle} />
        </div>

        <div className="nextflux-toolbar-group nextflux-toolbar-group-system" aria-label="系统功能">
          <Button
            className="nextflux-toolbar-button reader-more-button"
            aria-label="更多"
            aria-haspopup="dialog"
            variant="ghost"
            isIconOnly
            size="sm"
            onPress={() => { nextAction.current = null; setMoreOpen(true); }}
          >
            <Ellipsis className="size-4 text-muted" />
          </Button>
        </div>
      </div>

      <div className="reader-speech-slot">
        {!summaryOpen && <ArticleSpeechBar article={$activeArticle} />}
      </div>
      {/* A dismissed summary must release its glass layer and hit targets even
          when the WebView suspends CSS animations. */}
      {summaryOpen && <AISummary
        article={$activeArticle}
        onClose={() => setSummaryView(null)}
        onGenerate={() => openAISummary(true)}
        onStop={() => stopArticleSummary(articleId)}
      />}
      <MobileSheet
        open={moreOpen}
        onOpenChange={setMoreOpen}
        title="这篇文章"
        closeLabel={t("common.close")}
        hideHeader
      >
        <div className="reader-more-grid" ref={setMoreGrid}>
          <MoreItem
            label={$activeArticle?.status === "read" ? t("common.unread") : t("common.read")}
            icon={$activeArticle?.status === "unread" ? <CircleDot /> : <Circle />}
            tone="accent"
            onPress={() => { handleMarkStatus($activeArticle); setMoreOpen(false); }}
          />
          {hasTitleFilter && (
            <MoreItem label="标题过滤" icon={<Funnel />} tone="warning" onPress={() => pressAfterSheet(".nf-title-filter-trigger")} />
          )}
          <MoreItem label="全文适配" icon={<WandSparkles />} tone="purple" onPress={() => pressAfterSheet('[aria-label="全文适配"]')} />
          {$hasIntegrations && (
            <MoreItem
              label={t("articleView.saveToThirdParty")}
              icon={saveLoading ? <Spinner color="current" size="sm" /> : <CloudUpload />}
              tone="success"
              onPress={() => { handleSaveToThirdParty(); setMoreOpen(false); }}
            />
          )}
          <MoreItem
            label={t("common.share")}
            icon={<Share />}
            tone="neutral"
            onPress={() => { handleShare(); setMoreOpen(false); }}
          />
          <MoreItem
            label={t("common.previous")}
            icon={<ArrowLeft />}
            isDisabled={!previous}
            onPress={() => { setMoreOpen(false); handlePrevious(); }}
          />
          <MoreItem
            label={t("common.next")}
            icon={<ArrowRight />}
            isDisabled={!next}
            onPress={() => { setMoreOpen(false); handleNext(); }}
          />
        </div>
      </MobileSheet>
    </div>
  );
}

function MoreItem({ label, icon, onPress, isDisabled = false, tone = "neutral" }) {
  return (
    <Button
      variant="ghost"
      className="reader-more-item"
      aria-label={label}
      onPress={onPress}
      isDisabled={isDisabled}
    >
      <span className="reader-more-icon nf-tile" data-tone={tone} aria-hidden="true">{icon}</span>
      <span className="reader-more-label">{label}</span>
    </Button>
  );
}
