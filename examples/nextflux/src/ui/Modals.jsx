import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "@nanostores/react";
import {
  Bell,
  Clipboard,
  FileUp,
  FolderPlus,
  LogOut,
  Play,
  RefreshCw,
  Rss,
  Server,
  Settings,
  Trash2,
  User,
  Wand2,
} from "lucide-react";
import { toast } from "sonner";
import minifluxAPI from "@/api/miniflux.js";
import { deleteFeedWithArticles } from "@/db/storage.js";
import { authState, logout } from "@/stores/authStore.js";
import { categories, feeds, loadFeeds } from "@/stores/feedsStore.js";
import { settingsState, updateSettings, feedAutoFullTextEnabled, normalizeFeedAutoFullText } from "@/stores/settingsStore.js";
import {
  createCachedCategory,
  forceSync,
  isSyncing,
  lastSync,
  refreshSingleFeed,
  removeCachedCategory,
  removeCachedFeed,
  renameCachedCategory,
} from "@/stores/syncStore.js";
import { backgroundSyncHealth } from "@/toolbox/background.js";
import {
  feedNotificationsAvailable,
  restoreFeedNotifications,
  setFeedNotification,
  watchedFeeds,
} from "@/toolbox/feed-notifications.js";
import { createTitleFilterApi } from "@/toolbox/title-filter/title-filter-api.mjs";
import {
  existingServerRules,
  inspectFeed,
  saveTitleKeywords,
} from "@/toolbox/title-filter/title-filter-rules.mjs";
import { fetchSourceSnapshot } from "@/toolbox/fulltext-adapter/fulltext-source.mjs";
import { suggestScraperRule } from "@/toolbox/fulltext-adapter/fulltext-ai.mjs";
import { applyScraperRule, testScraperRule } from "@/toolbox/fulltext-adapter/fulltext-server.mjs";
import { replayRollbacks, rollbackJournal } from "@/toolbox/fulltext-adapter/rollbacks.js";
import { SERVER_URL } from "@/toolbox/server.mjs";
import { FeedDot, OptionPicker, Sheet, SwitchRow } from "./shared.jsx";

function payloadOf(modal) {
  if (!modal) return null;
  if (modal.data !== undefined) return modal.data;
  if (modal.payload !== undefined) return modal.payload;
  return modal;
}

function resolveFeed(modal, allFeeds) {
  const data = payloadOf(modal);
  if (modal?.feed) return modal.feed;
  if (data && typeof data === "object" && data.id != null && !data.feedId) {
    return allFeeds.find((f) => Number(f.id) === Number(data.id)) || data;
  }
  const id = modal?.feedId ?? data?.feedId ?? (typeof data === "number" || typeof data === "string" ? data : null);
  if (id != null) return allFeeds.find((f) => Number(f.id) === Number(id)) || { id: Number(id) };
  return null;
}

function resolveCategory(modal, allCats) {
  const data = payloadOf(modal);
  if (modal?.category) return modal.category;
  if (data && typeof data === "object" && data.id != null) {
    return allCats.find((c) => Number(c.id) === Number(data.id)) || data;
  }
  const id = modal?.categoryId ?? data?.categoryId ?? (typeof data === "number" || typeof data === "string" ? data : null);
  if (id != null) return allCats.find((c) => Number(c.id) === Number(id)) || { id: Number(id), title: "" };
  return null;
}

function resolveArticle(modal) {
  const data = payloadOf(modal);
  if (modal?.article) return modal.article;
  if (data && typeof data === "object" && data.feedId != null) return data;
  return null;
}

function AddFeedModal({ onClose }) {
  const allCats = useStore(categories);
  const [mode, setMode] = useState("url");
  const [url, setUrl] = useState("");
  const [categoryId, setCategoryId] = useState(() => String(allCats[0]?.id ?? ""));
  const [crawler, setCrawler] = useState(false);
  const [hideGlobally, setHideGlobally] = useState(false);
  const [busy, setBusy] = useState(false);
  const [newCategoryOpen, setNewCategoryOpen] = useState(false);
  const [newCategoryTitle, setNewCategoryTitle] = useState("");
  const [categoryBusy, setCategoryBusy] = useState(false);
  const [discovered, setDiscovered] = useState([]);
  const [discovering, setDiscovering] = useState(false);
  const fileInputRef = useRef(null);

  const handleDiscover = async () => {
    const trimmed = url.trim();
    if (!trimmed) {
      toast.error("请输入网址");
      return;
    }
    setDiscovering(true);
    try {
      const found = await minifluxAPI.discoverFeeds(trimmed);
      const list = (Array.isArray(found) ? found : found?.feeds || [])
        .map((item) => ({
          title: item.title || item.feed_url || item.url || "",
          feedUrl: item.feed_url || item.url || "",
        }))
        .filter((item) => item.feedUrl);
      setDiscovered(list);
      if (!list.length) toast.info("未发现订阅源");
    } catch (err) {
      toast.error(err?.response?.data?.error_message || err?.message || "查找订阅源失败");
    } finally {
      setDiscovering(false);
    }
  };

  useEffect(() => {
    if (!categoryId && allCats[0]?.id != null) {
      setCategoryId(String(allCats[0].id));
    }
  }, [allCats, categoryId]);

  const handlePaste = async () => {
    try {
      const tbClip = window.ToolBox?.clipboard?.readText;
      const text = typeof tbClip === "function"
        ? await tbClip()
        : await navigator.clipboard?.readText?.();
      if (text) setUrl(String(text).trim());
      else toast.info("剪贴板为空");
    } catch {
      toast.error("无法读取剪贴板，请手动粘贴");
    }
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    const trimmed = url.trim();
    if (!trimmed) {
      toast.error("请输入订阅源地址");
      return;
    }
    setBusy(true);
    try {
      const created = await minifluxAPI.createFeed(
        trimmed,
        categoryId ? Number(categoryId) : undefined,
        { crawler, hide_globally: hideGlobally },
      );
      if (created?.feed_id) {
        await refreshSingleFeed(created.feed_id).catch(() => {});
      }
      await loadFeeds();
      toast.success("已添加订阅");
      onClose?.();
    } catch (err) {
      toast.error(err?.response?.data?.error_message || err?.message || "添加订阅失败");
    } finally {
      setBusy(false);
    }
  };

  const importOpmlContent = async (xml) => {
    if (!xml || !String(xml).trim()) {
      toast.error("OPML 文件内容为空");
      return;
    }
    setBusy(true);
    try {
      await minifluxAPI.importOPML(xml);
      await forceSync().catch(() => {});
      await loadFeeds();
      toast.success("OPML 导入成功");
      onClose?.();
    } catch (err) {
      toast.error(err?.response?.data?.error_message || err?.message || "导入 OPML 失败");
    } finally {
      setBusy(false);
    }
  };

  const handlePickOpml = async () => {
    const files = window.ToolBox?.files;
    if (typeof files?.open === "function") {
      try {
        const file = await files.open(["application/xml", "text/xml", "text/x-opml", "application/octet-stream"]);
        if (!file) return;
        let text = "";
        if (typeof file === "string") {
          text = file;
        } else if (typeof file.token === "string" && typeof files.read === "function") {
          const bytes = await files.read(file.token);
          if (typeof bytes === "string") text = bytes;
          else if (bytes instanceof ArrayBuffer) text = new TextDecoder().decode(new Uint8Array(bytes));
          else if (ArrayBuffer.isView(bytes)) text = new TextDecoder().decode(bytes);
          else if (bytes instanceof Uint8Array) text = new TextDecoder().decode(bytes);
        } else if (typeof file.text === "function") {
          text = await file.text();
        } else if (file.data instanceof Uint8Array) {
          text = new TextDecoder().decode(file.data);
        }
        await importOpmlContent(text);
        return;
      } catch (err) {
        if (err?.code === "CANCELLED") return;
        toast.error(err?.message || "打开文件失败");
        return;
      }
    }
    fileInputRef.current?.click?.();
  };

  const handleCreateCategory = async () => {
    const title = newCategoryTitle.trim();
    if (!title) {
      toast.error("请输入分类名称");
      return;
    }
    setCategoryBusy(true);
    try {
      const created = await createCachedCategory(title);
      if (created?.id != null) setCategoryId(String(created.id));
      await loadFeeds();
      setNewCategoryOpen(false);
      setNewCategoryTitle("");
      toast.success(`已新增分类「${created?.title || title}」`);
    } catch (err) {
      toast.error(err?.response?.data?.error_message || err?.message || "新增分类失败");
    } finally {
      setCategoryBusy(false);
    }
  };

  return (
    <Sheet open onClose={onClose} title="新增订阅">
      <div className="v2Seg">
        <button type="button" className={mode === "url" ? "on" : ""} onClick={() => setMode("url")}>
          订阅地址
        </button>
        <button type="button" className={mode === "opml" ? "on" : ""} onClick={() => setMode("opml")}>
          导入 OPML
        </button>
      </div>

      {mode === "url" ? (
        <form onSubmit={handleCreate} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="v2Group">
            <div className="v2Field">
              <label>订阅源链接</label>
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <input
                  type="url"
                  inputMode="url"
                  autoCapitalize="none"
                  value={url}
                  placeholder="https://example.com/feed.xml"
                  onChange={(e) => { setUrl(e.target.value); setDiscovered([]); }}
                />
                <button
                  type="button"
                  className="v2Chip"
                  style={{ display: "inline-flex", alignItems: "center", gap: 4, flex: "none" }}
                  onClick={handlePaste}
                >
                  <Clipboard size={14} />
                  粘贴
                </button>
              </div>
            </div>
            <button type="button" className="v2Row" disabled={discovering} onClick={handleDiscover}>
              <Rss size={18} />
              <span>{discovering ? "查找中…" : "查找该网址的订阅源"}</span>
            </button>
            {discovered.length > 0 && (
              <div className="v2Group">
                {discovered.map((item) => (
                  <button
                    key={item.feedUrl}
                    type="button"
                    className="v2Row"
                    onClick={() => setUrl(item.feedUrl)}
                  >
                    <Rss size={18} />
                    <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {item.title || item.feedUrl}
                    </span>
                  </button>
                ))}
              </div>
            )}
            <OptionPicker
              label="所属分类"
              ariaLabel="所属分类"
              value={categoryId}
              options={allCats.map((cat) => ({ value: String(cat.id), label: cat.title }))}
              fallbackLabel="暂无分类"
              disabled={allCats.length === 0}
              onSelect={(val) => setCategoryId(val)}
              triggerClassName="feedCategoryPickerRow"
            />
            <div className="v2Field" style={{ paddingTop: 4 }}>
              <button
                type="button"
                className="v2Chip"
                style={{ alignSelf: "flex-start" }}
                onClick={() => setNewCategoryOpen((open) => !open)}
              >
                {newCategoryOpen ? "收起新建分类" : "新建分类"}
              </button>
            </div>
            {newCategoryOpen && (
              <div className="v2Field">
                <label>新分类名称</label>
                <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <input
                    type="text"
                    value={newCategoryTitle}
                    placeholder="例如：科技与产品"
                    onChange={(e) => setNewCategoryTitle(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleCreateCategory();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="v2Chip on"
                    style={{ flex: "none" }}
                    disabled={categoryBusy}
                    onClick={() => void handleCreateCategory()}
                  >
                    {categoryBusy ? "创建中…" : "创建"}
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="v2Group">
            <SwitchRow label="抓取原始内容" checked={crawler} onChange={setCrawler} />
            <SwitchRow label="在全局列表中隐藏" checked={hideGlobally} onChange={setHideGlobally} />
          </div>

          <button type="submit" className="v2PrimaryBtn" disabled={busy}>
            {busy ? "添加中…" : "添加到订阅"}
          </button>
        </form>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="v2Preview">
            <h3 style={{ fontSize: 15.5 }}>批量导入 OPML 订阅</h3>
            <p style={{ fontSize: 13.5 }}>从本地选择 .opml 或 .xml 文件，将自动导入 Miniflux 并同步文章。</p>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept=".opml,.xml,text/xml,application/xml"
            style={{ display: "none" }}
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              await importOpmlContent(await file.text());
            }}
          />
          <button
            type="button"
            className="v2PrimaryBtn"
            style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 8 }}
            disabled={busy}
            onClick={handlePickOpml}
          >
            <FileUp size={18} />
            {busy ? "导入中…" : "选择 OPML 文件"}
          </button>
        </div>
      )}
    </Sheet>
  );
}

function AddMenuModal({ onClose, nav }) {
  return (
    <Sheet open onClose={onClose} title="添加">
      <div className="v2Group">
        <button
          type="button"
          className="v2Row"
          onClick={() => nav?.openModal?.("addFeed")}
        >
          <Rss size={18} style={{ color: "var(--accent)", flex: "none" }} />
          <span>新增订阅</span>
        </button>
        <button
          type="button"
          className="v2Row"
          onClick={() => nav?.openModal?.("addCategory")}
        >
          <FolderPlus size={18} style={{ color: "var(--accent)", flex: "none" }} />
          <span>新增分类</span>
        </button>
      </div>
    </Sheet>
  );
}

function EditFeedModal({ modal, onClose, nav }) {
  const allFeeds = useStore(feeds);
  const allCats = useStore(categories);
  const feed = resolveFeed(modal, allFeeds);

  const [title, setTitle] = useState(feed?.title || "");
  const [categoryId, setCategoryId] = useState(String(feed?.categoryId ?? allCats[0]?.id ?? ""));
  const [crawler, setCrawler] = useState(Boolean(feed?.crawler));
  const [hideGlobally, setHideGlobally] = useState(Boolean(feed?.hide_globally));
  const [autoFull, setAutoFull] = useState(() => feedAutoFullTextEnabled(settingsState.get(), feed?.id));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!feed) return;
    setTitle(feed.title || "");
    setCategoryId(String(feed.categoryId ?? allCats[0]?.id ?? ""));
    setCrawler(Boolean(feed.crawler));
    setHideGlobally(Boolean(feed.hide_globally));
    setAutoFull(feedAutoFullTextEnabled(settingsState.get(), feed.id));
  }, [feed?.id]);

  if (!feed) {
    return (
      <Sheet open onClose={onClose} title="编辑订阅">
        <p style={{ color: "var(--muted)", margin: 0 }}>未找到该订阅源。</p>
      </Sheet>
    );
  }

  const handleSave = async (e) => {
    e.preventDefault();
    if (!title.trim()) {
      toast.error("请输入订阅标题");
      return;
    }
    setBusy(true);
    try {
      await minifluxAPI.updateFeed(feed.id, {
        title: title.trim(),
        category_id: categoryId ? Number(categoryId) : undefined,
        crawler,
        hide_globally: hideGlobally,
      });
      const nextAutoFull = { ...normalizeFeedAutoFullText(settingsState.get().feedAutoFullText) };
      if (autoFull) nextAutoFull[feed.id] = true;
      else delete nextAutoFull[feed.id];
      await updateSettings({ feedAutoFullText: nextAutoFull });
      await refreshSingleFeed(feed.id).catch(() => {});
      await loadFeeds();
      toast.success("订阅已更新");
      onClose?.();
    } catch (err) {
      toast.error(err?.response?.data?.error_message || err?.message || "更新订阅失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open onClose={onClose} title="编辑订阅">
      <form onSubmit={handleSave} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div className="v2Group">
          <div className="v2Field">
            <label>订阅标题</label>
            <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <OptionPicker
            label="分类"
            ariaLabel="分类"
            value={categoryId}
            options={allCats.map((cat) => ({ value: String(cat.id), label: cat.title }))}
            fallbackLabel="暂无分类"
            disabled={allCats.length === 0}
            onSelect={(val) => setCategoryId(val)}
            triggerClassName="editFeedCategoryPickerRow"
          />
        </div>

        <div className="v2Group">
          <SwitchRow label="抓取原始内容" checked={crawler} onChange={setCrawler} />
          <SwitchRow label="进入自动全文" checked={autoFull} onChange={setAutoFull} />
          <SwitchRow label="在全局列表中隐藏" checked={hideGlobally} onChange={setHideGlobally} />
        </div>

        <button type="submit" className="v2PrimaryBtn" disabled={busy}>
          {busy ? "保存中…" : "保存更改"}
        </button>

        <div className="v2Group">
          <button
            type="button"
            className="v2Row danger"
            onClick={() => nav?.openModal?.("unsubscribe", feed)}
          >
            <Trash2 size={17} />
            <span>取消订阅</span>
          </button>
        </div>
      </form>
    </Sheet>
  );
}

function UnsubscribeModal({ modal, onClose, nav }) {
  const allFeeds = useStore(feeds);
  const feed = resolveFeed(modal, allFeeds);
  const [busy, setBusy] = useState(false);

  if (!feed) {
    return (
      <Sheet open onClose={onClose} title="取消订阅">
        <p style={{ color: "var(--muted)", margin: 0 }}>未找到该订阅源。</p>
      </Sheet>
    );
  }

  const handleConfirm = async () => {
    setBusy(true);
    try {
      try {
        await removeCachedFeed(feed.id);
      } catch {
        await minifluxAPI.deleteFeed(feed.id);
        await deleteFeedWithArticles(feed.id).catch(() => {});
      }
      await loadFeeds();
      onClose?.();
      nav?.goToday?.();
      // The route change dismisses toasts, so announce after it commits.
      setTimeout(() => toast.success(`已取消订阅「${feed.title || feed.id}」`), 80);
    } catch (err) {
      toast.error(err?.response?.data?.error_message || err?.message || "取消订阅失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open onClose={onClose} title="取消订阅">
      <div className="v2Preview">
        <h3 style={{ fontSize: 16 }}>确认取消订阅「{feed.title || "此订阅"}」？</h3>
        <p style={{ fontSize: 13.5 }}>将从 Miniflux 删除该订阅源，并清理其本地缓存文章。</p>
      </div>
      <div style={{ display: "flex", gap: 8 }}>
        <button type="button" className="v2Chip" style={{ flex: 1, height: "var(--touch-target)" }} onClick={onClose}>
          取消
        </button>
        <button
          type="button"
          className="v2PrimaryBtn v2DangerBtn"
          style={{ flex: 1, height: "var(--touch-target)" }}
          disabled={busy}
          onClick={handleConfirm}
        >
          {busy ? "删除中…" : "确认取消订阅"}
        </button>
      </div>
    </Sheet>
  );
}

function DeleteCategoryModal({ modal, onClose, nav }) {
  const allCats = useStore(categories);
  const allFeeds = useStore(feeds);
  const category = resolveCategory(modal, allCats);
  const [busy, setBusy] = useState(false);

  if (!category) {
    return (
      <Sheet open onClose={onClose} title="删除分类">
        <p style={{ color: "var(--muted)", margin: 0 }}>未找到该分类。</p>
      </Sheet>
    );
  }

  const feedCount = allFeeds.filter((feed) => Number(feed.categoryId ?? feed.category_id) === Number(category.id)).length;
  const isLast = allCats.length <= 1;

  const handleConfirm = async () => {
    setBusy(true);
    try {
      await removeCachedCategory(category.id);
      await loadFeeds();
      onClose?.();
      nav?.goToday?.();
      setTimeout(() => toast.success(`已删除分类「${category.title}」`), 80);
    } catch (err) {
      toast.error(err?.response?.data?.error_message || err?.message || "删除分类失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open onClose={onClose} title="删除分类">
      <div className="v2Preview">
        <h3 style={{ fontSize: 16 }}>确认删除分类「{category.title}」？</h3>
        <p style={{ fontSize: 13.5 }}>
          将从 Miniflux 删除该分类，并级联删除其下 {feedCount} 个订阅源及全部缓存文章，操作不可恢复。
          {isLast ? "这是最后一个分类，删除后请先新建分类才能添加订阅。" : ""}
        </p>
      </div>
      <div style={{ display: "flex", gap: 8 }}>
        <button type="button" className="v2Chip" style={{ flex: 1, height: "var(--touch-target)" }} onClick={onClose}>
          取消
        </button>
        <button
          type="button"
          className="v2PrimaryBtn v2DangerBtn"
          style={{ flex: 1, height: "var(--touch-target)" }}
          disabled={busy}
          onClick={handleConfirm}
        >
          {busy ? "删除中…" : "确认删除"}
        </button>
      </div>
    </Sheet>
  );
}

function CategoryModal({ modal, onClose }) {
  const allCats = useStore(categories);
  const isRename = modal?.name === "renameCategory";
  const category = isRename ? resolveCategory(modal, allCats) : null;
  const [title, setTitle] = useState(category?.title || "");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setTitle(isRename ? category?.title || "" : "");
  }, [isRename, category?.id, category?.title]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) {
      toast.error("请输入分类名称");
      return;
    }
    setBusy(true);
    try {
      if (isRename && category?.id != null) {
        await renameCachedCategory(category.id, trimmed);
        toast.success("分类已重命名");
      } else {
        await createCachedCategory(trimmed);
        toast.success("已新增分类");
      }
      await loadFeeds();
      onClose?.();
    } catch (err) {
      toast.error(err?.response?.data?.error_message || err?.message || "保存分类失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open onClose={onClose} title={isRename ? "重命名分类" : "新增分类"}>
      <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div className="v2Group">
          <div className="v2Field">
            <label>分类名称</label>
            <input
              type="text"
              autoFocus
              value={title}
              placeholder="例如：科技与产品"
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>
        </div>
        <button type="submit" className="v2PrimaryBtn" disabled={busy}>
          {busy ? "保存中…" : "保存"}
        </button>
      </form>
    </Sheet>
  );
}

function TitleFilterModal({ modal, onClose }) {
  const allFeeds = useStore(feeds);
  const auth = useStore(authState);
  const article = resolveArticle(modal);
  const feed = resolveFeed(modal, allFeeds);
  const feedId = article?.feedId ?? feed?.id;

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [text, setText] = useState("");
  const [baselineLine, setBaselineLine] = useState(null);
  const [serverRules, setServerRules] = useState([]);
  const [error, setError] = useState("");
  const mountedRef = useRef(true);

  const apiRef = useRef(null);

  const loadRules = async () => {
    if (!feedId) {
      setError("未指定订阅源");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      let api;
      if (window.ToolBox?.network?.request && auth?.userId) {
        api = createTitleFilterApi({
          feedId,
          authState,
          auth,
          serverUrl: auth.serverUrl || SERVER_URL,
          isCurrent: () => mountedRef.current,
        });
      } else {
        api = {
          read: () => minifluxAPI.getFeed(feedId),
          write: (patch) => minifluxAPI.updateFeed(feedId, patch),
        };
      }
      apiRef.current = api;
      const latest = await api.read();
      if (!mountedRef.current) return;
      const inspected = inspectFeed(latest, feedId);
      setText(inspected.words.join("\n"));
      setBaselineLine(inspected.line);
      setServerRules(existingServerRules(latest));
    } catch (err) {
      if (mountedRef.current) setError(err?.message || "读取过滤规则失败");
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    void loadRules();
    return () => {
      mountedRef.current = false;
    };
  }, [feedId]);

  const handleSave = async () => {
    if (!apiRef.current || !feedId) return;
    setSaving(true);
    setError("");
    try {
      const result = await saveTitleKeywords({
        feedId,
        text,
        baselineLine,
        api: apiRef.current,
        check: () => mountedRef.current,
      });
      await refreshSingleFeed(feedId).catch(() => {});
      toast.success(result.changed ? "标题过滤规则已保存" : "规则无变化", { id: "title-filter-rules" });
      onClose?.();
    } catch (err) {
      setError(err?.message || "保存过滤规则失败");
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  return (
    <Sheet open onClose={onClose} title="标题过滤">
      <div style={{ fontSize: 13, color: "var(--muted)" }}>
        订阅源：{feed?.title || `#${feedId || "?"}`}（仅屏蔽包含以下关键词的新文章，每行一个或用 | 分隔）
      </div>

      {article?.title && (
        <div className="v2Chips">
          <button
            type="button"
            className="v2Chip"
            onClick={() => {
              const sample = article.title.trim().slice(0, 16);
              if (!sample) return;
              setText((prev) => (prev.trim() ? `${prev.trim()}\n${sample}` : sample));
            }}
          >
            + 从当前标题摘取
          </button>
        </div>
      )}

      {loading ? (
        <div className="v2Empty" style={{ padding: "28px 12px" }}>
          <span className="v2-spin" />
        </div>
      ) : (
        <>
          {error && (
            <div className="mergeStrip error" style={{ margin: 0 }}>
              <span>{error}</span>
              <button type="button" onClick={loadRules}>
                重载
              </button>
            </div>
          )}

          <div className="v2Group">
            <div className="v2Field">
              <label>屏蔽标题关键词</label>
              <textarea
                rows={4}
                value={text}
                placeholder={"广告\n推广\n抽奖"}
                onChange={(e) => setText(e.target.value)}
              />
            </div>
          </div>

          {serverRules.length > 0 && (
            <div className="v2Group">
              {serverRules.map((item) => (
                <div key={item.field} className="v2Field">
                  <label>{item.label}（只读保留）</label>
                  <div
                    style={{
                      fontSize: 12.5,
                      fontFamily: "var(--font-mono)",
                      color: "var(--second)",
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-all",
                    }}
                  >
                    {item.raw}
                  </div>
                </div>
              ))}
            </div>
          )}

          <button type="button" className="v2PrimaryBtn" disabled={saving || !apiRef.current} onClick={handleSave}>
            {saving ? "保存中…" : "保存过滤规则"}
          </button>
        </>
      )}
    </Sheet>
  );
}

function FulltextAdaptModal({ modal, onClose }) {
  const allFeeds = useStore(feeds);
  const auth = useStore(authState);
  const settings = useStore(settingsState);
  const article = resolveArticle(modal);
  const feed = resolveFeed(modal, allFeeds);
  const feedId = article?.feedId ?? feed?.id;

  const [loading, setLoading] = useState(true);
  const [serverFeed, setServerFeed] = useState(null);
  const [rule, setRule] = useState("");
  const [baselineRule, setBaselineRule] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [aiNote, setAiNote] = useState("");
  const [testBusy, setTestBusy] = useState(false);
  const [testResult, setTestResult] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    if (!feedId) {
      setError("未指定订阅源");
      setLoading(false);
      return undefined;
    }
    (async () => {
      try {
        await replayRollbacks({ auth, api: minifluxAPI }).catch(() => {});
        const latest = await minifluxAPI.getFeed(feedId);
        if (!alive) return;
        setServerFeed(latest);
        setRule(latest.scraper_rules || "");
        setBaselineRule(latest.scraper_rules || "");
      } catch (err) {
        if (alive) setError(err?.message || "读取采集规则失败");
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [feedId]);

  const handleAiSuggest = async () => {
    if (!article?.url) {
      toast.error("请从具体文章进入以使用 AI 自动分析网页结构");
      return;
    }
    if (!settings.aiApiKey) {
      toast.error("请先在设置中配置 AI API Key");
      return;
    }
    setAiBusy(true);
    setError("");
    setAiNote("正在抓取网页结构并分析正文选择器…");
    try {
      const snapshot = await fetchSourceSnapshot(article.url);
      const suggested = await suggestScraperRule({
        article,
        feed: serverFeed || feed || { title: "" },
        structure: snapshot.structure,
        settings,
        previousTest: testResult ? { rule, metrics: testResult.metrics } : null,
      });
      setRule(suggested.rule);
      setAiNote(
        suggested.reason
          ? `推荐理由：${suggested.reason}`
          : "已生成推荐规则，建议先测试再保存。",
      );
      toast.success("已生成推荐采集规则");
    } catch (err) {
      setError(err?.message || "AI 生成规则失败");
      setAiNote("");
    } finally {
      setAiBusy(false);
    }
  };

  const handleTestRule = async () => {
    if (!article?.id || !feedId) {
      toast.error("测试规则需要当前文章上下文");
      return;
    }
    setTestBusy(true);
    setError("");
    try {
      const journal = rollbackJournal(auth);
      const res = await testScraperRule({
        feedId,
        entryId: article.id,
        candidate: rule.trim(),
        baselineRule,
        api: minifluxAPI,
        journal,
      });
      setTestResult(res);
      toast.success(`测试完成：提取 ${res.metrics.textChars} 字`);
    } catch (err) {
      setError(err?.message || "测试规则失败");
    } finally {
      setTestBusy(false);
    }
  };

  const handleSave = async () => {
    if (!feedId) return;
    setSaving(true);
    setError("");
    try {
      const journal = rollbackJournal(auth);
      await applyScraperRule({
        feedId,
        candidate: rule.trim(),
        baselineRule,
        api: minifluxAPI,
        journal,
      });
      await refreshSingleFeed(feedId).catch(() => {});
      toast.success("全文采集规则已保存");
      onClose?.();
    } catch (err) {
      setError(err?.message || "保存采集规则失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet open onClose={onClose} title="全文适配">
      <div style={{ fontSize: 13, color: "var(--muted)" }}>
        订阅源：{serverFeed?.title || feed?.title || `#${feedId || "?"}`}
      </div>

      {loading ? (
        <div className="v2Empty" style={{ padding: "28px 12px" }}>
          <span className="v2-spin" />
        </div>
      ) : (
        <>
          {error && (
            <div className="mergeStrip error" style={{ margin: 0 }}>
              <span>{error}</span>
            </div>
          )}

          <div className="v2Group">
            <div className="v2Field">
              <label>Miniflux 采集规则 (scraper_rules CSS 选择器)</label>
              <input
                type="text"
                autoCapitalize="none"
                value={rule}
                placeholder="例如：article .post-content（留空使用默认提取）"
                onChange={(e) => setRule(e.target.value)}
              />
            </div>
          </div>

          {aiNote && (
            <div style={{ fontSize: 13, color: "var(--second)", paddingInline: 4 }}>{aiNote}</div>
          )}

          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              className="v2Chip"
              style={{ flex: 1, height: "var(--touch-target)", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6 }}
              disabled={aiBusy || !article?.url}
              onClick={handleAiSuggest}
            >
              <Wand2 size={15} />
              {aiBusy ? "AI 分析中…" : "AI 推荐规则"}
            </button>
            <button
              type="button"
              className="v2Chip"
              style={{ flex: 1, height: "var(--touch-target)", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6 }}
              disabled={testBusy || !article?.id}
              onClick={handleTestRule}
            >
              <Play size={15} />
              {testBusy ? "测试中…" : "测试当前文章"}
            </button>
          </div>

          {testResult?.metrics && (
            <div className="v2Preview" style={{ fontSize: 13 }}>
              <div style={{ fontWeight: 650, marginBottom: 4 }}>
                测试结果：{testResult.metrics.textChars} 字 · {testResult.metrics.images} 张图
              </div>
              <p style={{ fontSize: 12.5, lineHeight: 1.5 }}>
                {testResult.metrics.sample || "（提取正文为空）"}
              </p>
            </div>
          )}

          <button type="button" className="v2PrimaryBtn" disabled={saving} onClick={handleSave}>
            {saving ? "保存中…" : "保存采集规则"}
          </button>
        </>
      )}
    </Sheet>
  );
}

function NotificationsModal({ onClose }) {
  const allFeeds = useStore(feeds);
  const watched = useStore(watchedFeeds);
  const settings = useStore(settingsState);
  const [busyId, setBusyId] = useState(null);

  useEffect(() => {
    void restoreFeedNotifications().catch(() => {});
  }, []);

  const visibleFeeds = useMemo(() => {
    const list = settings.showHiddenFeeds ? allFeeds : allFeeds.filter((f) => !f.hide_globally);
    return [...list].sort((a, b) => (a.title || "").localeCompare(b.title || ""));
  }, [allFeeds, settings.showHiddenFeeds]);

  const watchedSet = useMemo(() => new Set(watched.map(Number)), [watched]);
  const available = feedNotificationsAvailable();

  const handleToggle = async (feed, next) => {
    if (!available) {
      toast.error("当前环境不支持订阅更新通知");
      return;
    }
    setBusyId(feed.id);
    try {
      const res = await setFeedNotification(feed.id, next);
      if (res === "blocked") {
        toast.warning("已开启订阅监听，但系统或 ToolBox 通知权限未开启");
      } else if (next) {
        toast.success(`已开启「${feed.title}」更新通知`);
      } else {
        toast.info(`已关闭「${feed.title}」更新通知`);
      }
    } catch (err) {
      toast.error(err?.message || "更新通知设置失败");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Sheet open onClose={onClose} title="更新通知">
      {!available && (
        <div className="mergeStrip" style={{ margin: 0 }}>
          <span>请在 ToolBox 中授予通知权限以接收后台更新提醒。</span>
        </div>
      )}
      {visibleFeeds.length === 0 ? (
        <div className="v2Empty" style={{ padding: "32px 12px" }}>
          <Bell size={30} />
          <h3>暂无订阅源</h3>
        </div>
      ) : (
        <div className="v2Group">
          {visibleFeeds.map((feed) => (
            <SwitchRow
              key={feed.id}
              icon={<FeedDot feedId={feed.id} title={feed.title} round={settings.feedIconShape === "circle"} gray={Boolean(settings.useGrayIcon)} />}
              label={busyId === feed.id ? `${feed.title}（更新中…）` : feed.title || "未命名订阅"}
              checked={watchedSet.has(Number(feed.id))}
              onChange={(next) => handleToggle(feed, next)}
            />
          ))}
        </div>
      )}
    </Sheet>
  );
}

function SyncModal({ onClose }) {
  const health = useStore(backgroundSyncHealth);
  const syncing = useStore(isSyncing);
  const syncedAt = useStore(lastSync);

  const handleSyncNow = async () => {
    try {
      await forceSync();
      toast.success("同步完成");
    } catch (err) {
      toast.error(err?.message || "同步失败");
    }
  };

  const formatTime = (val) => {
    if (!val) return "尚未同步";
    const d = val instanceof Date ? val : new Date(val);
    if (!Number.isFinite(d.getTime())) return "尚未同步";
    return d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  };

  const stateLabels = {
    running: "运行中",
    syncing: "同步中",
    stopped: "已停止",
    interrupted: "已中断",
    deferred: "已让位",
    error: "上次失败",
  };

  return (
    <Sheet open onClose={onClose} title="后台同步">
      <div className="v2Group">
        <div className="v2Row">
          <span>状态</span>
          <span className="rowVal">{stateLabels[health.state] || health.state}</span>
        </div>
        <div className="v2Row">
          <span>上次成功同步</span>
          <span className="rowVal">{formatTime(health.lastSuccessAt || syncedAt)}</span>
        </div>
        {health.nextRunAt && (
          <div className="v2Row">
            <span>预计下次运行</span>
            <span className="rowVal">{formatTime(health.nextRunAt)}</span>
          </div>
        )}
      </div>

      {health.lastError && (
        <div className="mergeStrip error" style={{ margin: 0 }}>
          <span>{health.lastError}</span>
        </div>
      )}

      <button
        type="button"
        className="v2PrimaryBtn"
        style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 8 }}
        disabled={syncing}
        onClick={handleSyncNow}
      >
        <RefreshCw size={17} />
        {syncing ? "正在同步…" : "立即同步"}
      </button>
    </Sheet>
  );
}

function AccountModal({ onClose, nav }) {
  const auth = useStore(authState);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const handleLogout = async () => {
    setBusy(true);
    try {
      await logout();
      toast.success("已退出登录");
      onClose?.();
    } catch (err) {
      toast.error(err?.message || "退出登录失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open onClose={onClose} title="账户">
      <div className="v2Group">
        <div className="v2Row">
          <User size={18} style={{ color: "var(--accent)", flex: "none" }} />
          <span>用户名</span>
          <span className="rowVal">{auth.username || "已登录用户"}</span>
        </div>
        <div className="v2Row">
          <Server size={18} style={{ color: "var(--accent)", flex: "none" }} />
          <span>服务器</span>
          <span className="rowVal" style={{ overflow: "hidden", textOverflow: "ellipsis", maxWidth: "60%" }}>
            {auth.serverUrl || SERVER_URL}
          </span>
        </div>
        <div className="v2Row">
          <span>认证方式</span>
          <span className="rowVal">{auth.authType === "basic" ? "用户名与密码" : "API Token"}</span>
        </div>
      </div>

      {nav?.openSettings && (
        <div className="v2Group">
          <button
            type="button"
            className="v2Row"
            onClick={() => {
              onClose?.();
              nav.openSettings();
            }}
          >
            <Settings size={18} style={{ color: "var(--accent)" }} />
            <span>打开设置</span>
          </button>
        </div>
      )}

      {!confirming ? (
        <div className="v2Group">
          <button
            type="button"
            className="v2Row danger"
            onClick={() => setConfirming(true)}
          >
            <LogOut size={18} />
            <span>退出登录</span>
          </button>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div className="v2Preview">
            <h3 style={{ fontSize: 15.5 }}>确认退出当前账户？</h3>
            <p style={{ fontSize: 13.5 }}>退出后会清除本地文章缓存与登录凭据，服务器数据不受影响。</p>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              className="v2Chip"
              style={{ flex: 1, height: "var(--touch-target)" }}
              disabled={busy}
              onClick={() => setConfirming(false)}
            >
              取消
            </button>
            <button
              type="button"
              className="v2PrimaryBtn v2DangerBtn"
              style={{ flex: 1, height: "var(--touch-target)" }}
              disabled={busy}
              onClick={handleLogout}
            >
              {busy ? "退出中…" : "确认退出"}
            </button>
          </div>
        </div>
      )}
    </Sheet>
  );
}

export default function Modals({ modal, onClose, nav }) {
  if (!modal?.name) return null;

  switch (modal.name) {
    case "addMenu":
      return <AddMenuModal onClose={onClose} nav={nav} />;
    case "addFeed":
      return <AddFeedModal onClose={onClose} />;
    case "editFeed":
      return <EditFeedModal modal={modal} onClose={onClose} nav={nav} />;
    case "unsubscribe":
      return <UnsubscribeModal modal={modal} onClose={onClose} nav={nav} />;
    case "addCategory":
    case "renameCategory":
      return <CategoryModal modal={modal} onClose={onClose} />;
    case "deleteCategory":
      return <DeleteCategoryModal modal={modal} onClose={onClose} nav={nav} />;
    case "titleFilter":
      return <TitleFilterModal modal={modal} onClose={onClose} />;
    case "fulltextAdapt":
      return <FulltextAdaptModal modal={modal} onClose={onClose} />;
    case "notifications":
      return <NotificationsModal onClose={onClose} />;
    case "sync":
      return <SyncModal onClose={onClose} />;
    case "account":
      return <AccountModal onClose={onClose} nav={nav} />;
    default:
      return null;
  }
}
