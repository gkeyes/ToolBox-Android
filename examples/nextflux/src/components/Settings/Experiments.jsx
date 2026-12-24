import { useState } from "react";
import { Switch } from "@heroui/react";
import { useStore } from "@nanostores/react";
import { useTranslation } from "react-i18next";
import CustomAlertDialog from "@/components/ui/CustomAlertDialog.jsx";
import { BacklogProgress, MergeStats } from "@/components/ArticleList/components/TodayControls.jsx";
import { ItemWrapper, SettingRow } from "@/components/ui/settingItem.jsx";
import {
  backlogState, prepareBacklog, runBacklog, retrySmaller, pauseBacklog, discardBacklog,
  setBacklogEnabled, setBacklogAuto, clearBacklog,
} from "@/stores/backlog.js";

function Toggle({ action, label, checked, disabled, onChange }) {
  return (
    <Switch className="nf-set-row is-pressable" data-backlog-action={action}
      isSelected={!!checked} isDisabled={disabled} onChange={onChange}>
      <span className="nf-set-row-text"><span className="nf-set-row-title">{label}</span></span>
      <Switch.Control className="nf-switch"><Switch.Thumb /></Switch.Control>
    </Switch>
  );
}

export default function Experiments({ visible }) {
  const { t } = useTranslation();
  const state = useStore(backlogState);
  const [prompt, setPrompt] = useState(null);
  const { phase, busy, hasPlan, hasResult, auto, enabled, error, configured, online,
    total = 0, changed = 0, indexed = 0, candidates = 0, batches = 0, completed = 0,
    groups = 0, collapsed = 0, provider, origin } = state;
  const indexing = phase === "indexing";
  const active = indexing || phase === "running";
  const locked = !!busy || active || phase === "loading";
  const empty = candidates === 0 && batches === 0;
  const resume = (phase === "failed" || phase === "paused") && hasPlan && completed < batches;
  const unavailable = !configured ? t("backlog.setup") : !online ? t("backlog.offline") : null;
  const plan = t("backlog.plan", { candidates, batches });
  const service = t("backlog.service", { provider: provider || "—", origin: origin || "—" });
  const runLabel = t(empty ? "backlog.finish" : phase === "ready" ? "backlog.run" : "backlog.resume");
  const ask = (title, message, action, danger = false) => setPrompt({ state, title, message, action, danger });
  const askAI = (title, lines, action) => setPrompt({ state, title, action,
    message: [...lines, t("backlog.consent")],
    details: { label: t("today.detailsLabel"), text: t("backlog.consentDetails") },
  });
  // Consent is valid only for the displayed plan and service, while this page is open.
  if (prompt && (!visible || prompt.state !== state)) setPrompt(null);

  return (
    <>
      <ItemWrapper>
        <SettingRow label={t("backlog.feature")} description={t("backlog.description")} />
        <div className="nf-field-row tabular-nums" data-backlog-phase={phase}>
          <div role="status" className="nf-set-row-text">
            <span className="nf-set-row-title">{t(`backlog.${phase}`)}</span>
            {indexing && <span>{t("backlog.index", { indexed, total })}</span>}
            {!indexing && hasPlan && <>
              <span>{t("backlog.range", { total, changed })}</span>
              <span>{plan}</span>
              {batches > 0 && <span>{t("backlog.progress", { completed, batches })}</span>}
              {state.reviewFrom != null && <span className="nf-set-row-sub">{t("backlog.addedReview", { count: batches - state.reviewFrom })}</span>}
              {completed > 0 && <span className="nf-set-row-sub">{t("backlog.saved", { batch: completed, groups: state.lastMatches })}</span>}
            </>}
            {hasResult && <span>{t("backlog.result", { groups, collapsed })}</span>}
            {!active && <MergeStats stats={state.runStats} />}
            {state.lastOutput && !indexing && <span className="nf-set-row-sub [overflow-wrap:anywhere]">
              {t("backlog.latest", { count: state.lastOutput.batch })} <code dir="ltr">{state.lastOutput.sample}</code>
            </span>}
          </div>
          {visible && phase === "running" && <BacklogProgress />}
          {error && error !== t(`backlog.${phase}`) && <p role="alert" className="nextflux-dialog-error">{error}</p>}
          {resume && <span className="nf-set-row-sub">{t("backlog.resumeAt", { count: completed + 1 })}</span>}
          {resume && state.pendingWidth && <span className="nf-set-row-sub">{t("backlog.savedStage", { width: state.pendingWidth })}</span>}
          {hasPlan && !active && !empty && unavailable && <p className="nf-set-row-sub">{unavailable}</p>}
          <div className="flex flex-wrap gap-x-2">
            {active ? (
              <button type="button" className="nf-action" data-backlog-action="pause"
                onClick={() => pauseBacklog()}>{t("backlog.pause")}</button>
            ) : hasPlan ? (
              <>
                <button type="button" className="nf-action" data-backlog-action="run"
                  disabled={locked || (!empty && !!unavailable)}
                  onClick={() => empty ? ask(runLabel, [plan, t("backlog.noRequest")], runBacklog)
                    : askAI(runLabel, [plan, service], runBacklog)}>
                  {runLabel}
                </button>
                {resume && <button type="button" className="nf-action" data-tone="neutral" data-backlog-action="smaller"
                  disabled={locked || !!unavailable}
                  onClick={() => askAI(t("backlog.smaller"), [t("backlog.smallHint", { count: completed + 1 }), service], retrySmaller)}>
                  {t("backlog.smaller")}
                </button>}
                <button type="button" className="nf-action" data-tone="neutral" data-backlog-action="discard" disabled={locked}
                  onClick={() => ask(t("backlog.discard"), [t("backlog.discardHint")], discardBacklog, true)}>
                  {t("backlog.discard")}
                </button>
              </>
            ) : phase !== "loading" && !state.invalid && (
              <>
                <button type="button" className="nf-action" data-backlog-action="scan" disabled={locked}
                  onClick={() => prepareBacklog(!hasResult)}>{t(hasResult ? "backlog.increment" : "backlog.scan")}</button>
                {hasResult && <button type="button" className="nf-action" data-tone="neutral" data-backlog-action="full"
                  disabled={locked} onClick={() => prepareBacklog(true)}>{t("backlog.full")}</button>}
              </>
            )}
          </div>
        </div>
      </ItemWrapper>
      {hasResult && <ItemWrapper footer={t("backlog.autoHint")}>
        <Toggle action="show" label={t("backlog.show")} checked={enabled} disabled={locked} onChange={setBacklogEnabled} />
        <Toggle action="auto" label={t("backlog.auto")} checked={auto} disabled={locked || (!auto && !configured)}
          onChange={(value) => value
            ? askAI(t("backlog.auto"), [service, t("backlog.autoHint")], () => setBacklogAuto(true))
            : setBacklogAuto(false)} />
      </ItemWrapper>}
      {(hasResult || error || phase === "failed") && <ItemWrapper>
        <button type="button" className="nf-set-row nf-set-action nf-action" data-tone="danger"
          data-backlog-action="clear" disabled={locked}
          onClick={() => ask(t("backlog.clear"), [t("backlog.clearHint")], clearBacklog, true)}>
          {t("backlog.clear")}
        </button>
      </ItemWrapper>}
      {prompt && visible && prompt.state === state && <CustomAlertDialog isOpen title={prompt.title}
        details={prompt.details}
        status={prompt.danger ? "danger" : "warning"} confirmVariant={prompt.danger ? "danger" : "primary"}
        content={prompt.message.map((line, index) => <span className="block mb-2 [overflow-wrap:anywhere]" key={index}>{line}</span>)}
        cancelText={t("common.cancel")} confirmText={t("common.confirm")} onClose={() => setPrompt(null)}
        onConfirm={() => { if (backlogState.get() === prompt.state) prompt.action(); }} />}
    </>
  );
}
