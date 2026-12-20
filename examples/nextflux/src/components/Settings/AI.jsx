import { useStore } from "@nanostores/react";
import { settingsState, commitAiProfiles, aiProfilesSaving } from "@/stores/settingsStore.js";
import { Button, Description, Dropdown, Input, Label, Spinner, TextArea, TextField } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, CheckCircle2, ChevronDown, CircleAlert, Plus, Plug, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { ItemWrapper, MenuRow, SliderItem, SwitchItem } from "@/components/ui/settingItem.jsx";
import { AI_CONTEXT_OPTIONS, normalizeAiContextWindow, resolveAiContextWindow } from "@/toolbox/ai-context.mjs";
import { MAX_AI_PROFILES, newAiProfile, profilesFromSettings, removeProfile, saveProfile } from "@/toolbox/ai-profiles.mjs";
import { assertAiUrl, listAiModels } from "@/toolbox/ai-network.js";
import { AI_API_PROTOCOL_OPTIONS, normalizeAiApiProtocol } from "@/toolbox/ai-protocol.mjs";
import { testAiConnection } from "@/api/openai.js";
import { runtimeForeground } from "@/toolbox/foreground.js";

function Result({ result }) {
  if (!result) return null;
  const Icon = result.ok ? CheckCircle2 : CircleAlert;
  return <div className="nf-ai-result" data-ok={result.ok} role="status">
    <Icon aria-hidden="true" />
    <span>{result.message}</span>
  </div>;
}

const selectedId = keys => keys.currentKey ?? [...keys][0];
const protocolLabel = value => AI_API_PROTOCOL_OPTIONS.find(option => option.value === value)?.label;

// Normalized profiles are flat. Avoid serializing the prompt and key on each edit.
function sameProfile(a, b) {
  return a === b || Object.keys(a).every(key => a[key] === b[key]);
}

const ModelPicker = memo(function ModelPicker({ models, selected, onChoose }) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const searchIds = useMemo(() => models.map(model => model.id.toLowerCase()), [models]);
  const matches = useMemo(() => {
    if (!needle) return models;
    const found = [];
    // One extra match is enough to show the "narrow your search" hint.
    for (let i = 0; i < models.length && found.length <= 100; i++) {
      if (searchIds[i].includes(needle)) found.push(models[i]);
    }
    return found;
  }, [models, searchIds, needle]);
  const items = useMemo(() => matches.slice(0, 100).map(model => (
    <Dropdown.Item key={model.id} id={model.id} textValue={model.id}>
      <Dropdown.ItemIndicator /><Label>{model.id}</Label>
      {model.protocol && <Description>推荐 · {protocolLabel(model.protocol)}</Description>}
    </Dropdown.Item>
  )), [matches]);
  return <>
    {models.length > 20 && <TextField className="nf-field"><Label>搜索模型</Label>
      <Input value={query} onChange={e => setQuery(e.target.value)} placeholder="输入模型名称筛选" />
    </TextField>}
    {matches.length ? <MenuRow ariaLabel="选择服务模型"
      trigger={<Button variant="ghost" isIconOnly className="nf-ai-picker" aria-label="选择模型">
        <ChevronDown size={17} aria-hidden="true" />
      </Button>}
      selectedKeys={new Set(selected ? [selected] : [])} onSelectionChange={keys => onChoose(selectedId(keys))}
      disallowEmptySelection>
      {items}
    </MenuRow> : <p className="nf-ai-caption">没有匹配的模型。</p>}
    {matches.length > 100 && <p className="nf-ai-caption">显示前 100 个结果，请搜索以缩小范围。</p>}
  </>;
});

const ProfileField = memo(function ProfileField({ field, label, value, onChange, hint, ...props }) {
  return <TextField className="nf-field">
    <Label>{label}</Label>
    <Input {...props} value={value} onChange={e => onChange(field, e.target.value)} />
    {hint && <Description>{hint}</Description>}
  </TextField>;
});

const ProfileChooser = memo(function ProfileChooser({ record, active, saving, dirty, switchTo, addProfile }) {
  return (
    <ItemWrapper>
      <div className="nf-ai-profiles">
        <MenuRow
          label="当前启用"
          chevron={ChevronDown}
          description={dirty ? "保存或放弃修改后可切换" : undefined}
          value={active.name || active.aiModel}
          ariaLabel="切换模型配置"
          selectedKeys={new Set([active.id])}
          disallowEmptySelection
          onSelectionChange={keys => switchTo(selectedId(keys))}
        >
          {record.profiles.map(profile => <Dropdown.Item key={profile.id} id={profile.id}
            isDisabled={saving || dirty} textValue={profile.name || profile.aiModel}>
            <Dropdown.ItemIndicator />
            <Label>{profile.name || profile.aiModel}</Label>
            <Description>{profile.aiModel} · {protocolLabel(profile.aiApiProtocol)}</Description>
          </Dropdown.Item>)}
        </MenuRow>
        <Button variant="secondary" aria-label="新增配置" className="nf-ai-shortcut"
          isDisabled={saving || dirty || record.profiles.length >= MAX_AI_PROFILES}
          onPress={addProfile}>
          <Plus size={17} aria-hidden="true" /><span>新增</span>
        </Button>
      </div>
    </ItemWrapper>
  );
});

const ProtocolRow = memo(function ProtocolRow({ protocol, saving, change }) {
  return (
    <MenuRow label="API 协议"
      value={protocolLabel(protocol)}
      ariaLabel="API 协议" selectedKeys={new Set([protocol])} disallowEmptySelection
      onSelectionChange={keys => change("aiApiProtocol", normalizeAiApiProtocol(selectedId(keys)))}>
      {AI_API_PROTOCOL_OPTIONS.map(({ value, label }) => <Dropdown.Item id={value} key={value} textValue={label} isDisabled={saving}>
        <Dropdown.ItemIndicator /><Label>{label}</Label>
        <Description>{value === "responses" ? "/responses" : "/chat/completions"}</Description>
      </Dropdown.Item>)}
    </MenuRow>
  );
});

const ContextRow = memo(function ContextRow({ capacity, contextDescription, change }) {
  return (
    <MenuRow label="模型上下文" description={contextDescription}
      value={AI_CONTEXT_OPTIONS.find(({ value }) => value === capacity).label}
      ariaLabel="模型上下文容量" selectedKeys={new Set([capacity])} disallowEmptySelection
      onSelectionChange={keys => change("aiContextWindow", normalizeAiContextWindow(selectedId(keys)))}>
      {AI_CONTEXT_OPTIONS.map(({ value, label }) => (
        <Dropdown.Item id={value} key={value} textValue={label}>
          <Dropdown.ItemIndicator /><Label>{label}</Label>
        </Dropdown.Item>
      ))}
    </MenuRow>
  );
});

const PromptEditor = memo(function PromptEditor({ prompt, saving, change }) {
  const { t } = useTranslation();
  return (
    <details className="nf-ai-prompt">
      <summary className="nf-set-row is-pressable">
        <span className="nf-set-row-text"><span className="nf-set-row-title">{t("settings.ai.prompt")}</span></span>
        <ChevronDown className="nf-set-row-chevron" aria-hidden="true" />
      </summary>
      <div className="nf-field-row">
        <TextField className="nf-field" aria-label={t("settings.ai.prompt")}>
          <TextArea value={prompt} onChange={e => change("aiPrompt", e.target.value)} rows={6} isDisabled={saving} />
        </TextField>
      </div>
    </details>
  );
});

const ReportSettings = memo(function ReportSettings({ enabled }) {
  return (
    <ItemWrapper title="时段报告" footer="配置 AI 后生效，报告从生成完成起保存 48 小时。切到其他应用后继续处理，需要开启后台同步。生成报告不会自动标为已读。">
      <SwitchItem label="自动生成时段报告" description="累计新增未读超过 150 篇时，在后台生成一期报告"
        settingName="autoBoardEnabled" settingValue={enabled} />
    </ItemWrapper>
  );
});

export default function AI({ visible = true }) {
  const { t } = useTranslation();
  const settings = useStore(settingsState);
  const record = useMemo(() => profilesFromSettings(settings), [settings]);
  const active = record.profiles.find(p => p.id === record.activeId);
  const [draft, setDraft] = useState(() => active);
  const saving = useStore(aiProfilesSaving);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [running, setRunning] = useState(null);
  const [testResult, setTestResult] = useState(null);
  const [listResult, setListResult] = useState(null);
  const [models, setModels] = useState([]);
  const modelIndex = useMemo(() => new Map(models.map(model => [model.id, model])), [models]);
  const operation = useRef(null);
  const previousActive = useRef(active);
  const isNew = !record.profiles.some(p => p.id === draft.id);
  const dirty = !sameProfile(draft, active);
  const contextCapacity = resolveAiContextWindow(draft);
  const capacityLabel = contextCapacity === null ? "" : contextCapacity >= 1000000 ? "1M" : `${contextCapacity / 1000}K`;
  const contextDescription = draft.aiContextWindow === "auto"
    ? contextCapacity === null
      ? "未识别模型，每次约 2.4 万字符"
      : `自动识别为 ${capacityLabel} tokens`
    : `按 ${capacityLabel} tokens 估算摘要和看板输入`;

  const stop = useCallback(() => {
    operation.current?.controller.abort();
    operation.current = null;
    setRunning(null);
  }, []);
  useEffect(() => {
    const unsubscribe = runtimeForeground.listen(foreground => { if (!foreground) stop(); });
    return () => { unsubscribe(); operation.current?.controller.abort(); operation.current = null; };
  }, []);

  const clearResults = useCallback(() => {
    stop();
    setTestResult(null);
    setListResult(null);
    setModels([]);
    setConfirmDelete(false);
  }, [stop]);
  const change = useCallback((key, value) => {
    if (aiProfilesSaving.get() || value == null) return;
    stop();
    setTestResult(null);
    if (key === "aiBaseUrl" || key === "aiApiKey") {
      setModels([]); setListResult(null);
    }
    setDraft(previous => ({ ...previous, [key]: value }));
    setConfirmDelete(false);
  }, [stop]);
  const chooseModel = useCallback(id => {
    if (aiProfilesSaving.get() || !id) return;
    stop();
    setTestResult(null);
    setConfirmDelete(false);
    const recommendation = modelIndex.get(id)?.protocol;
    setDraft(previous => ({
      ...previous,
      aiModel: id,
      ...(recommendation ? { aiApiProtocol: normalizeAiApiProtocol(recommendation) } : {}),
    }));
  }, [modelIndex, stop]);
  const reset = () => { clearResults(); setDraft(active); };
  useEffect(() => {
    const previous = previousActive.current;
    if (sameProfile(previous, active)) return;
    previousActive.current = active;
    clearResults();
    setDraft(current => sameProfile(current, previous) ? active : current);
  }, [active]);
  // On compact screens the previous page is kept mounted during menu
  // navigation to preserve draft fields, but its request must not keep running.
  useEffect(() => { if (!visible) stop(); }, [visible]);

  const commit = useCallback(async (next, message) => {
    if (aiProfilesSaving.get()) return;
    clearResults();
    try {
      const saved = await commitAiProfiles(next, record);
      setDraft(saved.profiles.find(p => p.id === saved.activeId));
      toast.success(message);
    } catch (error) {
      if (error?.code === "AI_PROFILE_CHANGED" || error?.code === "AI_PROFILE_BUSY") toast.error(error.message);
      else toast.error("AI 配置未能保存到安全存储，请重试。已启用的配置未改变。");
    }
  }, [record, clearResults]);
  const handleSave = () => {
    try {
      assertAiUrl(draft.aiBaseUrl.trim());
      if (!draft.aiModel.trim()) throw new Error("请先填写 AI 模型名称。");
      void commit(saveProfile(record, draft), "已保存并启用模型配置");
    } catch (error) { toast.error(error.message); }
  };
  const switchTo = useCallback(id => {
    if (id === active.id || dirty || aiProfilesSaving.get()) return;
    void commit({ ...record, activeId: id }, "已切换 AI 模型");
  }, [active.id, dirty, commit, record]);
  const addProfile = useCallback(() => { clearResults(); setDraft(newAiProfile()); }, [clearResults]);

  const check = async kind => {
    if (operation.current || aiProfilesSaving.get()) return;
    const controller = new AbortController();
    const request = { controller, kind };
    operation.current = request;
    setRunning(kind);
    const resultSetter = kind === "test" ? setTestResult : setListResult;
    resultSetter(null);
    const configuration = { ...draft, aiApiKey: draft.aiApiKey.trim(), aiBaseUrl: draft.aiBaseUrl.trim(), aiModel: draft.aiModel.trim() };
    try {
      if (kind === "test") {
        const { elapsedMs, finishReason } = await testAiConnection(configuration, { signal: controller.signal });
        const finished = !finishReason || finishReason === "stop";
        const detail = finished ? "模型已返回正文" : finishReason === "length" ? "模型已回应，输出被截断" :
          finishReason === "content_filter" ? "模型已回应，输出受内容过滤限制" : "模型已回应，生成提前结束";
        if (operation.current === request) resultSetter({ ok: true, message: `${finished ? "测试成功" : "连接成功"} · ${detail} · ${(elapsedMs / 1000).toFixed(1)} 秒` });
      } else {
        const fetched = await listAiModels(configuration, { signal: controller.signal });
        if (operation.current === request) {
          if (fetched.length) setModels(fetched);
          resultSetter({ ok: fetched.length > 0, message: fetched.length ? `已拉取 ${fetched.length} 个模型。` : "服务未返回模型清单，可手动填写模型名称。" });
        }
      }
    } catch (error) {
      if (operation.current === request && !controller.signal.aborted) {
        resultSetter({ ok: false, message: (error?.message || "AI 请求失败。") + (kind === "models" ? " 也可以手动填写模型名称。" : "") });
      }
    } finally {
      if (operation.current === request) { operation.current = null; setRunning(null); }
    }
  };

  const fetching = running === "models";
  if (settings.aiProfileUnavailable) return <ItemWrapper title="模型配置">
    <div className="nf-field-row"><Result result={{ ok: false, message: "AI 配置记录无法读取，原始记录已保留。请使用兼容版本或从备份恢复。" }} /></div>
  </ItemWrapper>;

  return (
    <>
      <ProfileChooser record={record} active={active} saving={saving} dirty={dirty} switchTo={switchTo} addProfile={addProfile} />
      <ItemWrapper title={isNew ? "新增模型配置" : "服务连接"}>
        <div className="nf-field-row nf-ai-fields">
          <ProfileField field="name" label="配置名称" value={draft.name} onChange={change}
            placeholder="例如 GPT 主用 / Gemini 备用" maxLength={80} isDisabled={saving} />
          <ProfileField field="aiBaseUrl" label={t("settings.ai.baseUrl")} value={draft.aiBaseUrl} onChange={change}
            placeholder="https://api.openai.com/v1" autoComplete="off" spellCheck="false" isDisabled={saving}
            hint="填写 HTTPS 基础地址，省略 /responses 或 /chat/completions。" />
          <ProfileField field="aiApiKey" label={t("settings.ai.apiKey")} value={draft.aiApiKey} onChange={change}
            type="password" placeholder={t("settings.ai.apiKeyPlaceholder")} autoComplete="off" spellCheck="false" isDisabled={saving} />
        </div>
      </ItemWrapper>
      <ItemWrapper title="模型与生成" footer="配置和密钥保存到 ToolBox 安全存储。切换立即生效，进行中的报告沿用原模型。">
        <ProtocolRow protocol={draft.aiApiProtocol} saving={saving} change={change} />
        <div className="nf-field-row">
          <div className="nf-ai-model-field">
            <ProfileField field="aiModel" label={t("settings.ai.model")} value={draft.aiModel} onChange={change}
              placeholder="gpt-4o-mini" isDisabled={saving} />
            {models.length > 0 && <ModelPicker models={models} selected={modelIndex.get(draft.aiModel)?.id} onChoose={chooseModel} />}
            <Button variant="secondary" className="nf-ai-shortcut" isDisabled={saving || running === "test"}
              aria-label={fetching ? "停止拉取" : "刷新模型列表"}
              onPress={() => fetching ? stop() : check("models")}>
              {fetching ? <Spinner size="sm" color="current" /> : <RefreshCw size={17} aria-hidden="true" />}
              <span>{fetching ? "停止" : "刷新"}</span>
            </Button>
          </div>
          <Result result={listResult} />
          {models.length > 0 && listResult?.ok === false && <p className="nf-ai-caption">仍可选择上次拉取的模型。</p>}
        </div>
        <ContextRow capacity={draft.aiContextWindow} contextDescription={contextDescription} change={change} />
        <PromptEditor prompt={draft.aiPrompt} saving={saving} change={change} />
        <div className="nf-field-row nf-ai-actions">
          <p className="nf-ai-caption">测试使用当前输入，可能消耗少量额度。</p>
          <div className="nf-ai-action-row">
            <Button variant="secondary" size="md" isDisabled={saving || running === "models"} onPress={() => running === "test" ? stop() : check("test")}>
              <span className="nf-ai-action-icon" aria-hidden="true">{running === "test" ? <Spinner color="current" size="sm" /> : <Plug size={16} />}</span>
              {running === "test" ? "停止测试" : "测试连接"}
            </Button>
            <Button size="md" onPress={handleSave} isPending={saving} isDisabled={running !== null}>
              <span className="nf-ai-action-icon" aria-hidden="true">{saving ? <Spinner color="current" size="sm" /> : <Check size={16} />}</span>
              {t("common.save")}
            </Button>
          </div>
          <Result result={testResult} />
          {dirty && <Button variant="ghost" className="nf-ai-reset" onPress={reset} isDisabled={saving}>放弃修改</Button>}
        </div>
      </ItemWrapper>
      {!isNew && !dirty && <ItemWrapper>
        {confirmDelete ? <div className="nf-field-row">
          <p className="nf-ai-caption">删除当前配置？此组密钥和参数将移除。</p>
          <div className="nf-ai-action-row">
            <Button variant="secondary" onPress={() => setConfirmDelete(false)}>取消</Button>
            <Button variant="danger" isDisabled={saving} onPress={() => commit(removeProfile(record, active.id), "已删除配置")}>确认删除</Button>
          </div>
        </div> : <Button variant="ghost" className="nf-set-row nf-set-action" data-tone="danger" isDisabled={saving}
          onPress={() => setConfirmDelete(true)}><Trash2 size={16} aria-hidden="true" /> 删除当前配置</Button>}
      </ItemWrapper>}
      <ItemWrapper title="AI 摘要">
        <SliderItem label="摘要字号" settingName="summaryFontSize" settingValue={settings.summaryFontSize ?? 15}
          min={12} max={24} step={1} description="仅调整摘要内容，默认 15，松手后自动保存" />
      </ItemWrapper>
      <ReportSettings enabled={settings.autoBoardEnabled !== false} />
    </>
  );
}
