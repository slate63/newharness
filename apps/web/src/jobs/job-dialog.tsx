import { useState } from "react";
import { attempt, call } from "../state/calls.ts";
import { putJob } from "../state/jobs.ts";
import { workspaces } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { resolveWorkspace, usualWorkspace } from "../workspaces/workspace-select.tsx";
import { WorkFields, workLimits, workProblem, type Work } from "./work-fields.tsx";

const words = strings.jobs;
export const emptyWork = (): Work => ({ title: "", prompt: "", workspace: usualWorkspace(workspaces.get().list ?? []), ownCopy: false, mode: "ask", model: null, turns: "", minutes: "", web: false });

export function JobDialog({ onClose }: { onClose: () => void }) {
  const [work, setWork] = useState(emptyWork);
  const [busy, setBusy] = useState(false);
  const blocked = busy ? strings.chat.sending : workProblem(work);
  const change = (next: Partial<Work>): void => setWork((previous) => ({ ...previous, ...next }));
  const start = async (): Promise<void> => {
    setBusy(true);
    const started = await attempt(async () => {
      const workspaceId = await resolveWorkspace(work.workspace);
      change({ workspace: workspaceId });
      putJob(await call("jobs.create", { prompt: work.prompt, workspaceId, mode: work.mode, ...(work.ownCopy && { ownCopy: true }), limits: workLimits(work), ...(work.title.trim() && { title: work.title.trim() }), ...(work.model && { model: work.model }), ...(work.web && { web: true }) }));
      return true;
    });
    setBusy(false);
    if (started) onClose();
  };
  return (
    <Dialog wide title={words.start} onClose={onClose}>
      <form onSubmit={(event) => { event.preventDefault(); if (!blocked) void start(); }}>
        <WorkFields work={work} titleLabel={words.title} titleHelp={words.titleHelp} onChange={change} />
        <div className="dialog-actions dialog-actions-stay">
          <Button onClick={onClose}>{strings.cancel}</Button>
          <Button type="submit" look="primary" needsServer blocked={blocked}>{words.startAction}</Button>
        </div>
      </form>
    </Dialog>
  );
}
