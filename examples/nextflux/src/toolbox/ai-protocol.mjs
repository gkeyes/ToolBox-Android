// Missing/legacy protocol means Chat Completions. The service catalog can
// suggest a different protocol, but never supply the user's request URL.
export const AI_API_PROTOCOL_OPTIONS = [
  { value: "chat-completions", label: "Chat Completions" },
  { value: "responses", label: "Responses" },
  { value: "messages", label: "Anthropic Messages" },
];

const SUPPORTED_PROTOCOLS = new Set(AI_API_PROTOCOL_OPTIONS.map(({ value }) => value));
const UNSUPPORTED_PROTOCOLS = new Set(["interactions", "generate-content"]);

export function normalizeAiApiProtocol(value) {
  return SUPPORTED_PROTOCOLS.has(value) ? value : "chat-completions";
}

export function modelProtocol(item) {
  const supported = [...SUPPORTED_PROTOCOLS];
  if (supported.includes(item?.recommended_api)) return item.recommended_api;
  const compatible = supported.filter(protocol => item?.api && Object.hasOwn(item.api, protocol));
  return compatible.length === 1 ? compatible[0] : null;
}

export function unsupportedModelProtocol(item) {
  if (modelProtocol(item)) return null;
  if (UNSUPPORTED_PROTOCOLS.has(item?.recommended_api)) return item.recommended_api;
  if (item?.api && typeof item.api === "object") {
    for (const proto of UNSUPPORTED_PROTOCOLS) {
      if (Object.hasOwn(item.api, proto)) return proto;
    }
  }
  return null;
}
