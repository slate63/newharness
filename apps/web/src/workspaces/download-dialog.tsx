import type { LeaveOut, Result } from "@newharness/protocol";
import { useEffect, useState } from "react";
import { saveTicket } from "../host.ts";
import { attempt, call } from "../state/calls.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { ActionButton, Loading, Notice } from "../ui/parts.tsx";
import { SizeChoice, sizeLine } from "../ui/sizes.tsx";
import { crumbs } from "./names.ts";

const words = strings.files.sizes;

/** Says how much a workspace, or a folder in it, holds, and what of it can stay behind, before anything is packed. */
export function DownloadDialog({ id, path, onClose }: { id: string; /** "" for everything. */ path: string; onClose: () => void }) {
  const [sizes, setSizes] = useState<Result<"workspaces.sizes"> | null>(null);
  const [leaveOut, setLeaveOut] = useState<LeaveOut>([]);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let wanted = true;
    void attempt(() => call("workspaces.sizes", { id, path }), (text) => { if (wanted) setProblem(text); }).then((found) => { if (wanted && found) setSizes(found); });
    return () => { wanted = false; };
  }, [id, path]);
  const download = (): Promise<unknown> => {
    setProblem(null);
    return attempt(async () => {
      saveTicket((await call("workspaces.download", { id, path, leaveOut })).ticket);
      onClose();
    }, setProblem);
  };
  const name = crumbs(path).at(-1)?.name;
  return (
    <Dialog title={name === undefined ? strings.workspaces.downloadAll : words.folderTitle(name)} onClose={onClose}>
      {sizes ? (
        <>
          <p role="status">{sizeLine(sizes, leaveOut)}</p>
          <div><SizeChoice sizes={sizes} leaveOut={leaveOut} onChange={setLeaveOut} /></div>
          {sizes.busy && <Notice tone="warn">{words.busy}</Notice>}
          <p className="help">{words.again}</p>
        </>
      ) : problem === null && <Loading label={words.counting} />}
      {problem !== null && <Notice tone="error">{problem}</Notice>}
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <ActionButton look="primary" icon="down" blocked={sizes ? null : (problem ?? words.counting)} action={download}>{strings.workspaces.download}</ActionButton>
      </div>
    </Dialog>
  );
}
