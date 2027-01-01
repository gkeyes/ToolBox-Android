import { atom, computed } from "nanostores";
import i18n from "../i18n/index.js";
import { selectSettings } from "../lib/selectSettings.mjs";
import { streamChat } from "../api/openai.js";
import { boardInputPolicy } from "../toolbox/ai-context.mjs";
import { AiServiceError, assertAiUrl } from "../toolbox/ai-network.js";
import { createAiSessionContext } from "../toolbox/ai-session.js";
import { beginAiJob } from "../toolbox/ai-jobs.js";
import { runtimeClosing } from "../toolbox/foreground.js";
import { MergeError } from "../toolbox/today/groups.mjs";
import { freezeInput, scopeKey } from "../toolbox/today/continuity.mjs";
import { expandPreclusters, preclusterRows } from "../toolbox/today/precluster.mjs";
import { progressiveMerge } from "../toolbox/backlog/progressive.mjs";
import { mergeMeter } from "../toolbox/ai-usage.mjs";
import { fingerprint, mergeCandidates, refreshMerge, validMerge } from "../toolbox/today/projection.mjs";
import { authState } from "./authStore.js";
import { settingsState, updateSettings } from "./settingsStore.js";
import { isOnline, runAccountOperation, syncCommitted } from "./syncStore.js";
import { todayAccount, todayDay, localDay, todayVisibility, todaySettings, loadTodayRows, restoreMerge, persistMerge } from "./todayStore.js";

// Consent belongs to the initiating list; the resulting work belongs to the
// account, local day, visibility policy and provider, not the mounted route.
const keys = ["aiApiKey", "aiBaseUrl", "aiApiProtocol", "aiModel", "aiContextWindow", "aiProfileUnavailable",
  "aiModelContext", "aiModelOutput", "aiOutputLimit", "aiReasoningEffort"];
const provider = selectSettings(settingsState, keys);
export const mergeScope = computed([provider, todaySettings, todayVisibility],
  (config, settings, visibility) => ({ config, settings, visibility }));
export const mergeState = atom({});
export const mergeProgress = atom(null);
export const mergeResult = atom(null);
export const mergeCheckpoint = atom(null);
let active = null;
let scheduled, cooldown;
const auto = () => settingsState.get().autoTodayMerge === true;
const configured = computed(provider, value => {
  if (value.aiProfileUnavailable || ![value.aiApiKey, value.aiModel].every(v => typeof v === "string" && v.trim())) return false;
  try { assertAiUrl(value.aiBaseUrl); return true; } catch { return false; }
});
export const unavailable = computed([configured, isOnline, mergeState], (ready, online, state) =>
  !ready ? "configure" : !online ? "offline" : state.blocked ? "blocked" : null);

function clearFailure() {
  clearTimeout(cooldown);
  if (!active) mergeState.set({});
}
export function testedProvider(config, error) {
  if (!["aiBaseUrl", "aiApiKey", "aiModel", "aiApiProtocol"].every(key => config[key] === settingsState.get()[key])) return;
  if (!error) clearFailure();
  else if (!active && error instanceof AiServiceError) fail(error, 0);
}
function fail(error, batch) {
  const fixed = [401, 402, 403, 404].includes(error.status) || ["MODEL_NOT_FOUND", "INVALID_API_KEY", "API_ACCESS_DENIED",
    "INSUFFICIENT_QUOTA", "PERMISSION_DENIED", "SUBSCRIPTION_REQUIRED", "NETWORK_BLOCKED"].includes(error.code);
  const temporary = error.status === 429 || error.status >= 500 || ["RATE_LIMITED", "SERVICE_UNAVAILABLE", "NETWORK_UNAVAILABLE"].includes(error.code);
  // Never render an arbitrary exception (which could contain a URL, key or provider body).
  const reason = error instanceof AiServiceError || error instanceof MergeError ? error.message : i18n.t("today.failed");
  const state = { batch, reason, blocked: fixed || temporary };
  mergeState.set(state);
  if (temporary && !fixed) cooldown = setTimeout(() => {
    if (mergeState.get() === state) mergeState.set({ ...state, blocked: false });
  }, 30000);
}
export function cancelMerge() {
  clearTimeout(scheduled);
  if (!active) return;
  const previous = active;
  active = null;
  previous.abort();
  mergeProgress.set(null);
  mergeState.set({});
}

export async function runMerge(manual) {
  const account = todayAccount(), day = localDay(), scope = mergeScope.get(), language = i18n.language;
  const { config } = scope;
  if (active || !account || unavailable.get() || runtimeClosing.get() || (!manual && !auto())) return;
  clearTimeout(scheduled);
  const controller = new AbortController();
  controller.manual = Boolean(manual);
  controller.visibility = scope.visibility;
  active = controller;
  const live = () => active === controller && account === todayAccount() && day === localDay() &&
    !runtimeClosing.get() && provider.get() === config && todaySettings.get() === scope.settings && (controller.manual || auto());
  const meter = mergeMeter();
  let batch = 0, finish, outcome = "cancelled";
  try {
    // Check the durable interruption barrier before selecting automatic input.
    const saved = manual ? null : await restoreMerge(account, day);
    if (!live() || saved?.pending) return;
    const rows = manual?.rows ?? await loadTodayRows(day, false, live);
    if (!live() || !rows) return;
    const cache = manual?.cache ?? validMerge(saved, rows);
    const fullRows = manual?.allRows ?? rows;
    const fullCandidates = freezeInput(mergeCandidates(fullRows, cache));
    const candidates = manual?.allRows ? freezeInput(mergeCandidates(rows, cache)) : fullCandidates;
    if (fullCandidates.length < 2 || (!manual && fullCandidates.every(row => cache.fingerprints[row.id]))) return;
    const resume = manual?.resume;
    const pre = preclusterRows(fullCandidates);
    const aiInput = resume ? candidates : pre.representatives;
    let policy;
    try { policy = boardInputPolicy(config); }
    catch (error) { throw new MergeError(error.message); }
    const sessionContext = createAiSessionContext(config.aiBaseUrl);
    finish = beginAiJob("today", () => { if (active === controller) cancelMerge(); });
    if (!live()) return;
    mergeState.set({ busy: true });
    const save = value => persistMerge(account, day, value, live)
      .catch(() => { throw new MergeError(i18n.t("today.cacheFailed")); });
    const checkpoint = async pending => {
      if (!live()) return;
      const value = { ...cache, pending };
      await save(value);
      if (live()) mergeCheckpoint.set({ account, day, value });
    };
    if (resume) {
      if (resume.scope !== await scopeKey(scope, language) || resume.stage.sent.length !== aiInput.length ||
          aiInput.some((row, i) => resume.stage.sent[i] !== row.id || resume.fingerprints[row.id] !== fingerprint(row))) {
        throw new MergeError(i18n.t("today.changed"));
      }
    } else if (aiInput.length >= 2) await checkpoint({});
    if (!live()) return;
    // Several title pages can stream concurrently. A delayed preview should
    // never replace a newer request or outlive its own stream.
    const inFlight = new Map();
    const showProgress = () => {
      if (live() && inFlight.size) mergeProgress.set({ ...Array.from(inFlight.values()).at(-1) });
    };
    const rawGroups = aiInput.length < 2 ? [] : await progressiveMerge(aiInput, {
      language, policy, signal: controller.signal, resume: resume?.stage, concurrency: 3,
      async saveStage(stage) {
        await checkpoint({ scope: await scopeKey(scope, language), stage,
          fingerprints: Object.fromEntries(aiInput.map(row => [row.id, fingerprint(row)])) });
      },
      stream: async (messages, { onChunk, phase, retry, size, previewTitle }) => {
        if (!live()) throw new DOMException("Cancelled", "AbortError");
        const progress = { request: ++batch, phase, retry, size, thought: 0, output: 0, title: "", started: performance.now() };
        inFlight.set(progress.request, progress);
        showProgress();
        let reqTick = null, reqDeadline = null;
        const stopReq = () => { clearTimeout(reqDeadline); clearTimeout(reqTick); reqTick = null; };
        controller.signal.addEventListener("abort", stopReq, { once: true });
        // Do not interrupt a model that is still returning reasoning or text.
        const resetIdle = () => {
          clearTimeout(reqDeadline);
          reqDeadline = setTimeout(() => {
            if (active !== controller) return;
            outcome = "error";
            cancelMerge();
            fail(new MergeError(i18n.t("today.timedOut")), batch);
          }, 90000);
        };
        // Only counts and the locally selected headline reach the UI.
        const publish = () => {
          if (reqTick) return;
          resetIdle();
          reqTick = setTimeout(() => {
            reqTick = null;
            if (!live()) return;
            progress.title = previewTitle();
            if (mergeProgress.get()?.request === progress.request) showProgress();
          }, 90);
        };
        resetIdle();
        try {
          meter.start();
          const reply = await streamChat(messages, { signal: controller.signal, configuration: config, sessionContext,
            onThink(text) { if (live()) { progress.thought += text.length; publish(); } },
            onChunk(text) { onChunk(text); progress.output += text.length; publish(); },
          });
          meter.record(reply);
          return reply;
        } finally {
          stopReq();
          inFlight.delete(progress.request);
          showProgress();
          controller.signal.removeEventListener("abort", stopReq);
        }
      },
    });
    if (!live()) return;
    const groups = pre.exactClusters.length
      ? expandPreclusters(rawGroups, pre.exactClusters, new Map(fullCandidates.map(row => [row.id, row])))
      : rawGroups;
    // Serialize only the final local read/save with a sync commit. Project
    // onto the latest all-status, deduplicated rows without ever writing a
    // frozen status, enrolling arrivals or applying matches to changed IDs.
    await runAccountOperation(async () => {
      if (!live()) return;
      const latest = await loadTodayRows(day, false, live);
      if (!live() || !latest) return;
      const value = validMerge(refreshMerge(cache, fullCandidates, groups), latest);
      await save(value);
      if (!live()) return;
      outcome = "done";
      mergeResult.set({ account, day, value, manual: Boolean(manual) });
      mergeState.set({ runStats: meter.snapshot() });
    }, { requireOnline: false, priority: "auto" });
  } catch (error) {
    if (live()) {
      outcome = "error";
      fail(batch || error instanceof MergeError ? error : new MergeError(i18n.t("today.loadingFailed")), batch);
    }
  } finally {
    if (active === controller) {
      active = null;
      mergeProgress.set(null);
      if (mergeState.get().busy) mergeState.set({});
    }
    finish?.(outcome);
  }
}

export function watchMerges() {
  const reset = () => { cancelMerge(); clearFailure(); mergeResult.set(null); mergeCheckpoint.set(null); };
  const subscriptions = [
    authState.listen((next, previous) => {
      if (todayAccount(next) === todayAccount(previous)) return;
      reset();
      if (todayAccount(previous) && auto()) void updateSettings({ autoTodayMerge: false }).catch(() => {});
    }),
    todayDay.listen(reset), runtimeClosing.listen(closing => { if (closing) reset(); }),
    provider.listen(() => { cancelMerge(); clearFailure(); }),
    settingsState.listen(() => { if (!auto() && !active?.manual) cancelMerge(); }),
    isOnline.listen(online => { if (!online) cancelMerge(); else if (!mergeState.get().blocked) clearFailure(); }),
    todaySettings.listen(() => { if (active) cancelMerge(); }),
    todayVisibility.listen(next => {
      if (!active) return;
      // A newly subscribed source is not part of this job. Hiding or removing
      // a source in its original scope revokes any further evidence requests.
      const visible = new Set(next.split(","));
      if (active.visibility.split(",").some(id => id && !visible.has(id))) cancelMerge();
    }),
    syncCommitted.listen(event => {
      if (active || event?.outcome !== "committed" || !auto() || !todayAccount() || unavailable.get()) return;
      // Coalesce bursts and let feed indexes settle after the cache commit.
      clearTimeout(scheduled);
      scheduled = setTimeout(() => { void runMerge(); }, 300);
    }),
  ];
  return () => { subscriptions.forEach(off => off()); reset(); };
}
