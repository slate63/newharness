import type { GitHost } from "@newharness/protocol";
import { useMemo } from "react";
import { connectors } from "../state/connectors.ts";
import { routeAddress } from "../state/route.ts";
import { useStore } from "../state/store.ts";
import { useWorkspace, workspaces } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { SelectField, TextField } from "../ui/field.tsx";
import { Notice } from "../ui/parts.tsx";
import { changeEvery, planProblem, type Every, type Plan } from "./plan.ts";
import { describePlan, weekdayName } from "./plan-words.ts";
import { everyWatched, leastMinutes, mostMinutes, savedHostOf, type StartForm, type Watched, watchable, within } from "./start-form.ts";

const words = strings.starts;
const rhythms: Every[] = ["day", "weekday", "week", "hour", "custom"];
/** Monday first, as most calendars show it. */
const week = [1, 2, 3, 4, 5, 6, 0];
const checks = Object.keys(words.checks) as StartForm["check"][];

type Props = { form: StartForm; hosts: readonly GitHost[]; onChange: (change: Partial<StartForm>) => void };

/** What belongs to the chosen way of starting. */
export function WhenFields(props: Props) {
  const { form, onChange } = props;
  switch (form.when) {
    case "repeat": return <Repeat {...props} />;
    case "once": return <TextField label={words.at} help={words.atHelp(Intl.DateTimeFormat().resolvedOptions().timeZone.replaceAll("_", " "))} type="datetime-local" value={form.at} onChange={(at) => onChange({ at })} />;
    case "address": return <Address {...props} />;
    case "feed": return <><TextField label={words.feed} help={words.feedHelp} type="url" value={form.url} onChange={(url) => onChange({ url })} maxLength={2000} spellCheck={false} autoComplete="off" /><Often {...props} /></>;
    case "git": return <Repository {...props} />;
    case "mail": return <Mail {...props} />;
    case "files": return <Files {...props} />;
  }
}

function NumberField({ label, help, value, least, most, onChange }: { label: string; help?: string; value: string; least: number; most: number; onChange: (value: string) => void }) {
  return <TextField label={label} help={help} inputMode="numeric" value={value} onChange={onChange} problem={within(value, least, most) ? null : strings.server.number(String(least), String(most))} />;
}
const Often = ({ form, hosts, onChange }: Props) => <NumberField label={words.every} help={words.firstLook} value={form.every} least={leastMinutes(form, hosts)} most={mostMinutes} onChange={(every) => onChange({ every })} />;

function Repeat({ form: { plan, timeZone }, onChange }: Props) {
  const jobWords = strings.jobs, problem = planProblem(plan);
  const zones = useMemo(() => [...new Set(["UTC", timeZone, ...Intl.supportedValuesOf("timeZone")])].sort(), [timeZone]);
  const set = (next: Plan): void => onChange({ plan: next });
  return (
    <>
      <div className="grid-three">
        <SelectField label={jobWords.every} value={plan.every} onChange={(value) => set(changeEvery(plan, value as Every))}>{rhythms.map((each) => <option key={each} value={each}>{jobWords.rhythms[each]}</option>)}</SelectField>
        {"time" in plan && <TextField label={jobWords.time} type="time" value={plan.time} onChange={(time) => set({ ...plan, time })} />}
        {plan.every === "hour" && <TextField label={jobWords.minute} type="number" min={0} max={59} value={Number.isNaN(plan.minute) ? "" : plan.minute} onChange={(value) => set({ every: "hour", minute: value === "" ? Number.NaN : Number(value) })} />}
        {plan.every === "custom" && <TextField label={jobWords.cron} help={jobWords.cronHelp} className="mono" value={plan.cron} onChange={(cron) => set({ every: "custom", cron })} spellCheck={false} autoComplete="off" maxLength={100} />}
        <SelectField label={jobWords.timeZone} value={timeZone} onChange={(zone) => onChange({ timeZone: zone })}>{zones.map((zone) => <option key={zone} value={zone}>{zone.replaceAll("_", " ")}</option>)}</SelectField>
      </div>
      {plan.every === "week" && (
        <fieldset className="choices">
          <legend>{jobWords.days}</legend>
          <div className="day-list">
            {week.map((day) => <label key={day} className="radio"><input type="checkbox" checked={plan.days.includes(day)} onChange={(event) => set({ ...plan, days: event.target.checked ? [...plan.days, day] : plan.days.filter((each) => each !== day) })} />{weekdayName(day)}</label>)}
          </div>
        </fieldset>
      )}
      <p className="plan-said" role="status">{problem ? jobWords.planProblems[problem] : describePlan(plan)}</p>
    </>
  );
}

function Address({ form: { check, perHour }, onChange }: Props) {
  return (
    <div className="grid-two">
      <SelectField label={words.check} value={check} onChange={(next) => onChange({ check: next as StartForm["check"] })}>{checks.map((each) => <option key={each} value={each}>{words.checks[each]}</option>)}</SelectField>
      <NumberField label={words.perHour} help={words.perHourHelp} value={perHour} least={1} most={60} onChange={(next) => onChange({ perHour: next })} />
    </div>
  );
}

function Repository(props: Props) {
  const { form: { repository, what, branch }, hosts, onChange } = props;
  const host = savedHostOf(repository, hosts), told = watchable(host);
  const tick = (each: Watched, on: boolean): void => onChange({ what: everyWatched.filter((one) => (one === each ? on : what.includes(one))) });
  return (
    <>
      <TextField label={words.repository} help={!repository.trim() ? words.repositoryHelp : host ? words.usesAccount(host.userName, new URL(host.address).host) : words.noAccount} type="url" value={repository} onChange={(next) => onChange({ repository: next })} maxLength={500} spellCheck={false} autoComplete="off" />
      <fieldset className="choices">
        <legend>{words.watch}</legend>
        <div className="day-list">{everyWatched.map((each) => <label key={each} className="radio"><input type="checkbox" disabled={!told.includes(each)} checked={told.includes(each) && what.includes(each)} onChange={({ target }) => tick(each, target.checked)} />{words.watched[each]}</label>)}</div>
        {host && told.length < everyWatched.length && <p className="help">{words.notTold(strings.pulls.kinds[host.kind])}</p>}
      </fieldset>
      <div className="grid-two">
        <TextField label={words.branch} help={words.branchHelp} value={branch} onChange={(next) => onChange({ branch: next })} maxLength={200} spellCheck={false} autoCapitalize="none" autoComplete="off" />
        <Often {...props} />
      </div>
    </>
  );
}

function Mail(props: Props) {
  const { form: { accountId, folder, from, subject }, onChange } = props;
  const list = useStore(connectors, (state) => state.list) ?? [];
  const accounts = list.filter(({ transport }) => transport.type === "account" && transport.mail !== null);
  if (accounts.length === 0 && !accountId) return <Notice action={<a href={routeAddress({ screen: "connectors", id: null })}>{words.toAccounts}</a>}>{words.noMail}</Notice>;
  return (
    <>
      <div className="grid-two">
        <SelectField label={words.account} value={accountId} onChange={(next) => onChange({ accountId: next })}>
          <option value="">{words.chooseAccount}</option>
          {accountId && !accounts.some(({ id }) => id === accountId) && <option value={accountId}>{words.accountGone}</option>}
          {accounts.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </SelectField>
        <TextField label={words.folder} value={folder} onChange={(next) => onChange({ folder: next })} maxLength={300} autoComplete="off" />
        <TextField label={words.from} help={words.optional} value={from} onChange={(next) => onChange({ from: next })} maxLength={300} autoComplete="off" />
        <TextField label={words.subject} help={words.optional} value={subject} onChange={(next) => onChange({ subject: next })} maxLength={300} autoComplete="off" />
      </div>
      <Often {...props} />
    </>
  );
}

function Files({ form: { watched, pattern, settle }, onChange }: Props) {
  const list = useStore(workspaces, (state) => state.list) ?? [];
  const workspace = useWorkspace(watched);
  if (list.length === 0 && !watched) return <Notice action={<a href={routeAddress({ screen: "workspaces", id: null })}>{strings.workspaces.title}</a>}>{words.noWorkspace}</Notice>;
  return (
    <>
      <SelectField label={words.watchedWorkspace} help={workspace && (workspace.offered ? words.filesOffered : words.filesHere)} value={watched} onChange={(next) => onChange({ watched: next })}>
        <option value="">{words.chooseWorkspace}</option>
        {watched && !workspace && <option value={watched}>{strings.jobs.workspaceGone}</option>}
        {list.filter(({ held }) => !held).map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </SelectField>
      <div className="grid-two">
        <TextField label={words.pattern} help={words.patternHelp} value={pattern} onChange={(next) => onChange({ pattern: next })} maxLength={300} spellCheck={false} autoCapitalize="none" autoComplete="off" />
        <NumberField label={words.settle} help={words.settleHelp} value={settle} least={5} most={3600} onChange={(next) => onChange({ settle: next })} />
      </div>
    </>
  );
}
