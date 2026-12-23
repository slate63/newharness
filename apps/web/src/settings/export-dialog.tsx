import type { LeaveOut, Result, Sizes } from "@newharness/protocol";
import { useEffect, useState } from "react";
import { saveTicket } from "../host.ts";
import { attempt, call } from "../state/calls.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { formatBytes } from "../ui/format.ts";
import { ActionButton, Loading, Notice } from "../ui/parts.tsx";
import { SizeChoice, sizeLine } from "../ui/sizes.tsx";
import "../styles/export.css";

const words = strings.files.sizes;
type Counted = Result<"account.exportSizes">;

/** What is left of the whole without the workspaces that were unticked. */
function without(all: Counted, unticked: string[]): Sizes {
  const less = (part: "bytes" | "files" | "gitBytes" | "packageBytes") => all.workspaces.filter(({ id }) => unticked.includes(id)).reduce((left, each) => left - each[part], all[part]);
  return { bytes: less("bytes"), files: less("files"), gitBytes: less("gitBytes"), packageBytes: less("packageBytes"), whole: all.whole };
}

/** Says how much an export holds, and which workspaces and what of them can stay behind, before anything is packed. */
export function ExportDialog({ onClose }: { onClose: () => void }) {
  const [all, setAll] = useState<Counted | null>(null);
  const [unticked, setUnticked] = useState<string[]>([]);
  const [leaveOut, setLeaveOut] = useState<LeaveOut>([]);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let wanted = true;
    void attempt(() => call("account.exportSizes", {}), (text) => { if (wanted) setProblem(text); }).then((found) => { if (wanted && found) setAll(found); });
    return () => { wanted = false; };
  }, []);
  const save = (): Promise<unknown> => {
    setProblem(null);
    return attempt(async () => {
      // Without a choice the server takes all there are by then.
      const workspaces = unticked.length ? all?.workspaces.map(({ id }) => id).filter((id) => !unticked.includes(id)) : undefined;
      saveTicket((await call("account.export", { leaveOut, ...(workspaces && { workspaces }) })).ticket);
      showToast("info", strings.account.exportStarted);
      onClose();
    }, setProblem);
  };
  const sizes = all && without(all, unticked);
  return (
    <Dialog title={strings.account.exportAction} onClose={onClose}>
      {all && sizes ? (
        <>
          <p role="status">{sizeLine(sizes, leaveOut)}</p>
          {all.workspaces.length > 0 && (
            <fieldset className="export-workspaces">
              <legend>{strings.workspaces.title}</legend>
              {all.workspaces.map(({ id, name, bytes }) => (
                <label key={id} className="radio">
                  <input type="checkbox" checked={!unticked.includes(id)} onChange={(event) => setUnticked(event.target.checked ? unticked.filter((each) => each !== id) : [...unticked, id])} />
                  <span>{words.part(name, formatBytes(bytes))}</span>
                </label>
              ))}
            </fieldset>
          )}
          <div><SizeChoice sizes={sizes} leaveOut={leaveOut} onChange={setLeaveOut} /></div>
          <p className="help">{words.again}</p>
        </>
      ) : problem === null && <Loading label={words.counting} />}
      {problem !== null && <Notice tone="error">{problem}</Notice>}
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <ActionButton look="primary" icon="down" blocked={all ? null : (problem ?? words.counting)} action={save}>{strings.account.export}</ActionButton>
      </div>
    </Dialog>
  );
}
