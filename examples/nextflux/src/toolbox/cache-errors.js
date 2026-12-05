export function failure(code, message, cause) {
  const error = new Error(message);
  error.code = code;
  if (cause !== undefined) error.cause = cause;
  return error;
}

// Error objects do not consistently retain custom fields across WebViews.
// Only copy error fields, never arbitrary storage or article payloads.
export function serializeError(error, depth = 0) {
  const result = {
    name: typeof error?.name === "string" ? error.name : "Error",
    message: typeof error?.message === "string" ? error.message : String(error ?? "未知错误"),
  };
  if (typeof error?.code === "string") result.code = error.code;
  if (error?.cause !== undefined && depth < 4) {
    const cause = error.cause;
    result.cause = cause !== null && typeof cause === "object"
      ? serializeError(cause, depth + 1)
      : typeof cause === "string" || typeof cause === "number" || typeof cause === "boolean" || cause === null
        ? cause : String(cause);
  }
  return result;
}

export function restoreError(value, fallback, depth = 0) {
  const error = new Error(typeof value?.message === "string" ? value.message : fallback);
  if (typeof value?.name === "string") error.name = value.name;
  if (typeof value?.code === "string") error.code = value.code;
  if (value?.cause !== undefined && depth < 4) {
    error.cause = value.cause !== null && typeof value.cause === "object"
      ? restoreError(value.cause, fallback, depth + 1) : value.cause;
  }
  return error;
}
