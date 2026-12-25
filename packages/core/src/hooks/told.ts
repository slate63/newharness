import type { HookPoint } from "@newharness/protocol";
import type { StoredConversation } from "../conversation/store.ts";
import { type HookAnswer, type HookFacts, inputFor, readAnswer } from "./format.ts";
import type { HeldHook } from "./store.ts";

/** What happened at a point. The conversation is the one that the person sees, also when a helper of it is at work. */
export type Happened = {
  root: Pick<StoredConversation, "id" | "title" | "incognito">;
  /** At `message`. */
  prompt?: string;
  call?: NonNullable<HookFacts["call"]>;
  /** How the call went, or how the work stands. */
  state?: string;
  goingOn?: boolean;
  /** At `end`: the last reply. */
  reply?: string;
  question?: string;
};

function contentOf(point: HookPoint, { prompt, call, reply, question }: Happened): Record<string, unknown> {
  switch (point) {
    case "start": case "message": return { message: prompt ?? "" };
    case "before-tool": return { arguments: call?.args ?? {} };
    case "after-tool": return { arguments: call?.args ?? {}, result: call?.result ?? "" };
    case "end": return { reply: reply ?? "" };
    case "question": return { question: question ?? "" };
  }
}

/** What a command or an address is told. Nothing but facts, and no title, leaves an incognito conversation. */
export function inputOf(hook: HeldHook, happened: Happened, leaves: boolean): unknown {
  const { point, name, action, shape } = hook;
  const { root, call, state = "", goingOn } = happened;
  const isClosed = leaves && root.incognito;
  if (shape) {
    return inputFor(shape, point, {
      conversationId: root.id, ...(happened.prompt === undefined ? {} : { prompt: happened.prompt }), ...(call ? { call } : {}), ...(goingOn ? { goingOn } : {}),
      ...(happened.question === undefined ? {} : { question: happened.question }), ...(isClosed ? { withoutContent: true } : {}),
    });
  }
  const withContent = !leaves || (!isClosed && action.kind === "address" && action.content);
  return { point, hook: name, conversation: { id: root.id, title: isClosed ? "" : root.title }, tool: call?.name ?? "", state, ...(withContent ? { content: contentOf(point, happened) } : {}) };
}

const isForm = (output: string): boolean => { try { const value: unknown = JSON.parse(output); return typeof value === "object" && value !== null && !Array.isArray(value); } catch { return false; } };
/**
 * What the answer means. The person's own commands are ordinary ones, such as `npm test`, and many addresses answer "ok": what such a
 * one prints is no answer, and its exit code says enough. 2 refuses, as in the files of other tools.
 */
export function answerOf({ shape, point }: HeldHook, exitCode: number, output: string, errors: string): HookAnswer {
  if (shape) return readAnswer(shape, point, exitCode, output, errors);
  if (exitCode === 2) return readAnswer("common", point, exitCode, output, errors);
  return exitCode === 0 && !isForm(output) ? {} : readAnswer("neutral", point, exitCode, output, errors);
}
