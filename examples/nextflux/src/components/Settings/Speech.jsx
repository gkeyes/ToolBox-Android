import { useEffect, useState } from "react";
import { useStore } from "@nanostores/react";
import { Button, Description, Input, Label, Spinner, TextField } from "@heroui/react";
import { Gauge, Globe2, Headphones, ListStart, Sparkles, Volume2 } from "lucide-react";
import { toast } from "sonner";
import { settingsState, updateSettings } from "@/stores/settingsStore.js";
import { ItemWrapper, SelItem, SettingRow, SliderItem, SwitchItem } from "@/components/ui/settingItem.jsx";
import SettingIcon from "@/components/ui/SettingIcon";
import { isOfficialMiniMaxBase } from "@/toolbox/speech/minimaxSpeech.mjs";

export default function Speech() {
  const settings = useStore(settingsState);
  const {
    aiApiKey,
    aiBaseUrl,
    speechApiKey,
    speechVoiceId,
    speechRegion,
    speechModel,
    speechPlaybackRate,
    speechReadTitle,
    speechPrefetch,
  } = settings;
  const [localApiKey, setLocalApiKey] = useState(speechApiKey || "");
  const [localVoiceId, setLocalVoiceId] = useState(speechVoiceId || "presenter_male");
  const [saving, setSaving] = useState(false);
  const canReuseAiKey = Boolean(aiApiKey && isOfficialMiniMaxBase(aiBaseUrl));

  useEffect(() => setLocalApiKey(speechApiKey || ""), [speechApiKey]);
  useEffect(() => setLocalVoiceId(speechVoiceId || "presenter_male"), [speechVoiceId]);

  const save = async () => {
    setSaving(true);
    try {
      await updateSettings({
        speechApiKey: localApiKey.trim(),
        speechVoiceId: localVoiceId.trim() || "presenter_male",
      });
      toast.success("语音朗读设置已保存");
    } catch (error) {
      toast.error(error?.message || "保存语音朗读设置失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <ItemWrapper title="MiniMax Speech 2.8">
        <div className="nf-field-row">
          <TextField className="nf-field">
            <Label>API Key</Label>
            <Input
              type="password"
              value={localApiKey}
              onChange={(event) => setLocalApiKey(event.target.value)}
              placeholder={canReuseAiKey ? "留空复用 AI 设置中的密钥" : "填写 MiniMax API Key / Token Plan Key"}
              autoComplete="off"
              spellCheck="false"
            />
            <Description>
              {canReuseAiKey
                ? "优先使用此处的密钥，留空则沿用当前 MiniMax 官方服务的密钥。"
                : "密钥仅存于 ToolBox 安全存储。其他 AI 服务的密钥不会发给 MiniMax。"}
            </Description>
          </TextField>
        </div>
        <div className="nf-field-row">
          <TextField className="nf-field">
            <Label>音色 ID</Label>
            <Input
              value={localVoiceId}
              onChange={(event) => setLocalVoiceId(event.target.value)}
              placeholder="presenter_male"
              autoComplete="off"
              spellCheck="false"
            />
            <Description>默认男主持人。可填自有音色 ID（克隆或设计），也可用 presenter_female、audiobook_male_1 或 audiobook_female_1。</Description>
          </TextField>
        </div>
      </ItemWrapper>

      <ItemWrapper title="生成">
        <SelItem
          label="服务区域"
          icon={<SettingIcon variant="blue"><Globe2 /></SettingIcon>}
          settingName="speechRegion"
          settingValue={speechRegion}
          options={[{ value: "global", label: "国际" }, { value: "cn", label: "中国大陆" }]}
          description="仅连接 MiniMax 官方语音服务。Token Plan 国际站通常选「国际」。"
        />
        <SelItem
          label="语音模型"
          icon={<SettingIcon variant="purple"><Sparkles /></SettingIcon>}
          settingName="speechModel"
          settingValue={speechModel}
          options={[{ value: "speech-2.8-turbo", label: "2.8 Turbo" }, { value: "speech-2.8-hd", label: "2.8 HD" }]}
          description="Turbo 优先速度，HD 优先音质。"
        />
        <SwitchItem
          label="预生成下一段"
          icon={<SettingIcon variant="green"><ListStart /></SettingIcon>}
          settingName="speechPrefetch"
          settingValue={speechPrefetch}
          description="只预取下一段，减少停顿。"
        />
        <SwitchItem
          label="先朗读文章标题"
          icon={<SettingIcon variant="default"><Headphones /></SettingIcon>}
          settingName="speechReadTitle"
          settingValue={speechReadTitle}
        />
      </ItemWrapper>

      <ItemWrapper title="播放">
        <SliderItem
          label="播放速度"
          icon={<SettingIcon variant="purple"><Gauge /></SettingIcon>}
          settingName="speechPlaybackRate"
          settingValue={speechPlaybackRate}
          min={0.85}
          max={1.5}
          step={0.05}
          description="本地调速，不额外请求 MiniMax。播放器也可切换倍速。"
        />
        <SettingRow
          icon={<SettingIcon variant="blue"><Volume2 /></SettingIcon>}
          label={<span className="nf-set-row-sub">按句分段，边生成边播放。停止朗读会取消未完成的请求，并清除本次音频缓存。</span>}
        />
      </ItemWrapper>

      <Button fullWidth size="lg" onPress={save} isPending={saving}>
        {saving && <Spinner color="current" size="sm" />}
        保存密钥与音色
      </Button>
    </>
  );
}
