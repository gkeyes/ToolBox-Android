import { useStore } from "@nanostores/react";
import { useTranslation } from "react-i18next";
import { ItemWrapper, SwitchItem } from "@/components/ui/settingItem.jsx";
import { aiJobs, aiNoticeBlocked, aiRuntime, stopAiJob } from "@/toolbox/ai-jobs.js";

export default function AiTasks({ settings }) {
  const { t } = useTranslation();
  const jobs = useStore(aiJobs);
  const background = useStore(aiRuntime);
  const blocked = useStore(aiNoticeBlocked);
  return <ItemWrapper title={t("aiJobs.title")} footer={t("aiJobs.footer")}>
    {jobs.length > 0 && <div className="nf-field-row" data-ai-jobs={jobs.length}>
      <span className="nf-set-row-sub" role="status">{t(`aiJobs.${background}`)}</span>
      {jobs.map(job => <div className="flex items-center justify-between gap-2" key={job.id}>
        <span className="nf-set-row-text min-w-0">
          <span className="nf-set-row-title">{t(`aiJobs.${job.kind}`)}</span>
          {job.label && <span className="nf-set-row-sub line-clamp-2 [overflow-wrap:anywhere]">{job.label}</span>}
        </span>
        <button type="button" className="nf-action shrink-0" data-tone="neutral" data-stop-ai={job.kind}
          disabled={job.stopping} onClick={() => stopAiJob(job.id)}>
          {t(job.stopping ? "aiJobs.stopping" : job.kind === "bulk" ? "backlog.pause" : "aiJobs.stop")}
        </button>
      </div>)}
    </div>}
    {!jobs.length && background === "releaseFailed" && <p className="nf-field-row" role="alert">{t("aiJobs.releaseFailed")}</p>}
    <SwitchItem label={t("aiJobs.keep")} description={t("aiJobs.keepHint")}
      settingName="aiBackground" settingValue={settings.aiBackground === true} />
    <SwitchItem label={t("aiJobs.notify")} description={t(blocked ? "aiJobs.blocked" : "aiJobs.notifyHint")}
      settingName="aiCompletionAlerts" settingValue={settings.aiCompletionAlerts === true} />
  </ItemWrapper>;
}
