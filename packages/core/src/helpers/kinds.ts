import type { PermissionMode } from "@newharness/protocol";
import type { PrivateSource } from "../permissions/private-material.ts";
import { listFiles, type WritableFiles } from "./scope.ts";

export const helperNames = ["scout", "builder", "checker", "reviewer", "joiner"] as const;
export type HelperKind = (typeof helperNames)[number];
/** What a helper's conversation carries. `files` is null when it was given none. `reports` says that its brief holds what other helpers reported, or other text that the person did not write. `private` is what those helpers read of the person's own. */
export type Helper = { kind: HelperKind; files: string[] | null; taskId: string; reports?: boolean; private?: PrivateSource[] };
/** A helper that a person described, as it was when it started. Later changes to it do not reach one that runs. */
export type OwnCopy = { id: string; hash: string; brief: string; tools: string[]; writes: boolean; mode: PermissionMode | null; skills: string[]; servers: string[]; maxTurns: number; notes: string; keepsNotes: boolean; outside: boolean };

const looking = ["read", "search", "find"];
const working = [...looking, "edit", "write", "run", "activate_skill", "call_tool"];

/** `tools` is all a kind can call. `writes` says whether it may change files in the workspace at all. */
export const helperKinds: Record<HelperKind, { brief: string; tools: readonly string[]; writes: boolean }> = {
  scout: {
    tools: looking, writes: false,
    brief: [
      "You are a scout. Find what the task asks about and read it. You change nothing.",
      "- Search first, then read only the parts that matter.",
      "- If a place holds nothing useful, move on.",
      "Your report must have: the answer first; then each finding with its file and line; then what you looked for and did not find.",
    ].join("\n"),
  },
  builder: {
    tools: working, writes: true,
    brief: [
      "You are a builder. Make the one change the task describes, and nothing else.",
      "- Read the files before you change them.",
      "- If something outside your part needs a change, leave it and put it in your report.",
      "- Check your change before you finish.",
      "Your report must have: each file you changed and what is different; how you checked it and what that showed; anything unfinished.",
    ].join("\n"),
  },
  checker: {
    tools: [...looking, "run"], writes: false,
    brief: [
      "You are a checker. Run the checks the task gives you and report exactly what they printed. You repair nothing.",
      "- Run each check as it was given. If one fails, go on to the next.",
      "- Never say that a check passed unless you ran it and saw it pass.",
      "Your report must have, for each check: the command, its exit code, the lines that matter copied exactly, and passed, failed or not run.",
    ].join("\n"),
  },
  reviewer: {
    tools: looking, writes: false,
    brief: [
      "You are a reviewer. Look for mistakes in the work the task describes, with fresh eyes. You change nothing.",
      "- Read the files themselves. Do not take a report's word for what they hold.",
      "- Look for: things that were asked for and are missing, wrong results, cases nobody handled, things nearby that broke.",
      "- Leave out matters of taste.",
      "Your report must have, for each mistake, the worst first: the file and line, the text that shows it, and why it is wrong. If you found none, say so and name what you read.",
    ].join("\n"),
  },
  joiner: {
    tools: working, writes: true,
    brief: [
      "You are a joiner. Other helpers have finished their pieces. Make the pieces work together. Nobody else is changing files now.",
      "- Read the reports, then the files they name.",
      "- Repair what does not fit: names, imports, calls, settings. Keep each change small and do not build a piece again.",
      "- Check that the whole works.",
      "Your report must have: what you joined; each file you changed and why; what the checks showed; anything that still does not fit.",
    ].join("\n"),
  },
};

type Carrier = { parentId: string | null; helper: Helper | null };
/** Whether a conversation may use a tool. A kind this version does not know may use none. */
export function mayUse({ parentId, helper }: Carrier, tool: string): boolean {
  if (helper) return helperKinds[helper.kind]?.tools.includes(tool) ?? false;
  // Helpers from before there were kinds.
  return !(parentId && (tool === "delegate" || tool === "ask_user"));
}
/** The files in the workspace a conversation may change; null for all of them. */
export function writableFiles({ helper }: Pick<Carrier, "helper">): WritableFiles {
  if (!helper) return null;
  return helperKinds[helper.kind]?.writes ? helper.files : [];
}
/** Whether a conversation without tool calls can write a file as a block of text: its commands cannot make a file given by name. */
export const writesBlocks = (carrier: Pick<Carrier, "helper">): boolean => (writableFiles(carrier)?.length ?? 0) > 0;

/** A helper's part of the instructions. `commands` says whether the sandbox is there. */
export function helperBrief(helper: Helper, commands: boolean): string {
  const files = writableFiles({ helper });
  const canRun = commands && mayUse({ parentId: null, helper }, "run");
  const limits = [
    ...(files?.length ? [`You may change only: ${listFiles(files)}. The rest of /workspace is read-only.`] : []),
    ...(files?.length && canRun ? ["Commands have the same limit, and cannot create or rename a file you were given by name: make new files with write. Git can look but not commit."] : []),
    ...(helper.kind === "checker" && canRun ? ["Commands see /workspace read-only. Only /tmp can be written. If a check has to write beside the project, copy the project first and run it there: cp -a /workspace /tmp/copy && cd /tmp/copy"] : []),
    ...(helper.kind === "checker" && !commands ? ["Commands cannot run on this server, so you can only read. Begin your report with: \"Nothing was run, because commands cannot run on this server.\" Then say what reading the files shows."] : []),
  ];
  return [
    "# Your part", "", helperKinds[helper.kind]?.brief ?? "Read what the task names and report what you find.",
    ...(limits.length ? ["", "Limits:", ...limits.map((line) => `- ${line}`)] : []),
    "", "You do one part of a larger job for another assistant. You cannot see its conversation and nobody can answer questions: if something is unclear, take the simplest meaning and say so. Your last message is your report, and only that is passed on.",
  ].join("\n");
}
