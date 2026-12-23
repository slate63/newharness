import type { Start, StartRun } from "@newharness/protocol";
import { useEffect, useState } from "react";
import { call, explain } from "../state/calls.ts";
import { routeAddress } from "../state/route.ts";
import { starts } from "../state/starts.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Dialog } from "../ui/dialog.tsx";
import { formatFull } from "../ui/format.ts";
import { Loading, Notice } from "../ui/parts.tsx";
import { StateMark, type StateShape } from "../ui/state-mark.tsx";

const words = strings.starts;
const shapes: Record<StartRun["state"], StateShape> = { started: "busy", waiting: "waiting", finished: "ready", nothing: "ready", skipped: "off", missed: "off", refused: "failed", failed: "failed" };

/** The last runs of a start, the newest first. It follows what goes on while it is open. */
export function StartHistory({ start: { id, name }, onClose }: { start: Start; onClose: () => void }) {
  const [runs, setRuns] = useState<StartRun[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // A new list whenever a run began or ended.
  const now = useStore(starts);
  useEffect(() => {
    let wanted = true;
    call("starts.history", { id }).then((found) => { if (wanted) { setRuns(found); setProblem(null); } }, (error: unknown) => { if (wanted) setProblem(explain(error)); });
    return () => { wanted = false; };
  }, [id, now]);
  return (
    <Dialog wide title={words.historyOf(name)} onClose={onClose}>
      <p className="help">{words.historyHelp}</p>
      {problem && <Notice tone="error">{problem}</Notice>}
      {!runs ? !problem && <Loading /> : runs.length === 0 ? <p className="empty">{words.noRuns}</p> : <ul className="rows start-runs">{runs.map((run) => <Run key={run.id} run={run} />)}</ul>}
    </Dialog>
  );
}

function Run({ run: { at, state, reason, conversationId, content } }: { run: StartRun }) {
  return (
    <li>
      <p className="facts"><StateMark shape={shapes[state]} label={words.states[state]} /><span>{formatFull(at)}</span>{conversationId && <a href={routeAddress({ screen: "conversation", id: conversationId })}>{words.openRun}</a>}</p>
      {reason && <p className={state === "failed" ? "problem" : "help"}>{reason}</p>}
      {content !== null && <details><summary>{words.brought}</summary><pre tabIndex={0}>{content}</pre></details>}
    </li>
  );
}
