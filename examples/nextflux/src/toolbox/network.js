// Account API traffic is bound to this server so credentials cannot leak to media origins.
import { SERVER_URL, SERVER_HOST } from "./server.mjs";
export { SERVER_URL };

export function assertServerUrl(value) {
  let url;
  try {
    url = new URL(value, `${SERVER_URL}/`);
  } catch {
    throw new Error("服务器地址无效。");
  }
  if (url.origin !== SERVER_URL || url.username || url.password) {
    throw new Error(`此小工具仅连接 ${SERVER_HOST}。`);
  }
  return url;
}

export function basicAuth(username, password) {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  return "Basic " + btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
}

function transportError(code) {
  const messages = {
    PERMISSION_DENIED: "请在小工具权限中开启网络访问。",
    NOT_DECLARED: "此版本未声明所需的网络权限。",
    NETWORK_BLOCKED: "服务器连接失败，请检查 HTTPS 地址。",
    NETWORK_TIMEOUT: "服务器响应超时，请稍后重试。",
    NETWORK_UNAVAILABLE: "无法连接服务器，请检查网络后重试。",
    QUOTA_EXCEEDED: "响应内容过大，请减少同步数量后重试。",
    CANCELLED: "请求已取消。",
  };
  const error = new Error(messages[code] || "网络请求失败，请稍后重试。");
  error.code = Object.hasOwn(messages, code) ? code : "NETWORK_UNAVAILABLE";
  return error;
}

export async function request(value, options = {}) {
  const url = assertServerUrl(value);
  const network = globalThis.window?.ToolBox?.network;
  if (!network?.request) throw new Error("请在 ToolBox 中打开此小工具。");
  if (options.signal?.aborted) throw transportError("CANCELLED");
  const payload = {
    url: url.href,
    method: (options.method || "GET").toUpperCase(),
    headers: options.headers || {},
  };
  if (options.body !== undefined && options.body !== null) payload.body = options.body;
  let response;
  try {
    response = await network.request(payload);
  } catch (error) {
    // Never propagate native errors or Axios configs containing credentials/bodies.
    throw transportError(error?.code);
  }
  if (options.signal?.aborted) throw transportError("CANCELLED");
  return response;
}

export function responseText(response) {
  if (response.bodyEncoding !== "base64") return response.body || "";
  return new TextDecoder().decode(Uint8Array.from(atob(response.body), (char) => char.charCodeAt(0)));
}

// Keep the retry deadline, never the raw response headers or response body.
// A missing/malformed 429 hint still suppresses immediate repeated refreshes.
function retryDeadline(status, headers) {
  if (status !== 429 && status !== 503) return;
  const raw = Object.entries(headers || {}).find(([key]) => key.toLowerCase() === "retry-after")?.[1];
  const value = String(raw ?? "").trim();
  const now = Date.now();
  const at = /^\d+$/.test(value) ? now + Number(value) * 1000
    : value.endsWith(" GMT") ? Date.parse(value) : NaN;
  if (Number.isFinite(at) && at > now) return Math.min(at, now + 86400000);
  if (status === 429) return now + 5000;
}

export function httpError(status, headers) {
  const message = status === 401
    ? "登录信息无效或已失效，请重新登录。"
    : status === 403
      ? "服务器拒绝访问，请检查账号权限。"
      : `服务器请求失败（HTTP ${status}），请稍后重试。`;
  const error = new Error(message);
  error.code = "HTTP_ERROR";
  const retryAt = retryDeadline(status, headers);
  if (retryAt) error.retryAt = retryAt;
  error.response = { status, data: { error_message: message } };
  return error;
}

export async function toolboxAxiosAdapter(config) {
  const url = assertServerUrl(config.url || config.baseURL || SERVER_URL);
  const params = config.params instanceof URLSearchParams
    ? config.params
    : new URLSearchParams(Object.entries(config.params || {}).filter(([, value]) => value !== undefined && value !== null));
  params.forEach((value, key) => url.searchParams.append(key, value));
  const sourceHeaders = config.headers?.toJSON ? config.headers.toJSON() : config.headers || {};
  const headers = Object.fromEntries(Object.entries(sourceHeaders)
    .filter(([, value]) => value !== false && value !== undefined && value !== null)
    .map(([key, value]) => [key, String(value)]));
  const response = await request(url.href, {
    method: config.method,
    headers,
    body: config.data,
    signal: config.signal,
  });
  const validateStatus = config.validateStatus || ((status) => status >= 200 && status < 300);
  if (!validateStatus(response.status)) throw httpError(response.status, response.headers);
  return {
    data: responseText(response),
    status: response.status,
    statusText: String(response.status),
    headers: response.headers,
    config,
  };
}
