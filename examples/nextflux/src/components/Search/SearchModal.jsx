import { selectSettings } from "@/lib/selectSettings.mjs";
import { useEffect, useRef, useState } from "react";
import { useStore } from "@nanostores/react";
import { Separator, InputGroup, Kbd, Modal, Tabs, Button } from "@heroui/react";
import { X } from "lucide-react";
import {
  SearchIcon as SearchIcon,
} from "@/components/ui/icons.jsx";
import {
  feedSearchResults,
  searchFeeds,
  searching,
  searchResults,
} from "@/stores/searchStore";
import { searchDialogOpen } from "@/stores/modalStore.js";
import SearchResults from "./SearchResults";
import { useLocation, useNavigate } from "react-router";
import { settingsState } from "@/stores/settingsStore";
import { useTranslation } from "react-i18next";
import { filter } from "@/stores/articlesStore.js";
import { handleMarkStatus } from "@/handlers/articleHandlers";
import { searchArticlePages } from "@/db/storage.js";
import { parseHashRoute } from "@/lib/hashRoute.mjs";
import MobileSheet from "@/components/ui/MobileSheet.jsx";

const viewSettings = selectSettings(settingsState, ["showHiddenFeeds", "sortField"]);

export default function SearchModal() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const isOpen = useStore(searchDialogOpen);
  const chooseSheet = () => window.matchMedia("(pointer: coarse), (max-width: 767px)").matches;
  const [sheet, setSheet] = useState(chooseSheet);
  const [wasOpen, setWasOpen] = useState(isOpen);
  if (wasOpen !== isOpen) {
    setWasOpen(isOpen);
    if (isOpen) setSheet(chooseSheet());
  }

  const $searchResults = useStore(searchResults);
  const $feedSearchResults = useStore(feedSearchResults);
  const { showHiddenFeeds, sortField } = useStore(viewSettings);
  const [keyword, setKeyword] = useState("");
  const [searchType, setSearchType] = useState("articles");
  const [isComposing, setIsComposing] = useState(false);
  const inputRef = useRef(null);

  const location = useLocation();
  const pendingReturn = useRef(null);
  const [restore, setRestore] = useState(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const nextPage = useRef(null);

  // Only restore after leaving the exact reader opened by this search.
  // Keep the query in memory, out of the URL and persistent preferences.
  useEffect(() => {
    const saved = pendingReturn.current;
    if (!saved) return;
    if (location.pathname === saved.reader && location.state?.fromSearch) return;
    pendingReturn.current = null;
    if (!searchDialogOpen.get() && location.pathname === saved.list) {
      setKeyword(saved.keyword);
      setRestore(saved);
      searchDialogOpen.set(true);
    }
  }, [location]);

  useEffect(() => {
    if (isOpen) {
      pendingReturn.current = null;
    } else {
      setIsComposing(false);
      setKeyword("");
      setSearchType("articles");
      setRestore(null);
    }
  }, [isOpen]);

  useEffect(() => {
    setFailed(false);
    if (searchResults.get().length) searchResults.set([]);
    if (feedSearchResults.get().length) feedSearchResults.set([]);
    if (!isOpen || !keyword || isComposing) {
      searching.set(false);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const pages = searchType === "articles"
      ? searchArticlePages(keyword, showHiddenFeeds, sortField, signal) : null;
    let loading = false;
    const load = async () => {
      if (loading || signal.aborted) return;
      loading = true;
      try {
        if (pages) {
          const rows = [...searchResults.get()];
          do {
            const { value } = await pages.next();
            if (signal.aborted) return;
            if (value) rows.push(...value.items);
            if (!value?.hasMore) {
              nextPage.current = null;
              await pages.return();
              break;
            }
          } while (restore && rows.length <= restore.index);
          if (!signal.aborted) searchResults.set(rows);
        } else {
          const results = await searchFeeds(keyword);
          if (!signal.aborted) feedSearchResults.set(results);
        }
      } catch {
        if (!signal.aborted) {
          nextPage.current = null;
          setFailed(true);
        }
      } finally {
        loading = false;
        if (!signal.aborted) searching.set(false);
      }
    };
    searching.set(true);
    nextPage.current = pages ? load : null;
    const timer = setTimeout(load, 60);
    return () => {
      clearTimeout(timer);
      controller.abort();
      nextPage.current = null;
      pages?.return().catch(() => {});
    };
  }, [isOpen, keyword, searchType, showHiddenFeeds, sortField, isComposing, restore, retry]);

  const handleSelect = (item) => {
    if (searchType === "articles") {
      const base = parseHashRoute(window.location.hash).basePath;
      const reader = `${base}/article/${item.id}`;
      pendingReturn.current = {
        list: base || "/", reader, keyword, id: item.id,
        index: $searchResults.indexOf(item),
      };
      navigate(reader, { state: { fromSearch: true } });
      if (item.status !== "read") handleMarkStatus(item);
    } else {
      filter.set("all");
      navigate(`/feed/${item.id}`);
    }
    searchDialogOpen.set(false);
  };

  const input = (
    <InputGroup className="ds-search-field search-field-group min-h-12 shadow-none ring-0 ring-transparent">
      <InputGroup.Prefix>
        <SearchIcon className="size-5 text-muted" />
      </InputGroup.Prefix>
      <InputGroup.Input
        ref={inputRef}
        aria-label={t("common.search")}
        autoFocus
        className="text-[length:var(--ds-text-body)] bg-transparent"
        placeholder={searchType === "articles"
          ? t("search.searchArticlesPlaceholder")
          : t("search.searchFeedsPlaceholder")}
        value={keyword}
        onChange={(event) => { setRestore(null); setKeyword(event.target.value); }}
        onCompositionStart={() => setIsComposing(true)}
        onCompositionEnd={() => setIsComposing(false)}
      />
    </InputGroup>
  );

  const results = (
    <SearchResults
      results={searchType === "articles" ? $searchResults : $feedSearchResults}
      keyword={keyword}
      failed={failed}
      restoreId={restore?.id}
      onRetry={() => {
        // A failed iterator is closed. Reopen and replay up to the failed page.
        if ($searchResults.length) setRestore({ index: $searchResults.length, id: $searchResults.at(-1).id });
        setRetry(value => value + 1);
      }}
      onSelect={handleSelect}
      onEndReached={() => nextPage.current?.()}
      type={searchType}
      isComposing={isComposing}
    />
  );

  const tabs = (
    <Tabs
      selectedKey={searchType}
      onSelectionChange={(key) => {
        setRestore(null);
        setSearchType(key);
        inputRef.current?.focus();
      }}
    >
      <Tabs.ListContainer>
        <Tabs.List
          aria-label="searchType"
          className="ds-segmented search-scope w-full gap-0 *:min-h-[44px] *:h-auto *:flex-1 *:text-sm *:font-medium"
        >
          <Tabs.Tab id="articles">
            {t("common.article")}
            <Tabs.Indicator />
          </Tabs.Tab>
          <Tabs.Tab id="feeds">
            {t("common.feed")}
            <Tabs.Indicator />
          </Tabs.Tab>
        </Tabs.List>
      </Tabs.ListContainer>
    </Tabs>
  );

  if (sheet) {
    return (
      <MobileSheet
        open={isOpen}
        onOpenChange={(open) => searchDialogOpen.set(open)}
        title={t("common.search", { defaultValue: "搜索" })}
        closeLabel={t("common.close")}
        dialogClassName="nf-search-sheet h-[82dvh] max-w-[700px]"
        headerEnd={
          <Button isIconOnly size="sm" variant="tertiary" className="size-11 min-w-11"
            aria-label={t("common.close")} onPress={() => searchDialogOpen.set(false)}>
            <X className="size-5" />
          </Button>
        }
        bodyClassName="overflow-hidden flex flex-col"
      >
        <div className="nf-search-fields px-4 pb-3 shrink-0 flex flex-col gap-3">{input}{tabs}</div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{results}</div>
      </MobileSheet>
    );
  }

  return (
    <Modal>
      <Button className="hidden" />
      <Modal.Backdrop
        className="nextflux-modal-backdrop"
        isOpen={isOpen}
        onOpenChange={(open) => searchDialogOpen.set(open)}
        variant="transparent"
      >
        <Modal.Container scroll="inside" size="lg">
          <Modal.Dialog className="nextflux-modal-surface w-[700px] max-w-[90vw] h-[500px] p-0" aria-label={t("common.search")}>
            <Modal.Header className="p-4 pb-3 pe-16">{input}</Modal.Header>
            <Modal.CloseTrigger className="nextflux-close-button" aria-label={t("common.close")} />
            <Modal.Body className="nextflux-modal-body p-0 m-0">{results}</Modal.Body>
            <Modal.Footer className="p-0 m-0">
              <div className="w-full px-4 py-3 flex items-center justify-between gap-3 [&_.search-scope]:w-56">
                {tabs}
                <div className="hidden md:flex items-center gap-1 px-1">
                  <Kbd><Kbd.Abbr keyValue="up" /></Kbd>
                  <Kbd><Kbd.Abbr keyValue="down" /></Kbd>
                  <span className="text-xs text-muted font-semibold">{t("search.toggleItem")}</span>
                  <Separator orientation="vertical" className="h-5 mx-1" />
                  <Kbd><Kbd.Abbr keyValue="enter" /></Kbd>
                  <span className="text-xs text-muted font-semibold">{t("search.open")}</span>
                </div>
              </div>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}
