import { useStore } from "@nanostores/react";
import { settingsState, commitAiProfiles, aiProfilesSaving } from "@/stores/settingsStore.js";
import { Button, Description, Dropdown, Input, Label, Spinner, TextArea, TextField } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, CheckCircle2, ChevronDown, CircleAlert, Plus, Plug, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { ItemWrapper, MenuRow, SliderItem, SwitchItem } from "@/components/ui/settingItem.jsx";
import { AI_CONTEXT_OPTIONS, AI_REASONING_EFFORT_OPTIONS, normalizeAiReasoningEffort, officialModelLimits } from "@/toolbox/ai-context.mjs";
import { editProfileField, newAiProfile, profilesFromSettings, removeProfile, saveProfile, validateProfileLimits } from "@/toolbox/ai-profiles.mjs";
import { assertAiUrl, listAiModels } from "@/toolbox/ai-network.js";
import { AI_API_PROTOCOL_OPTIONS, normalizeAiApiProtocol } from "@/toolbox/ai-protocol.mjs";
import { testAiConnection } from "@/api/openai.js";
import { testedProvider } from "@/stores/todayMerge.js";
import { runtimeForeground } from "@/toolbox/foreground.js";
import AiTasks from "./AiTasks.jsx";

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
const reasoningLabel = value => AI_REASONING_EFFORT_OPTIONS.find(option => option.value === value)?.label ?? AI_REASONING_EFFORT_OPTIONS[0].label;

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
      {(model.protocol || model.aiModelContext || model.aiModelOutput) && <Description>{[
        model.protocol && `推荐 · ${protocolLabel(model.protocol)}`,
        model.aiModelContext && `上下文 ${model.aiModelContext}`,
        model.aiModelOutput && `输出 ${model.aiModelOutput}`,
      ].filter(Boolean).join(" · ")}</Description>}
    </Dropdown.Item>
  )), [matches]);
  return <>
    {models.length > 20 && <TextField className="nf-field"><Label>搜索模型</Label>
      <Input value={query} onChange={e => setQuery(e.target.value)} placeholder="按名称筛选" />
    </TextField>}
    {matches.length ? <MenuRow ariaLabel="选择服务模型"
      trigger={<Button variant="ghost" isIconOnly className="nf-ai-picker" aria-label="选择模型">
        <ChevronDown size={17} aria-hidden="true" />
      </Button>}
      selectedKeys={new Set(selected ? [selected] : [])} onSelectionChange={keys => onChoose(selectedId(keys))}
      disallowEmptySelection>
      {items}
    </MenuRow> : <p className="nf-ai-caption">没有匹配的模型。</p>}
    {matches.length > 100 && <p className="nf-ai-caption">仅显示前 100 项，可按名称筛选。</p>}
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
          isDisabled={saving || dirty}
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

const ReasoningEffortRow = memo(function ReasoningEffortRow({ effort, saving, change }) {
  const current = normalizeAiReasoningEffort(effort);
  return (
    <MenuRow label="思考强度"
      description="控制推理模型的思考深度；选择默认时不发送该参数"
      value={reasoningLabel(current)}
      ariaLabel="思考强度" selectedKeys={new Set([current])} disallowEmptySelection
      onSelectionChange={keys => change("aiReasoningEffort", normalizeAiReasoningEffort(selectedId(keys)))}>
      {AI_REASONING_EFFORT_OPTIONS.map(({ value, label }) => <Dropdown.Item id={value} key={value} textValue={label} isDisabled={saving}>
        <Dropdown.ItemIndicator /><Label>{label}</Label>
      </Dropdown.Item>)}
    </MenuRow>
  );
});

const LimitRow = memo(function LimitRow({ output = false, value, reported, official, change, saving }) {
  const field = output ? "aiOutputLimit" : "aiContextWindow";
  const title = output ? "输出上限" : "模型上下文";
  const automatic = reported ?? official;
  const sources = [];
  if (reported) sources.push({ value: String(reported), label: `接口${reported === official ? " / 官方" : ""} · ${reported}` });
  if (official && reported !== official) sources.push({ value: String(official), label: `官方 · ${official}` });
  // Selecting an exact number pins it. Auto/max follow future catalog updates.
  const choices = output ? [
    { value: "auto", label: "服务端默认" },
    { value: "max", label: "最大值", disabled: !automatic },
    ...sources,
  ] : [AI_CONTEXT_OPTIONS[0], ...sources, ...AI_CONTEXT_OPTIONS.slice(1).filter(option => !sources.some(s => s.value === option.value))];
  choices.push({ value: "custom", label: "自定义" });
  const option = choices.find(choice => choice.value === value) ?? choices.at(-1);
  const manual = value !== "auto" && !(output && value === "max");
  const preset = !output && AI_CONTEXT_OPTIONS.find(choice => choice.value === value);
  const details = sources.map(source => source.label).join("，");
  const hint = output ? (details ? `最大输出：${details} tokens` : "最大输出未知，可自定义")
    : value === "auto" ? (details ? `${details} tokens` : "未识别模型，每次约 2.4 万字符")
      : [/^\d+$/.test(value) && `按 ${preset?.label ?? value} tokens 估算输入`, details].filter(Boolean).join("。");
  const exceeds = manual && automatic && Number(value) > automatic;
  return <>
    <MenuRow label={title} description={<>{hint}
      {reported && official && reported !== official && `。${output ? "最大值" : "自动"}优先采用接口值`}
      {exceeds && "。所选值更高，服务可能拒绝请求"}</>}
      value={option.label} ariaLabel={output ? title : "模型上下文容量"}
      selectedKeys={new Set([option.value])} disallowEmptySelection
      onSelectionChange={keys => {
        const selected = selectedId(keys);
        change(field, selected === "custom" ? "" : selected);
      }}>
      {choices.map(choice => <Dropdown.Item id={choice.value} key={choice.value} textValue={choice.label} isDisabled={saving || choice.disabled}>
        <Dropdown.ItemIndicator /><Label>{choice.label}</Label>
      </Dropdown.Item>)}
    </MenuRow>
    {manual && <div className="nf-field-row">
      <ProfileField field={field} label={output ? "自定义输出上限" : "自定义上下文"} value={value} onChange={change}
        inputMode="numeric" autoComplete="off" isDisabled={saving} placeholder="填写正整数（tokens）" />
    </div>}
  </>;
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
    <ItemWrapper title="时段报告" footer="需配置 AI。报告完成后保存 48 小时，不自动将文章标为已读。「离开后继续运行」只适用于已启动的任务。定时收取新文章需另开后台同步。">
      <SwitchItem label="自动生成时段报告" description="新增未读累计超过 150 篇，后台生成一期报告"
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
  const official = officialModelLimits(draft.aiModel);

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
    setDraft(previous => editProfileField(previous, key, value, key === "aiModel" ? modelIndex.get(value.trim()) : undefined));
    setConfirmDelete(false);
  }, [stop, modelIndex]);
  const chooseModel = useCallback(id => {
    if (aiProfilesSaving.get() || !id) return;
    stop();
    setTestResult(null);
    setConfirmDelete(false);
    const model = modelIndex.get(id);
    if (!model) return;
    setDraft(previous => ({
      ...editProfileField(previous, "aiModel", id, model),
      ...(model.protocol ? { aiApiProtocol: normalizeAiApiProtocol(model.protocol) } : {}),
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
      else toast.error("AI 配置未写入安全存储，当前配置不变。请重试。");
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
        validateProfileLimits(configuration);
        const { elapsedMs, finishReason } = await testAiConnection(configuration, { signal: controller.signal });
        if (operation.current === request) testedProvider(configuration);
        const finished = !finishReason || finishReason === "stop";
        const detail = finished ? "模型已返回正文" : finishReason === "length" ? "模型输出被截断" :
          finishReason === "content_filter" ? "模型输出受内容过滤限制" : "模型提前结束生成";
        if (operation.current === request) resultSetter({ ok: true, message: `${finished ? "测试成功" : "连接成功"} · ${detail} · ${(elapsedMs / 1000).toFixed(1)} 秒` });
      } else {
        const fetched = await listAiModels(configuration, { signal: controller.signal });
        if (operation.current === request) {
          if (fetched.length) {
            setModels(fetched);
            const match = fetched.find(item => item.id === configuration.aiModel);
            if (match) setDraft(previous => editProfileField(previous, "aiModel", previous.aiModel, match));
          }
          resultSetter({ ok: fetched.length > 0, message: fetched.length ? `已拉取 ${fetched.length} 个模型。` : "服务未返回模型列表，可手填模型名称。" });
        }
      }
    } catch (error) {
      if (operation.current === request && !controller.signal.aborted) {
        if (kind === "test") testedProvider(configuration, error);
        resultSetter({ ok: false, message: (error?.message || "AI 请求失败。") + (kind === "models" ? " 可手填模型名称。" : "") });
      }
    } finally {
      if (operation.current === request) { operation.current = null; setRunning(null); }
    }
  };

  const fetching = running === "models";
  if (settings.aiProfileUnavailable) return <><AiTasks settings={settings} /><ItemWrapper title="模型配置">
    <div className="nf-field-row"><Result result={{ ok: false, message: "AI 配置无法读取，原记录已保留。请换用兼容版本或从备份恢复。" }} /></div>
  </ItemWrapper></>;

  return (
    <>
      <AiTasks settings={settings} />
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
        <LimitRow value={draft.aiContextWindow} reported={draft.aiModelContext} official={official.context} change={change} saving={saving} />
        <LimitRow output value={draft.aiOutputLimit} reported={draft.aiModelOutput} official={official.output} change={change} saving={saving} />
        <ReasoningEffortRow effort={draft.aiReasoningEffort} saving={saving} change={change} />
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
          {dirty && <Button variant="ghost" className="nf-action nf-ai-reset" data-tone="neutral" onPress={reset} isDisabled={saving}>放弃修改</Button>}
        </div>
      </ItemWrapper>
      {!isNew && !dirty && <ItemWrapper>
        {confirmDelete ? <div className="nf-field-row">
          <p className="nf-ai-caption">删除当前配置及其密钥和参数？</p>
          <div className="nf-ai-action-row">
            <Button variant="secondary" onPress={() => setConfirmDelete(false)}>取消</Button>
            <Button variant="danger" isDisabled={saving} onPress={() => commit(removeProfile(record, active.id), "已删除配置")}>确认删除</Button>
          </div>
        </div> : <Button variant="ghost" className="nf-set-row nf-set-action nf-action" data-tone="danger" isDisabled={saving}
          onPress={() => setConfirmDelete(true)}><Trash2 size={16} aria-hidden="true" /> 删除当前配置</Button>}
      </ItemWrapper>}
      <ItemWrapper title="AI 摘要">
        <SliderItem label="摘要字号" settingName="summaryFontSize" settingValue={settings.summaryFontSize ?? 15}
          min={12} max={24} step={1} description="仅限摘要正文，默认 15，松手自动保存" />
      </ItemWrapper>
      <ItemWrapper title={t("today.title")} footer={t("today.autoNotice")}>
        <SwitchItem label={t("today.auto")} description={t("today.autoHint")}
          settingName="autoTodayMerge" settingValue={settings.autoTodayMerge === true} />
      </ItemWrapper>
      <ReportSettings enabled={settings.autoBoardEnabled !== false} />
    </>
  );
}
