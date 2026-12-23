import type { Schedule } from "@newharness/protocol";
import { useMemo, useState } from "react";
import { attempt, call } from "../state/calls.ts";
import { putSchedule } from "../state/jobs.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { SelectField, Switch, TextField } from "../ui/field.tsx";
import { resolveWorkspace } from "../workspaces/workspace-select.tsx";
import { emptyWork } from "./job-dialog.tsx";
import { changeEvery, fromCron, planProblem, toCron, type Every, type Plan } from "./plan.ts";
import { describePlan, weekdayName } from "./plan-words.ts";
import { WorkFields, workLimits, workProblem, type Work } from "./work-fields.tsx";

const words = strings.jobs;
const rhythms: Every[] = ["day", "weekday", "week", "hour", "custom"];
/** Monday first, as most calendars show it. */
const week = [1, 2, 3, 4, 5, 6, 0];

export function ScheduleDialog({ schedule, onClose }: { schedule: Schedule | null; onClose: () => void }) {
  const [work, setWork] = useState<Work>(() => (schedule
    ? { title: schedule.name, prompt: schedule.prompt, workspace: schedule.workspaceId, mode: schedule.mode, model: schedule.model, turns: String(schedule.limits.turns), minutes: String(schedule.limits.minutes), web: schedule.web ?? false }
    : emptyWork()));
  const [plan, setPlan] = useState<Plan>(() => (schedule ? fromCron(schedule.cron) : { every: "weekday", time: "09:00" }));
  const [timeZone, setTimeZone] = useState(schedule?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [enabled, setEnabled] = useState(schedule?.enabled ?? true);
  const [busy, setBusy] = useState(false);
  const problem = planProblem(plan);
  const blocked = busy ? strings.saving : !work.title.trim() ? strings.passwords.required : (workProblem(work) ?? (problem ? words.planProblems[problem] : null));
  const change = (next: Partial<Work>): void => setWork((previous) => ({ ...previous, ...next }));
  const save = async (): Promise<void> => {
    setBusy(true);
    const saved = await attempt(async () => {
      const workspaceId = await resolveWorkspace(work.workspace);
      change({ workspace: workspaceId });
      putSchedule(await call("schedules.save", { ...(schedule && { id: schedule.id }), name: work.title.trim(), prompt: work.prompt, workspaceId, mode: work.mode, model: work.model, limits: workLimits(work), enabled, cron: toCron(plan), timeZone, ...(work.web !== (schedule?.web ?? false) && { web: work.web }) }));
      return true;
    });
    setBusy(false);
    if (saved) onClose();
  };
  return (
    <Dialog wide title={schedule ? words.editSchedule : words.newSchedule} onClose={onClose}>
      <form onSubmit={(event) => { event.preventDefault(); if (!blocked) void save(); }}>
        <PlanFields plan={plan} timeZone={timeZone} onPlan={setPlan} onTimeZone={setTimeZone} />
        <p className="plan-said" role="status">{problem ? words.planProblems[problem] : describePlan(plan)}</p>
        <WorkFields work={work} titleLabel={words.scheduleName} onChange={change} />
        <Switch label={words.enabled} help={words.enabledHelp} needsServer={false} checked={enabled} onChange={setEnabled} />
        <div className="dialog-actions dialog-actions-stay">
          <Button onClick={onClose}>{strings.cancel}</Button>
          <Button type="submit" look="primary" needsServer blocked={blocked}>{strings.save}</Button>
        </div>
      </form>
    </Dialog>
  );
}

function PlanFields({ plan, timeZone, onPlan, onTimeZone }: { plan: Plan; timeZone: string; onPlan: (plan: Plan) => void; onTimeZone: (zone: string) => void }) {
  const zones = useMemo(() => [...new Set(["UTC", timeZone, ...Intl.supportedValuesOf("timeZone")])].sort(), [timeZone]);
  return (
    <>
      <div className="grid-three">
        <SelectField label={words.every} value={plan.every} onChange={(value) => onPlan(changeEvery(plan, value as Every))}>{rhythms.map((each) => <option key={each} value={each}>{words.rhythms[each]}</option>)}</SelectField>
        {"time" in plan && <TextField label={words.time} type="time" value={plan.time} onChange={(time) => onPlan({ ...plan, time })} />}
        {plan.every === "hour" && <TextField label={words.minute} type="number" min={0} max={59} value={Number.isNaN(plan.minute) ? "" : plan.minute} onChange={(value) => onPlan({ every: "hour", minute: value === "" ? Number.NaN : Number(value) })} />}
        {plan.every === "custom" && <TextField label={words.cron} help={words.cronHelp} className="mono" value={plan.cron} onChange={(cron) => onPlan({ every: "custom", cron })} spellCheck={false} autoComplete="off" maxLength={100} />}
        <SelectField label={words.timeZone} value={timeZone} onChange={onTimeZone}>{zones.map((zone) => <option key={zone} value={zone}>{zone.replaceAll("_", " ")}</option>)}</SelectField>
      </div>
      {plan.every === "week" && (
        <fieldset className="choices">
          <legend>{words.days}</legend>
          <div className="day-list">
            {week.map((day) => <label key={day} className="radio"><input type="checkbox" checked={plan.days.includes(day)} onChange={(event) => onPlan({ ...plan, days: event.target.checked ? [...plan.days, day] : plan.days.filter((each) => each !== day) })} />{weekdayName(day)}</label>)}
          </div>
        </fieldset>
      )}
    </>
  );
}
