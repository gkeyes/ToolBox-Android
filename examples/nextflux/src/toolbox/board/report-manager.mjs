// One automatic report and one accumulating inbox per account. Article read
// state is deliberately outside this manager: generating, opening and expiring
// reports never acknowledges their source articles.
export const REPORT_THRESHOLD = 150;
const TWO_DAYS = 48 * 60 * 60 * 1000;
const validId = (id) => Number.isSafeInteger(id) && id > 0;
const unique = (ids) => [...new Set(ids.filter(validId))];
const copy = (value) => structuredClone(value);
const timestamp = (value, fallback) => Number.isFinite(Number(value)) && value !== null
  ? Number(value) : Number.isFinite(Date.parse(value || "")) ? Date.parse(value) : fallback;
const aborted = () => Object.assign(new Error("看板任务已暂停，已完成的进度会保留。"), { name: "AbortError" });

export function createReportManager({ repository, selectArticles, recoverIds = async () => [],
  generate, writeDigest, configuration, beginInterval, now = Date.now, onChange = () => {} }) {
  let state = null;
  let reports = [];
  let ready = null;
  let writes = Promise.resolve();
  let running = null;
  let controller = null;
  let suspended = false;
  let disposed = false;
  let stateNeedsReload = false;
  let unsavedJobStatus = null;
  let progress = null;
  let error = "";

  const publish = () => { if (disposed) return; onChange({
    status: state ? "ready" : error ? "error" : "loading", reports: copy(reports),
    pendingCount: state?.pendingIds.length || 0,
    // Today's manual checkpoint shares this account's journal, not the
    // interval queue. Never publish the whole frozen input to subscribers.
    manual: state?.manual ? { id: state.manual.id, day: state.manual.day, filter: state.manual.filter,
      provider: state.manual.provider, completed: state.manual.checkpoint.nextArticleBatch,
      batches: state.manual.checkpoint.batchSizes.length, done: state.manual.checkpoint.done } : null,
    job: state?.job ? { id: state.job.id, status: state.job.status, stage: state.job.phase,
      periodStart: state.job.periodStart, periodEnd: state.job.periodEnd,
      restartRequired: state.job.status !== "running" && state.job.phase !== "complete"
        && state.job.fingerprint !== configuration().fingerprint,
      total: state.job.articles.length, progress, error: state.job.error || "" } : null,
    error,
  }); };
  const enqueue = (work) => {
    const operation = writes.catch(() => {}).then(work);
    writes = operation;
    return operation;
  };
  const change = (update, shouldRun = () => true) => enqueue(async () => {
    if (disposed) throw aborted();
    if (stateNeedsReload) {
      // A lost native commit acknowledgement can follow a durable write.
      // Reload before any later mutation, including its error-status write,
      // so an old in-memory checkpoint cannot overwrite completed batches.
      const saved = await repository.loadState();
      if (disposed) throw aborted();
      validate(saved);
      if (unsavedJobStatus && unsavedJobStatus.id === saved.job?.id) Object.assign(saved.job, unsavedJobStatus);
      state = saved;
      stateNeedsReload = false;
    }
    // Decide inside the writer, after uncertain commits have been read back.
    if (!unsavedJobStatus && !shouldRun(state)) return;
    const next = copy(state);
    const changed = await update(next);
    if (changed === false && !unsavedJobStatus) return;
    if (disposed) throw aborted();
    try { await repository.saveState(next); }
    catch (failure) {
      if (["REPORT_STORAGE_COMMIT_UNCERTAIN", "REPORT_STORAGE_CONFLICT"].includes(failure?.code)) stateNeedsReload = true;
      throw failure;
    }
    if (disposed) throw aborted();
    state = next;
    unsavedJobStatus = null;
    error = "";
    publish();
  });
  const selected = async (ids) => {
    const allowed = new Set(ids);
    return (await selectArticles(ids)).filter((article) => validId(article.id) && allowed.has(article.id));
  };
  const pruneSeen = (next) => {
    const held = new Set([...next.pendingIds, ...(next.job?.articles || []).map((article) => article.id)]);
    next.seen = next.seen.filter(([id, at]) => at > now() - TWO_DAYS || held.has(id));
  };
  async function ingest(next, event) {
    // A first full sync reports no "new" arrivals, but its complete set of
    // committed IDs still establishes the baseline for overlapping refreshes.
    const ids = unique([...(event.newEntryIds || []), ...(event.initialSync ? event.initialEntryIds || [] : [])]);
    const seen = new Set(next.seen.map(([id]) => id));
    const at = timestamp(event.committedAt, now());
    if (!event.initialSync) next.pendingIds = unique([
      ...next.pendingIds, ...ids.filter((id) => !seen.has(id)),
    ]);
    for (const id of ids) if (!seen.has(id)) { next.seen.push([id, at]); seen.add(id); }
    next.pendingIds = (await selected(next.pendingIds)).map((article) => article.id);
    next.observedThrough = Math.max(next.observedThrough, timestamp(event.syncedAt, next.observedThrough));
    if (event.initialSync && !next.pendingIds.length && !next.job) next.periodStart = at;
    pruneSeen(next);
  }
  function validate(saved) {
    if (!saved || saved.version !== 1 || !Number.isFinite(saved.observedThrough) || !Number.isFinite(saved.periodStart) ||
      !Array.isArray(saved.pendingIds) || saved.pendingIds.some((id) => !validId(id)) ||
      !Array.isArray(saved.seen) || saved.seen.some((item) => !Array.isArray(item) || !validId(item[0]) || !Number.isFinite(item[1])) ||
      (saved.job && (typeof saved.job.id !== "string" || !Array.isArray(saved.job.articles) ||
        saved.job.articles.some((article) => !validId(article?.id)) ||
        !["analysis", "digest", "complete"].includes(saved.job.phase) ||
        !["running", "paused", "stopped", "error"].includes(saved.job.status) ||
        typeof saved.job.fingerprint !== "string" || !Number.isFinite(saved.job.periodStart) || !Number.isFinite(saved.job.periodEnd)))) {
      throw new Error("看板任务数据无法恢复，请保留数据并重试。");
    }
    if (saved.manual && (typeof saved.manual.id !== "string" || !saved.manual.id.startsWith("today-")
      || !Number.isFinite(saved.manual.day) || typeof saved.manual.filter !== "string"
      || typeof saved.manual.provider !== "string" || !Array.isArray(saved.manual.checkpoint?.batchSizes)
      || !Array.isArray(saved.manual.checkpoint?.articles))) throw new Error("今日看板进度无法恢复，请保留数据并重试。");
  }
  function initialize({ baselineAt = now(), knownIds = [] } = {}) {
    if (ready) return ready;
    ready = enqueue(async () => {
      try {
        await repository.prune();
        if (disposed) throw aborted();
        reports = await repository.listReports();
        if (disposed) throw aborted();
        const saved = await repository.loadState();
        if (disposed) throw aborted();
        if (saved) {
          validate(saved);
          state = saved;
          if (state.manual && (state.manual.day !== new Date(now()).setHours(0, 0, 0, 0)
            || reports.some((report) => report.id === state.manual.id))) delete state.manual;
          if (state.job?.status === "running") state.job.status = "paused";
          // Recover a committed RSS sync whose event was interrupted before
          // it reached this journal. IDs already held or seen cannot re-enter.
          await ingest(state, { newEntryIds: await recoverIds(state.observedThrough),
            syncedAt: baselineAt, committedAt: now() });
        } else {
          state = { version: 1, observedThrough: timestamp(baselineAt, now()), periodStart: now(),
            pendingIds: [], seen: unique(knownIds).map((id) => [id, now()]), job: null };
        }
        if (disposed) throw aborted();
        await repository.saveState(state);
        if (disposed) throw aborted();
        publish();
      } catch (failure) {
        state = null; error = failure.message; publish(); throw failure;
      }
    });
    return ready;
  }
  async function refresh() {
    await ready;
    if (disposed) return;
    await enqueue(async () => {
      if (disposed) return;
      // Listing already expires reports; startup and recovery handle orphan scans.
      reports = await repository.listReports();
      publish();
    });
  }
  async function onSync(event) {
    if (event?.outcome !== "committed" || disposed) return;
    await ready;
    await change((next) => ingest(next, event));
    await refresh();
    void start().catch(fail);
  }
  const fail = (failure) => {
    if (disposed || failure?.name === "AbortError") return;
    error = failure?.message || "看板数据保存失败，请重试。";
    publish();
  };
  const newId = () => globalThis.crypto?.randomUUID?.() || `${now()}-${Math.random().toString(36).slice(2)}`;
  function start({ force = false, retry = false, expectedJobId } = {}) {
    if (running) return running;
    if (disposed || suspended) return Promise.resolve(null);
    let completed = false;
    const operation = (async () => {
      await ready;
      let jobId = null;
      // Optional input policy and transport are captured with the fingerprint
      // once per run. They stay in memory: never persist credentials or a
      // transport closure in the durable job/checkpoint.
      let runConfig;
      await change(async (next) => {
        // A delayed double tap on Continue must not force the next inbox.
        if (expectedJobId !== undefined && next.job?.id !== expectedJobId) return false;
        const config = configuration();
        runConfig = config;
        const publicationOnly = next.job?.phase === "complete";
        if (!publicationOnly && (!config.aiReady || (!config.enabled && !force))) return false;
        if (next.job) {
          // A cold start, a foreground event or a sync cannot tell whether
          // the interrupted request was billed. Only the reader can retry it.
          // A completed document needs no provider and can safely be flushed.
          if (!retry && (!publicationOnly || next.job.status !== "paused")) return false;
          if (!publicationOnly && next.job.fingerprint !== config.fingerprint) {
            next.job.fingerprint = config.fingerprint;
            next.job.checkpoint = null;
            next.job.result = null;
            next.job.report = null;
            next.job.phase = "analysis";
          }
          next.job.status = "running";
          next.job.error = "";
        } else {
          const articles = await selected(next.pendingIds);
          const eligibleIds = articles.map((article) => article.id);
          if (!articles.length || (!force && articles.length <= REPORT_THRESHOLD)) {
            if (eligibleIds.length === next.pendingIds.length && eligibleIds.every((id, i) => id === next.pendingIds[i])) return false;
            next.pendingIds = eligibleIds;
            return;
          }
          const end = now();
          next.job = { id: newId(), kind: "interval", status: "running", phase: "analysis",
            periodStart: next.periodStart, periodEnd: end, articles,
            fingerprint: config.fingerprint, checkpoint: null, result: null, report: null, error: "" };
          next.pendingIds = [];
          next.periodStart = end;
        }
        jobId = next.job.id;
      }, (current) => Boolean(current.job || current.pendingIds.length));
      if (!jobId || suspended || disposed) return null;
      const abort = new AbortController();
      controller = abort;
      const live = () => !disposed && !suspended && !abort.signal.aborted && state?.job?.id === jobId;
      const check = () => { if (!live()) throw aborted(); };
      let finish;
      let stopped = false;
      try {
        // A crash between publishing a report and clearing the job is an
        // acknowledgement recovery, never another provider request.
        const published = await repository.readReport(jobId);
        check();
        if (!published) {
          // Analysis and prose are one interval job. A recovered publish or
          // acknowledgement isn't another generation or notification.
          if (state.job.phase !== "complete") finish = beginInterval?.(() => {
            if (controller !== abort || state?.job?.id !== jobId) return;
            stopped = true;
            abort.abort();
          });
          check();
          if (state.job.phase === "analysis") {
            const result = await generate({ articles: copy(state.job.articles), signal: abort.signal,
              inputPolicy: runConfig.inputPolicy, stream: runConfig.stream,
              checkpoint: copy(state.job.checkpoint),
              onProgress: (value) => { if (live()) { progress = value; publish(); } },
              onCheckpoint: (value) => {
                if (!live()) return Promise.reject(aborted());
                // A later pause can stop the next call, but must not discard
                // a completed batch already queued behind another writer.
                return change((next) => {
                  if (next.job?.id !== jobId) return false;
                  next.job.checkpoint = value;
                });
              },
            });
            check();
            await change((next) => { check(); next.job.result = result; next.job.phase = "digest"; });
          }
          if (state.job.phase === "digest") {
            progress = { stage: "digest", total: state.job.articles.length, text: "" }; publish();
            let digestSources;
            const digest = await writeDigest(state.job.result, abort.signal, (text) => {
              if (live()) { progress = { ...progress, text }; publish(); }
            }, runConfig.stream, runConfig.inputPolicy, numbers => { digestSources = numbers; });
            check();
            if (!String(digest || "").trim()) throw new Error("AI 没有返回报告正文，请重试。");
            await change((next) => {
              if (next.job?.id !== jobId) return false;
              next.job.report = { ...next.job.result, id: jobId, kind: "interval", unseen: true,
                periodStart: next.job.periodStart, periodEnd: next.job.periodEnd,
                completedAt: now(), digest: String(digest), digestSources, fingerprint: next.job.fingerprint };
              next.job.phase = "complete";
            });
          }
          check();
          await repository.saveReport(state.job.report, { createOnly: true });
        }
        check();
        await change((next) => { check(); next.job = null; });
        completed = true;
        progress = null;
        await refresh();
        if (disposed) return null;
        const report = await repository.readReport(jobId);
        return disposed ? null : report;
      } catch (failure) {
        if (!disposed && state?.job?.id === jobId) {
          const jobStatus = { id: jobId, status: stopped ? "stopped" : suspended || abort.signal.aborted ? "paused" : "error",
            error: suspended || abort.signal.aborted ? "" : failure.message || "生成报告失败，请重试。" };
          await change((next) => {
            if (next.job?.id !== jobId) return;
            Object.assign(next.job, jobStatus);
          }).catch((saveFailure) => {
            if (disposed) return;
            // If storage is still unavailable, expose a stopped task rather
            // than a forever-running spinner. This volatile status is merged
            // into the next confirmed snapshot; never persist stale results.
            if (state?.job?.id === jobId) {
              unsavedJobStatus = jobStatus;
              state = copy(state);
              Object.assign(state.job, jobStatus);
            }
            fail(saveFailure);
          });
        }
        if (failure?.name !== "AbortError" && !abort.signal.aborted) fail(failure);
        return null;
      } finally {
        if (controller === abort) controller = null;
        finish?.(disposed || abort.signal.aborted ? "cancelled" : completed ? "done" : "error");
      }
    })();
    running = operation.finally(() => {
      running = null;
      if (completed && !disposed && !suspended && state && !state.job && state.pendingIds.length > REPORT_THRESHOLD) {
        queueMicrotask(() => { void start().catch(fail); });
      }
    });
    return running;
  }
  async function pause() {
    suspended = true;
    const active = running;
    controller?.abort();
    await ready?.catch(() => {});
    const pausing = state && !disposed ? change((next) => {
      if (next.job?.status === "running") next.job.status = "paused";
    }) : Promise.resolve();
    // An aborted run can still queue its final paused/error-state write.
    // Drain that cleanup before the native flush acknowledges safe shutdown,
    // including when the first attempt to persist the pause itself failed.
    const stopped = await Promise.allSettled([pausing, active]);
    await repository.flush();
    const failure = stopped.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
  }
  async function resume({ autoStart = true } = {}) {
    const interrupted = suspended || controller?.signal.aborted;
    suspended = false;
    await ready;
    // A manual request joins an active job through start(), rather than
    // waiting for it and accidentally forcing the next accumulating period.
    if (autoStart || interrupted) await running?.catch(() => {});
    await refresh();
    return autoStart ? start() : null;
  }
  async function readReport(id) {
    await ready;
    const report = disposed ? null : await repository.readReport(id);
    if (!report && !disposed) await refresh();
    return disposed ? null : report;
  }
  async function updateReport(id, patch, expectedAt) {
    await ready;
    // A digest finishing and a reader opening the same report must preserve both changes.
    const result = await enqueue(async () => {
      if (disposed) return null;
      const report = await repository.readReport(id);
      if (disposed || !report || (expectedAt !== undefined && report.completedAt !== expectedAt)) return null;
      if (Object.entries(patch).every(([key, value]) => report[key] === value)) return report;
      return repository.saveReport({ ...report, ...patch });
    });
    if (!disposed) await refresh();
    return disposed ? null : result;
  }
  async function saveReport(report) {
    await ready;
    if (disposed) throw aborted();
    const saved = await enqueue(() => repository.saveReport(report, { createOnly: true }));
    if (disposed) throw aborted();
    await refresh();
    if (disposed) throw aborted();
    return saved;
  }
  async function removeReport(id) { await ready; if (disposed) return; await enqueue(() => repository.removeReport(id)); await refresh(); }
  // Read through the same writer as interval checkpoints, including a
  // read-back after an uncertain native commit. Never replay on resume().
  async function getManual() {
    await change(() => false, () => false);
    return copy(state.manual ?? null);
  }
  const saveManual = (manual) => change((next) => { next.manual = manual; });
  const clearManual = (id) => change((next) => {
    if (next.manual?.id !== id) return false;
    delete next.manual;
  }, (current) => current.manual?.id === id);
  async function dispose({ clear = false } = {}) {
    suspended = true; disposed = true; controller?.abort();
    await running?.catch(() => {});
    await writes.catch(() => {});
    if (clear) await repository.clear();
    else await repository.flush();
  }
  return { initialize, onSync, refresh, start, pause, resume, readReport, saveReport, removeReport, dispose,
    getManual, saveManual, clearManual,
    markReportSeen: (id) => updateReport(id, { unseen: false }),
    saveDigest: (id, digest, digestSources, expectedAt) => updateReport(id, { digest, digestSources }, expectedAt),
    getState: () => copy(state), getReports: () => copy(reports) };
}
