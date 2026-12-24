import { atom } from "nanostores";

// Routes only observe jobs. Providers own their controllers and checkpoints,
// including the difference between an explicit stop and a runtime shutdown.
export const aiJobs = atom([]);
export const aiRuntime = atom("idle");
export const aiNoticeBlocked = atom(false);
const running = new Map();
let sequence = 0, accountEpoch = 0;
let onChange;

function publish(completed) {
  aiJobs.set(Array.from(running.values(), job => job.view));
  // No article labels, identifiers or provider data cross this boundary.
  const epoch = accountEpoch;
  onChange?.(completed, () => epoch === accountEpoch);
}

export function watchAiJobs(listener) {
  onChange = listener;
  if (running.size) publish();
}

export function beginAiJob(kind, stop, label) {
  const id = ++sequence;
  const view = { id, kind, label: typeof label === "string" ? label.slice(0, 140) : "", stopping: false };
  const job = { view, stop };
  running.set(id, job);
  publish();
  return (outcome) => {
    if (!running.delete(id)) return;
    publish(!job.view.stopping && outcome === "done" ? kind : null);
  };
}

export function stopAiJob(id) {
  const job = running.get(id);
  if (!job || job.view.stopping) return;
  job.view = { ...job.view, stopping: true };
  aiJobs.set(Array.from(running.values(), entry => entry.view));
  const failed = () => {
    if (running.get(id) !== job) return;
    job.view = { ...job.view, stopping: false };
    publish();
  };
  try { Promise.resolve(job.stop()).catch(failed); } catch { failed(); }
}

export function bindAiAccount(auth) {
  return auth.listen((value, previous) => {
    if (value?.serverUrl === previous?.serverUrl && String(value?.userId) === String(previous?.userId)) return;
    accountEpoch++;
    const pending = [...running.values()];
    running.clear();
    aiNoticeBlocked.set(false);
    publish();
    for (const job of pending) {
      if (!job.view.stopping) {
        try { Promise.resolve(job.stop()).catch(() => {}); } catch { /* Each store also guards its own account. */ }
      }
    }
  });
}
