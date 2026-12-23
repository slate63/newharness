import type { StartDraft } from "@newharness/protocol";
import { UserError } from "../errors.ts";

/** Refuses what cannot be, and says plainly what this server cannot do yet, instead of keeping a start that would not do what it says. */
export function checkDraft({ when, does, prompt, whenAsked, tools }: StartDraft): void {
  const timed = when.kind === "repeat" || when.kind === "once";
  const notYet = (what: string) => new UserError("unavailable", what);
  if (does.kind === "research") {
    const { length } = prompt.trim();
    if (!timed || length < 3 || length > 4000) throw new UserError("invalid", "Research starts at a time, with a task of 3 to 4,000 characters.");
    throw notYet("Research cannot start by itself on this server yet.");
  }
  if (!timed) throw notYet("This server can start work only at a time so far.");
  if (does.kind !== "tell" && !prompt.trim()) throw new UserError("invalid", "Say what should be done.");
  if (does.kind === "agent" && does.ownCopy) throw notYet("This needs a copy of its own, which this server cannot make yet.");
  if (does.kind === "agent" && !does.hosts) throw notYet("This server cannot keep the commands of one start away from the network yet.");
  if (whenAsked === "refuse") throw notYet("This server cannot answer no for you yet. Choose that it waits for you.");
  if (tools.length) throw notYet("This server cannot let a start use MCP tools without asking yet.");
}
