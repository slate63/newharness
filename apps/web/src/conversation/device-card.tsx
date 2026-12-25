import type { Params, PendingRequest } from "@newharness/protocol";
import { useState } from "react";
import { strings } from "../strings.ts";
import { parseDiff } from "../ui/diff.ts";
import { DiffView } from "../ui/diff-view.tsx";
import { TextField } from "../ui/field.tsx";
import { formatFull, formatWhen } from "../ui/format.ts";
import { ActionButton } from "../ui/parts.tsx";

const words = strings.pending;
const there = strings.desktop;
type Waiting = Extract<PendingRequest, { kind: "device" }>;
type Asking = NonNullable<Waiting["asking"]>;

export const askingLine = ({ device: { name }, title }: Waiting, { answerable }: Asking): string => there.announce(name, title, answerable);

/** The view of a diff leaves out the lines that only name files, and the computer could put anything there. Then the text is shown as it is. */
function isShownWhole(diff: string): boolean {
  const lines = diff.replace(/\n$/, "").split("\n");
  return parseDiff(diff).length === lines.length && !lines.some((line) => line.startsWith("\\") && line !== "\\ No newline at end of file");
}

/** What a computer of the person asks them. The computer decides whether it can be answered here; its words are shown as text and nothing else. */
export function AskingThere({ request, asking, asker, reply }: { request: Waiting; asking: Asking; asker: string | undefined; reply: (answer: Params<"conversations.answer">["answer"]) => Promise<unknown> }) {
  const { title, device } = request;
  const { subject, subjectKind, since, answerable } = asking;
  const [feedback, setFeedback] = useState("");
  const named = (text: string): string => (asker ? `${text}. ${asker}` : text);
  return (
    <div className="card" role="group" aria-label={named(there.asking(device.name))}>
      <p className="card-kicker" dir="auto">{there.asking(device.name)}</p>
      {asker && <p className="help">{asker}</p>}
      <p className="card-title" dir="auto">{title}</p>
      <p className="card-label">{words.subjects[subjectKind]}</p>
      {subjectKind === "diff" && isShownWhole(subject) ? <DiffView diff={subject} label={title} /> : <pre className="subject" tabIndex={0}><code>{subject}</code></pre>}
      <p className="help"><time dateTime={since} title={formatFull(since)}>{there.since(formatWhen(since))}</time></p>
      {answerable ? (
        <>
          <TextField label={words.feedback} value={feedback} onChange={setFeedback} maxLength={2000} />
          <div className="card-actions">
            <ActionButton look="primary" aria-label={named(words.allow)} action={() => reply({ kind: "device", allow: true })}>{words.allow}</ActionButton>
            <ActionButton aria-label={named(words.deny)} action={() => reply({ kind: "device", allow: false, ...(feedback.trim() ? { feedback: feedback.trim() } : {}) })}>{words.deny}</ActionButton>
          </div>
        </>
      ) : <p>{there.there}</p>}
    </div>
  );
}
