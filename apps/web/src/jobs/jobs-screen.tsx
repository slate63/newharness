import type { Job } from "@newharness/protocol";
import { useState } from "react";
import { speakableText } from "../conversation/history.ts";
import { ScreenHead } from "../conversation/conversation-screen.tsx";
import { useCommandsProblem } from "../skills/facts.tsx";
import { jobs, moveJob } from "../state/jobs.ts";
import { routeAddress } from "../state/route.ts";
import { useStore } from "../state/store.ts";
import { useWorkspace } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { Button, IconButton } from "../ui/button.tsx";
import { formatWhen } from "../ui/format.ts";
import { Loading } from "../ui/parts.tsx";
import { JobControls, JobMark } from "./job-controls.tsx";
import { JobDialog } from "./job-dialog.tsx";
import { StartsPart } from "./starts-part.tsx";
import { groupJobs } from "./states.ts";

const words = strings.jobs;

export function JobsScreen() {
  const { list } = useStore(jobs);
  const [starting, setStarting] = useState(false);
  const noCommands = useCommandsProblem();
  return (
    <>
      <ScreenHead title={words.screen} />
      <div className="screen-body">
        <p>{words.lead}</p>
        {noCommands && <p className="help">{noCommands}</p>}
        <div className="row-actions">
          <Button look="primary" icon="plus" needsServer onClick={() => setStarting(true)}>{words.start}</Button>
        </div>
        {!list ? <Loading /> : <JobGroups list={list} />}
        <StartsPart />
      </div>
      {starting && <JobDialog onClose={() => setStarting(false)} />}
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
