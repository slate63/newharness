import type { Job } from "@newharness/protocol";
import { useState } from "react";
import { attempt, call } from "../state/calls.ts";
import { changeJob, dropJob } from "../state/jobs.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog } from "../ui/dialog.tsx";
import { ActionButton } from "../ui/parts.tsx";
import { StateMark } from "../ui/state-mark.tsx";
import { DeleteCopyToo, useCopyToKeep } from "../workspaces/copies.tsx";
import { jobActions, jobShapes } from "./states.ts";

const words = strings.jobs;

export const JobMark = ({ job }: { job: Job }) => <StateMark shape={jobShapes[job.state]} label={job.state === "queued" && job.position !== null ? words.queuedAt(job.position) : words.states[job.state]} />;

export function JobControls({ job, onDeleted }: { job: Job; onDeleted?: () => void }) {
  const [asking, setAsking] = useState<"cancel" | "delete" | null>(null);
  const { id, title } = job;
  const copy = useCopyToKeep(job.conversationId);
  const [both, setBoth] = useState(false);
  const offered = jobActions(job.state);
  // A chat has no workspace that something could stay in.
  const [cancelText, deleteText] = job.kind === "chat" ? [words.cancelChatText, words.deleteChatText] : [words.cancelText, words.deleteText];
  const confirm = async (): Promise<void> => {
    if (asking === "cancel") await changeJob(call("jobs.cancel", { id }));
    else if (await attempt(async () => { await call("jobs.delete", { id }); if (copy && both) await call("workspaces.delete", { id: copy.id }); return true; })) {
      dropJob(id);
      onDeleted?.();
    }
    setAsking(null);
  };
  return (
    <span className="row-actions">
      {offered.includes("pause") && <ActionButton small aria-label={`${words.pause}: ${title}`} action={() => changeJob(call("jobs.pause", { id }))}>{words.pause}</ActionButton>}
      {offered.includes("resume") && <ActionButton small look="primary" aria-label={`${words.resume}: ${title}`} action={() => changeJob(call("jobs.resume", { id }))}>{words.resume}</ActionButton>}
      {offered.includes("cancel") && <Button small needsServer aria-label={`${words.cancel}: ${title}`} onClick={() => setAsking("cancel")}>{words.cancel}</Button>}
      {offered.includes("delete") && <Button small needsServer aria-label={`${words.delete}: ${title}`} onClick={() => setAsking("delete")}>{words.delete}</Button>}
      {asking && <ConfirmDialog danger title={asking === "cancel" ? words.cancelTitle : words.deleteTitle} text={(asking === "cancel" ? cancelText : deleteText)(title)} action={asking === "cancel" ? words.cancel : words.delete} onClose={() => setAsking(null)} onConfirm={() => void confirm()}>{asking === "delete" && copy && <DeleteCopyToo copy={copy} checked={both} onChange={setBoth} />}</ConfirmDialog>}
    </span>
  );
}
