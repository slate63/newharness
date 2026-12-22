import { useState } from "react";
import { attempt, call } from "../state/calls.ts";
import { strings } from "../strings.ts";
import { ActionButton } from "../ui/parts.tsx";
import { ModeChoice } from "./modes.tsx";

const words = strings.agent;
type Mode = "ask" | "accept-edits" | "auto-run";
const modes: Mode[] = ["ask", "accept-edits", "auto-run"];

/** After a reply in plan mode: carry it out, in the mode chosen here. Writing another message keeps planning. */
export function PlanCard({ id }: { id: string }) {
  const [mode, setMode] = useState<Mode>("ask");
  return (
    <section className="card" aria-label={words.planTitle}>
      <p className="card-title">{words.planTitle}</p>
      <p className="help">{words.planHelp}</p>
      <ModeChoice modes={modes} value={mode} onChange={(next) => next !== "plan" && setMode(next)} />
      <div className="card-actions"><ActionButton look="primary" action={() => attempt(() => call("conversations.approvePlan", { id, mode }))}>{words.approvePlan}</ActionButton></div>
    </section>
  );
}
