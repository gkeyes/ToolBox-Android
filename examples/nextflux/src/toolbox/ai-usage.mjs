// Per invocation, including retry and review requests. No prompts, raw usage
// envelopes, account identifiers or persisted telemetry. A partial sum would
// misrepresent the cost if a gateway omits usage or rejects an earlier call.
export function mergeMeter(clock = () => performance.now()) {
  const started = clock();
  let requests = 0, reported = 0, total = 0;
  return {
    start() { requests++; },
    record(reply) {
      if (Number.isSafeInteger(reply?.totalTokens) && reply.totalTokens >= 0) {
        reported++;
        total += reply.totalTokens;
      }
    },
    snapshot() {
      if (!requests) return null;
      const tokens = requests === reported && Number.isSafeInteger(total) ? total : null;
      return { requests, tokens, seconds: Math.max(0, Math.round((clock() - started) / 100) / 10) };
    },
  };
}
