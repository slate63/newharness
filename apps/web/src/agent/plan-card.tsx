import type { CommentTarget } from "@newharness/protocol";
import { useState } from "react";
import { attempt, call } from "../state/calls.ts";
import { openComment } from "../state/comments.ts";
import { strings } from "../strings.ts";
import { IconButton } from "../ui/button.tsx";
import { ActionButton } from "../ui/parts.tsx";
import { ModeChoice } from "./modes.tsx";

const words = strings.agent;
type Mode = "ask" | "accept-edits" | "auto-run";
const modes: Mode[] = ["ask", "accept-edits", "auto-run"];

/** After a reply in plan mode: carry it out, in the mode chosen here. A comment on a part of it or another message keeps planning. */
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

/** Stands beside a part of the plan. */
export const CommentOnPart = ({ target }: { target: CommentTarget }) => <IconButton small icon="comment" className="comment-on-part" label={strings.comments.partAt(target.from, target.to)} hint={strings.comments.part} onClick={() => openComment(target)} />;
