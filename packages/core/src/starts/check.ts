import type { StartDraft } from "@newharness/protocol";
import { UserError } from "../errors.ts";

/** Refuses what cannot be, and says plainly what this server cannot do yet, instead of keeping a start that would not do what it says. */
export function checkDraft({ when, does, prompt }: StartDraft): void {
  const timed = when.kind === "repeat" || when.kind === "once";
  const notYet = (what: string) => new UserError("unavailable", what);
  if (does.kind === "research") {
    const { length } = prompt.trim();
    if (!timed || length < 3 || length > 4000) throw new UserError("invalid", "Research starts at a time, with a task of 3 to 4,000 characters.");
    throw notYet("Research cannot start by itself on this server yet.");
  }
  checkCopy({ when, does });
  if (!timed && when.kind !== "address" && when.kind !== "feed" && when.kind !== "files") throw notYet("This server cannot watch for that yet.");
  if (does.kind !== "tell" && !prompt.trim()) throw new UserError("invalid", "Say what should be done.");
}

/**
 * Text from outside can say anything, so work that it begins changes files without asking only in a copy of the workspace, and runs commands without
 * asking only when they reach no host. Checked when a start is saved and again when it begins something, because it can be changed while a run waits.
 * `brought` then says that something from outside is there, whatever the start says by now.
 */
export function checkCopy({ when, does }: Pick<StartDraft, "when" | "does">, brought = false): void {
  if (does.kind !== "agent") return;
  const outside = brought || (when.kind !== "repeat" && when.kind !== "once");
  if (outside && does.mode === "auto-run" && does.hosts) throw new UserError("refused", "Work that something from outside starts can run commands without asking only when they reach no host.");
  if (does.ownCopy || (outside && (does.mode === "accept-edits" || does.mode === "auto-run"))) throw new UserError("unavailable", "This needs a copy of its own, which this server cannot make yet.");
}
