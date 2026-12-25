import type { ConversationEvent } from "@newharness/protocol";
import type { Ask } from "../tools/tool.ts";
import type { Notice } from "./notices.ts";

/** What a notification says. The words are fixed; what a model or a person wrote is only ever `text`, a title or a problem. */
type Words = Pick<Notice, "state" | "text">;

export const mostTitle = 120;
export const mostText = 200;
const mostBeginning = 140;
export const untitled = "New chat";

/** At most so many characters, and never half of one. */
function cut(text: string, most: number): string {
  const short = text.slice(0, most);
  return text.length > most && /[\uD800-\uDBFF]$/.test(short) ? short.slice(0, -1) : short;
}
/** Plain text on one line. Marks that turn the direction of writing go too, because they can make words look like others. */
export const oneLine = (text: string, most: number): string => cut(text.replace(/[\p{Cc}\u2028\u2029\u202A-\u202E\u2066-\u2069]/gu, " ").replace(/\s+/g, " ").trim(), most).trimEnd();

/** The beginning of a text that a model wrote, without the marks of Markdown. */
export function beginningOf(markdown: string): string {
  // More than enough for the beginning, and a limit on the work for a very long text.
  const plain = markdown.slice(0, 4000)
    .replace(/^[ \t]*(?:`{3,}|~{3,}).*$/gm, "")
    .replace(/^[ \t]*(?:>[ \t]?)+/gm, "")
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/gm, "")
    .replace(/!?\[([^[\]]{0,500})\]\([^()\s]{0,2000}\)/g, "$1")
    .replace(/(\*\*|__|~~)(?=\S)(.{1,1000}?)(?<=\S)\1/g, "$2")
    .replace(/(?<![\w*])\*(?=[^\s*])([^*\n]{1,1000})(?<=[^\s*])\*(?![\w*])/g, "$1")
    .replace(/(?<![\w_])_(?=[^\s_])([^_\n]{1,1000})(?<=[^\s_])_(?![\w_])/g, "$1")
    .replaceAll("`", "");
  return oneLine(plain, mostBeginning);
}

const because = (what: string, problem: string | undefined): string => (problem ? `${what}: ${problem}` : `${what}.`);

/** How a run ended, from the newest answer on its branch. `limit`: the number of steps after which it was paused. */
export function runEnded(path: readonly ConversationEvent[], began: number, limit: number | null): Words {
  if (limit !== null) return { state: `Paused after ${limit} ${limit === 1 ? "step" : "steps"}. Open it to go on.`, text: "" };
  const last = path.findLast((event) => event.kind === "assistant");
  // One from before says nothing about this run, which then could not even write down how it ended.
  const body = last?.kind === "assistant" && Date.parse(last.at) >= began ? last.body : undefined;
  if (body?.finish === "stop") return { state: "The reply is ready.", text: beginningOf(body.text) };
  if (body?.finish === "length") return { state: "The reply was cut off. Open it to go on.", text: "" };
  return { state: because("The reply stopped", body?.problem), text: "" };
}

export function asked(request: Ask): Pick<Notice, "kind" | "state" | "text"> {
  if (request.kind === "question") return { kind: "question", state: "It has a question for you.", text: request.question };
  if (request.kind === "device" && request.asking) return { kind: "approval", state: "Your computer asks for a decision.", text: `Asking on ${request.device.name}: ${request.title}` };
  if (request.kind === "device") return { kind: "approval", state: "It waits for a computer.", text: request.title };
  return { kind: "approval", state: "It needs your decision.", text: "title" in request ? request.title : request.message };
}

export function jobEnded(state: "finished" | "failed" | "paused", { summary, problem }: { summary: string; problem: string }): Words {
  if (state === "finished") return { state: "The job is finished.", text: beginningOf(summary) };
  return { state: because(state === "paused" ? "The job is paused" : "The job failed", problem), text: "" };
}
export const notStarted = (reason: string): Words => ({ state: because("It could not start", reason), text: "" });

/** What may be said of a private conversation: that there is something. */
export const onlyFixedWords = (notice: Notice): Notice => ({ ...notice, title: "NewHarness", state: notice.kind === "reply" ? "A reply is ready." : "A conversation needs you.", text: "" });
