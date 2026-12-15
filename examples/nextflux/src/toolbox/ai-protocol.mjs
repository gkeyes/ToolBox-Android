// Missing/legacy protocol means Chat Completions. The service catalog can
// suggest a different protocol, but never supply the user's request URL.
export const AI_API_PROTOCOL_OPTIONS = [
  { value: "chat-completions", label: "Chat Completions" },
  { value: "responses", label: "Responses" },
];

export function normalizeAiApiProtocol(value) {
  return value === "responses" ? "responses" : "chat-completions";
}

export function modelProtocol(item) {
  const supported = AI_API_PROTOCOL_OPTIONS.map(({ value }) => value);
  if (supported.includes(item?.recommended_api)) return item.recommended_api;
  const compatible = supported.filter(protocol => item?.api && Object.hasOwn(item.api, protocol));
  return compatible.length === 1 ? compatible[0] : null;
}
