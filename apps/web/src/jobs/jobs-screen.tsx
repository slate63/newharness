import type { Job, Schedule } from "@newharness/protocol";
import { useState } from "react";
import { speakableText } from "../conversation/history.ts";
import { ScreenHead } from "../conversation/conversation-screen.tsx";
import { useSandboxProblem } from "../skills/facts.tsx";
import { attempt, call } from "../state/calls.ts";
import { jobs, moveJob, putJob, putSchedule } from "../state/jobs.ts";
import { routeAddress } from "../state/route.ts";
import { useStore } from "../state/store.ts";
import { useWorkspace } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { Button, IconButton } from "../ui/button.tsx";
import { ConfirmDialog } from "../ui/dialog.tsx";
import { Switch } from "../ui/field.tsx";
import { formatFull, formatWhen } from "../ui/format.ts";
import { ActionButton, Loading } from "../ui/parts.tsx";
import { JobControls, JobMark } from "./job-controls.tsx";
import { JobDialog } from "./job-dialog.tsx";
import { fromCron } from "./plan.ts";
import { describePlan } from "./plan-words.ts";
import { ScheduleDialog } from "./schedule-dialog.tsx";
import { groupJobs } from "./states.ts";

const words = strings.jobs;

export function JobsScreen() {
  const { list, schedules } = useStore(jobs);
  const [dialog, setDialog] = useState<"job" | "schedule" | null>(null);
  const noSandbox = useSandboxProblem();
  return (
    <>
      <ScreenHead title={words.screen} />
      <div className="screen-body">
        <p>{words.lead}</p>
        {noSandbox && <p className="help">{noSandbox}</p>}
        <div className="row-actions">
          <Button look="primary" icon="plus" needsServer onClick={() => setDialog("job")}>{words.start}</Button>
          <Button icon="plus" needsServer onClick={() => setDialog("schedule")}>{words.newSchedule}</Button>
        </div>
        {!list ? <Loading /> : <JobGroups list={list} />}
        <section aria-label={words.schedules}>
          <h2 className="group-title">{words.schedules}</h2>
          {!schedules ? <Loading /> : schedules.length === 0 ? <p className="empty">{words.noSchedules}</p> : <ul className="rows">{schedules.map((schedule) => <ScheduleRow key={schedule.id} schedule={schedule} />)}</ul>}
        </section>
      </div>
      {dialog === "job" && <JobDialog onClose={() => setDialog(null)} />}
      {dialog === "schedule" && <ScheduleDialog schedule={null} onClose={() => setDialog(null)} />}
    </>
  );
}

function JobGroups({ list }: { list: Job[] }) {
  if (list.length === 0) return <p className="empty">{words.none}</p>;
  return groupJobs(list).map((group) => (
    <section key={group.key} aria-label={words.groups[group.key]}>
      <h2 className="group-title">{words.groups[group.key]}</h2>
      <ul className="rows">{group.list.map((job) => <JobRow key={job.id} job={job} queued={group.key === "queued" ? group.list.length : 0} />)}</ul>
    </section>
  ));
}

function JobRow({ job, queued }: { job: Job; queued: number }) {
  const workspace = useWorkspace(job.workspaceId);
  const { id, title, position, problem, summary, scheduleId } = job;
  const when = job.endedAt ? words.ended(formatWhen(job.endedAt)) : job.startedAt ? words.started(formatWhen(job.startedAt)) : words.added(formatWhen(job.createdAt));
  return (
    <li className="row-card">
      <div className="row-main">
        <h3><a href={routeAddress({ screen: "conversation", id: job.conversationId })}>{title}</a></h3>
        <p className="facts"><JobMark job={job} />{job.kind === "chat" ? <span>{words.chat}</span> : <><span>{workspace?.name ?? words.workspaceGone}</span><span>{strings.agent.modes[job.mode]}</span></>}<span>{when}</span>{scheduleId && <span>{words.fromSchedule}</span>}</p>
        {problem ? <p className="problem">{problem}</p> : summary && <p className="skill-text help">{speakableText(summary, strings.code.text)}</p>}
      </div>
      {position !== null && queued > 1 && (
        <span className="row-actions">
          <IconButton small icon="up" label={words.up(title)} needsServer blocked={position === 1 ? words.first : null} onClick={() => void moveJob(id, position - 1)} />
          <IconButton small icon="down" label={words.down(title)} needsServer blocked={position === queued ? words.last : null} onClick={() => void moveJob(id, position + 1)} />
        </span>
      )}
      <JobControls job={job} />
    </li>
  );
}

function ScheduleRow({ schedule }: { schedule: Schedule }) {
  const [dialog, setDialog] = useState<"edit" | "delete" | null>(null);
  const workspace = useWorkspace(schedule.workspaceId);
  const lastJob = useStore(jobs, (state) => state.list?.find((job) => job.id === schedule.lastJobId) ?? null);
  const { id, name, enabled, cron, timeZone, nextRunAt, lastRunAt } = schedule;
  const setEnabled = (on: boolean): Promise<unknown> => attempt(async () => {
    const { prompt, workspaceId, mode, model, limits } = schedule;
    putSchedule(await call("schedules.save", { id, name, prompt, workspaceId, mode, model, limits, cron, timeZone, enabled: on }));
  });
  const remove = async (): Promise<void> => {
    await attempt(() => call("schedules.delete", { id }));
    setDialog(null);
  };
  return (
    <li className="row-card">
      <div className="row-main">
        <h3>{name}</h3>
        <p>{describePlan(fromCron(cron))} <span className="help">({timeZone.replaceAll("_", " ")})</span></p>
        <p className="facts">
          <span>{enabled && nextRunAt ? words.next(formatFull(nextRunAt)) : words.off}</span><span>{workspace?.name ?? words.workspaceGone}</span><span>{strings.agent.modes[schedule.mode]}</span>
          {lastRunAt && <span>{lastJob ? <a href={routeAddress({ screen: "conversation", id: lastJob.conversationId })}>{words.lastRun(formatWhen(lastRunAt))}</a> : words.lastRun(formatWhen(lastRunAt))}</span>}
        </p>
      </div>
      <div className="row-actions">
        <ActionButton small aria-label={`${words.runNow}: ${name}`} action={() => attempt(async () => putJob(await call("schedules.runNow", { id })))}>{words.runNow}</ActionButton>
        <Button small needsServer aria-label={`${strings.edit}: ${name}`} onClick={() => setDialog("edit")}>{strings.edit}</Button>
        <Button small needsServer aria-label={`${words.delete}: ${name}`} onClick={() => setDialog("delete")}>{words.delete}</Button>
        <Switch hideLabel label={words.use(name)} checked={enabled} onChange={setEnabled} />
      </div>
      {dialog === "edit" && <ScheduleDialog schedule={schedule} onClose={() => setDialog(null)} />}
      {dialog === "delete" && <ConfirmDialog danger title={words.deleteSchedule} text={words.deleteScheduleText(name)} action={words.delete} onClose={() => setDialog(null)} onConfirm={() => void remove()} />}
    </li>
  );
}
