// Match ToolBox's runtime SDK. Older WebViews must not materialize an
// intermediate JS array containing one string per decoded byte.
export function fromBase64(text) {
  if (typeof Uint8Array.fromBase64 === "function") return Uint8Array.fromBase64(text);
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function toBase64(bytes) {
  if (typeof bytes.toBase64 === "function") return bytes.toBase64();
  // Encode independently on boundaries divisible by three; only the final
  // block may contain padding. No second full-size binary string is needed.
  const block = 3 * 8192;
  const parts = [];
  for (let i = 0; i < bytes.length; i += block) {
    parts.push(btoa(String.fromCharCode.apply(null, bytes.subarray(i, i + block))));
  }
  return parts.join("");
}
