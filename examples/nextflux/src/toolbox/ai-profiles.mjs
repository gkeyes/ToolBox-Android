import { normalizeAiContextWindow } from "./ai-context.mjs";
import { normalizeAiApiProtocol } from "./ai-protocol.mjs";
import { resolveSummaryPrompt } from "./summary-prompt.mjs";

export const MAX_AI_PROFILES = 16;

export function modelFields(value = {}) {
  return {
    aiApiKey: typeof value.aiApiKey === "string" ? value.aiApiKey : "",
    aiBaseUrl: typeof value.aiBaseUrl === "string" ? value.aiBaseUrl : "https://api.openai.com/v1",
    aiModel: typeof value.aiModel === "string" ? value.aiModel : "gpt-4o-mini",
    aiApiProtocol: normalizeAiApiProtocol(value.aiApiProtocol),
    aiContextWindow: normalizeAiContextWindow(value.aiContextWindow),
    aiPrompt: typeof value.aiPrompt === "string" ? resolveSummaryPrompt(value.aiPrompt) : resolveSummaryPrompt(),
  };
}

export function newAiProfile(id = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("")) {
  return { id, name: "", ...modelFields() };
}

function normalizeProfile(profile) {
  if (!profile || typeof profile.id !== "string" || !profile.id || typeof profile.name !== "string") {
    throw new Error("AI 配置记录无法读取。");
  }
  return { id: profile.id, name: profile.name, ...modelFields(profile) };
}

export function normalizeAiProfiles(record) {
  if (!record || record.version !== 1 || !Array.isArray(record.profiles) ||
      !record.profiles.length || record.profiles.length > MAX_AI_PROFILES) {
    throw new Error("AI 配置记录无法读取。");
  }
  const profiles = record.profiles.map(normalizeProfile);
  if (new Set(profiles.map(p => p.id)).size !== profiles.length ||
      !profiles.some(p => p.id === record.activeId)) throw new Error("AI 配置记录无法读取。");
  return { version: 1, activeId: record.activeId, profiles };
}

export function profilesFromSettings(settings) {
  if (settings.aiProfileRecord) return normalizeAiProfiles(settings.aiProfileRecord);
  // Legacy preferences form a virtual profile without a migration write.
  const profile = { id: "legacy", name: settings.aiModel || "默认配置", ...modelFields(settings) };
  return { version: 1, activeId: profile.id, profiles: [profile] };
}

export function projectAiProfiles(record) {
  const normalized = normalizeAiProfiles(record);
  return { aiProfileRecord: normalized, ...modelFields(normalized.profiles.find(p => p.id === normalized.activeId)) };
}

export function saveProfile(record, draft) {
  const profile = normalizeProfile({ ...draft, name: draft.name.trim() || draft.aiModel.trim() || "模型配置",
    aiApiKey: draft.aiApiKey.trim(), aiBaseUrl: draft.aiBaseUrl.trim(), aiModel: draft.aiModel.trim() });
  const exists = record.profiles.some(p => p.id === profile.id);
  const profiles = exists ? record.profiles.map(p => p.id === profile.id ? profile : p) : [...record.profiles, profile];
  return normalizeAiProfiles({ version: 1, activeId: profile.id, profiles });
}

export function removeProfile(record, id) {
  const profiles = record.profiles.filter(p => p.id !== id);
  if (!profiles.length) profiles.push({ ...newAiProfile(), name: "默认配置" });
  return normalizeAiProfiles({ version: 1, activeId: record.activeId === id ? profiles[0].id : record.activeId, profiles });
}
