import type { Job } from "@newharness/protocol";
import { Markdown } from "../markdown/markdown.tsx";
import { go } from "../state/route.ts";
import { strings } from "../strings.ts";
import { Notice } from "../ui/parts.tsx";
import { JobControls, JobMark } from "./job-controls.tsx";

const words = strings.jobs;

/** Above a conversation that is a job: how it stands, how far it may go, and what can be done with it. */
export function JobBar({ job }: { job: Job }) {
  return (
    <section className="job-bar" aria-label={words.one}>
      <div className="job-line">
        <span role="status"><JobMark job={job} /></span>
        <span className="help">{words.limits(job.limits.turns, job.limits.minutes)}</span>
        <JobControls job={job} onDeleted={() => go({ screen: "jobs" })} />
      </div>
      {job.problem && <Notice tone={job.state === "failed" ? "error" : "warn"}>{job.problem}</Notice>}
      {job.summary && <details><summary>{words.summary}</summary><Markdown text={job.summary} /></details>}
    </section>
  );
}
