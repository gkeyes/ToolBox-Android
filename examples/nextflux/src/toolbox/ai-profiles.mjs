import { boardInputPolicy, normalizeAiLimits, normalizeAiReasoningEffort, resolveAiOutputLimit } from "./ai-context.mjs";
import { normalizeAiApiProtocol } from "./ai-protocol.mjs";
import { resolveSummaryPrompt } from "./summary-prompt.mjs";

export function modelFields(value = {}) {
  return {
    aiApiKey: typeof value.aiApiKey === "string" ? value.aiApiKey : "",
    aiBaseUrl: typeof value.aiBaseUrl === "string" ? value.aiBaseUrl : "https://api.openai.com/v1",
    aiModel: typeof value.aiModel === "string" ? value.aiModel : "gpt-4o-mini",
    aiApiProtocol: normalizeAiApiProtocol(value.aiApiProtocol),
    aiReasoningEffort: normalizeAiReasoningEffort(value.aiReasoningEffort),
    ...normalizeAiLimits(value),
    aiPrompt: typeof value.aiPrompt === "string" ? resolveSummaryPrompt(value.aiPrompt) : resolveSummaryPrompt(),
  };
}

// Capabilities belong to this connection and exact model, not the profile
// name. A catalog refresh replaces only the two reported numbers; it must not
// erase a user's choice of a smaller window or a specific output limit.
export function editProfileField(profile, field, value, catalogItem) {
  const next = { ...profile, [field]: value };
  if (!["aiModel", "aiBaseUrl", "aiApiKey"].includes(field)) return next;
  if (value.trim() !== profile[field].trim()) Object.assign(next, normalizeAiLimits());
  if (field === "aiModel" && catalogItem?.id === value.trim()) {
    const { aiModelContext, aiModelOutput } = normalizeAiLimits(catalogItem);
    Object.assign(next, { aiModelContext, aiModelOutput });
  }
  return next;
}

export function validateProfileLimits(draft) {
  const limits = normalizeAiLimits(draft);
  for (const [field, label] of [["aiContextWindow", "上下文"], ["aiOutputLimit", "输出上限"]]) {
    if (draft[field] != null && draft[field] !== "auto" && limits[field] === "auto") {
      throw new Error(`请为${label}填写有效的正整数 token 数。`);
    }
  }
  if (limits.aiOutputLimit === "max" && !resolveAiOutputLimit(draft)) {
    throw new Error("未识别最大输出，请选择服务端默认或自定义输出上限。");
  }
  boardInputPolicy(draft);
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
      !record.profiles.length) {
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
  validateProfileLimits(draft);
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
