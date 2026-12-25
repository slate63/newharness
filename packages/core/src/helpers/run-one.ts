import type { ModelRef, ReasoningEffort } from "@newharness/protocol";
import type { Engine, Watch } from "../conversation/engine.ts";
import { hostsClosed } from "../conversation/closed-hosts.ts";
import type { StoredConversation } from "../conversation/store.ts";
import type { JobServices } from "../jobs/jobs.ts";
import { decide } from "../permissions/permissions.ts";
import { type PrivateSource, type privateSources, unknownSource } from "../permissions/private-material.ts";
import type { Services } from "../server/services.ts";
import { DatabaseError } from "../storage/database.ts";
import type { ToolContext } from "../tools/tool.ts";
import type { UserSpace, UserSpaces } from "../users/space.ts";
import type { Workspaces } from "../workspace/registry.ts";
import type { Skills } from "../skills/service.ts";
import type { ModelChoice } from "./choice.ts";
import { type Helper, kindOf, modeUnder, type OwnCopy } from "./kinds.ts";
import type { Outcome, Place } from "./schedule.ts";

export type OneTask = {
  /** One of the kinds in `kinds.ts`, or the name of the helper in `own`. Any other may use no tool. */
  kind: string;
  own?: OwnCopy;
  /** A function is called once the helper's conversation is there. `save` puts a text into the helper's own `/spill` and gives the path it sees. */
  text: string | ((child: StoredConversation, save: (name: string, text: string) => Promise<string>) => Promise<string>);
  /** What it may change, if its kind may change files at all. Null means every file. */
  files: string[] | null;
  id: string;
  /** Whether its text holds what other helpers reported, or other text that the person did not write. */
  reports: boolean;
  /** What the helpers whose reports it gets read of the person's own. */
  private?: PrivateSource[];
  /** Without these it takes those that `own` names, and else those of the work that asked. */
  model?: ModelRef;
  effort?: ReasoningEffort;
};
/** One task, by a helper with a conversation of its own that is gone afterwards. What stops it is the signal of its place. */
export type RunOne = (space: UserSpace, context: Pick<ToolContext, "conversation" | "signal" | "outputCap" | "ask" | "away">, task: OneTask, place: Place, watch?: Watch) => Promise<Outcome>;

const oneLine = (name: string) => name.replace(/\s+/g, " ").slice(0, 100);

type ReadSources = (space: UserSpace, conversationId: string, without: NonNullable<Parameters<typeof privateSources>[3]>) => PrivateSource[];
/** Kept for each server, because several can run in one process. */
const sources = new WeakMap<UserSpaces, ReadSources>();
/** Gives the helpers of this server the way to say what a conversation holds of the person's own. */
export function provideSources({ spaces }: Pick<Services, "spaces">, read: ReadSources): void { sources.set(spaces, read); }

/** What a helper that is not one of the five needs of the rest of the server. */
export type Parts = {
  /** The helper with this name, as it is now, for one conversation. */
  own?: (space: UserSpace, conversation: StoredConversation, name: string) => OwnCopy | undefined;
  /** Comes before `own` and `names`, which hold nobody up after it. */
  prepare?: (space: UserSpace, conversation: StoredConversation) => Promise<void>;
  /** All that `own` finds there. */
  names?: (space: UserSpace, conversation: StoredConversation) => string[];
  /** Those that a beginning built now for this first message names. */
  offered?: (space: UserSpace, conversation: StoredConversation, firstMessage: string) => string[];
  chooseModel: (userId: string, named: string) => ModelChoice;
  /** Where a model runs, and how many may work there together. */
  place: JobServices["place"];
  loadSkills: Skills["forHelper"];
  /** Which of the MCP servers that it is limited to have no tool for it now. */
  absentServers: (space: UserSpace, conversation: StoredConversation) => Promise<string[]>;
};
const parts = new WeakMap<UserSpaces, Parts>();
export function provideParts({ spaces }: Pick<Services, "spaces">, its: Parts): void { parts.set(spaces, its); }
export const partsOf = ({ spaces }: Pick<Services, "spaces">): Parts | undefined => parts.get(spaces);

/** `sharesTurns` says whether the helper's turns count towards the limit of the conversation that asked, as they do for a job. */
export function runOneWith(spaces: UserSpaces, workspaces: Workspaces, engine: () => Engine, sharesTurns?: (space: UserSpace, conversationId: string) => boolean): RunOne {
  return async (space, context, task, { signal, away }, watch) => {
    const stopped = (text = "") => ({ state: "stopped" as const, text: `Stopped before it finished, so its part may be half done.${text ? ` Its last words: ${text}` : ""}` });
    // Read again, because the mode may have changed since the call began.
    const parent = space.conversation(context.conversation.id);
    if (decide({ kind: "delegate" }, parent.mode) === "block") return { state: "skipped", text: "Not started, because plan mode was switched on.", turns: 0 };
    const own = task.own && structuredClone(task.own);
    const helper: Helper = { kind: task.kind, files: null, taskId: task.id, reports: task.reports, ...(own ? { own } : {}), ...(task.private?.length ? { private: task.private } : {}) };
    if (kindOf(helper)?.writes) helper.files = task.files;
    const its = partsOf({ spaces });
    const { model: named, problem: noModel } = own && !task.model ? (its?.chooseModel(space.id, own.model) ?? {}) : {};
    /** What the helper went without, for the beginning of its report. */
    const without = noModel ? [noModel] : [];
    const child = space.createConversation({
      kind: parent.kind, pinned: false, incognito: parent.incognito, projectId: parent.projectId, workspaceId: parent.workspaceId, model: task.model ?? named ?? engine().modelInUse(space, parent.id) ?? parent.model, window: parent.window, effort: task.effort ?? own?.effort ?? parent.effort, mode: modeUnder(parent.mode, helper), instructions: parent.instructions, title: "Subtask", parentId: parent.id, helper, ...(hostsClosed(space, parent) ? { hostsClosed: true } : {}),
    });
    const ask: ToolContext["ask"] = (request, taken) => away(() => context.ask({ ...request, helper: { id: task.id, kind: task.kind } }, taken ? AbortSignal.any([signal, taken]) : signal));
    const stop = () => void engine().stop(child.id);
    /** What it read of the person's own. The workspace and the project are left out as long as those who get the report have them themselves, and files that only wait to be sent. A helper of a chat can open those files, so there they count. */
    const whatItRead = (): PrivateSource[] | undefined => {
      const read = sources.get(spaces);
      if (!read) return undefined;
      try {
        const [own, asked] = [space.conversation(child.id), space.conversation(parent.id)];
        return read(space, child.id, {
          ...(asked.kind === "agent" ? { unread: true } : {}),
          ...(own.workspaceId && own.workspaceId === asked.workspaceId ? { workspaceId: own.workspaceId } : {}),
          ...(own.projectId && own.projectId === asked.projectId ? { projectId: own.projectId } : {}),
        });
      } catch (error) {
        if (error instanceof DatabaseError) throw error;
        return [unknownSource];
      }
    };
    const work = async (): Promise<Outcome> => {
      try {
        const text = typeof task.text === "string" ? task.text : await task.text(child, (name, whole) => workspaces.for(space, child).spill(name, whole));
        const turns = sharesTurns?.(space, parent.id) ? engine().turnsOf(parent.id) : undefined;
        for (const name of own?.servers.length && its ? await its.absentServers(space, child) : []) without.push(`The MCP server ${oneLine(name)} was not available.`);
        const loaded = own?.skills.length && its ? await its.loadSkills(space, child, own.skills, ask) : { notices: [], problems: [] };
        without.push(...loaded.problems);
        if (signal.aborted) return { ...stopped(), turns: 0 };
        // Until it is at work a change of the mode does not reach it, and what came before can have waited for a person.
        space.storeFor(child.id).update(child.id, { mode: modeUnder(space.conversation(parent.id).mode, helper) });
        const { finished } = await engine().send(space, child.id, { text, attachments: [] }, {
          notices: loaded.notices,
          level: engine().levelOf(parent.id), ...(turns ? { turns } : {}), ask, away: (wait) => away(() => (context.away ? context.away(wait) : wait())), ...(watch ? { watch } : {}),
        });
        await finished;
        // A call that was started for it is no step of the model.
        const replies = space.storeFor(child.id).path(child.id).flatMap((event) => (event.kind === "assistant" && !event.body.startedBy ? [event] : []));
        const last = replies.at(-1)?.body;
        if (signal.aborted) return { ...stopped(last?.text), turns: replies.length };
        const problem = last?.problem ? `[It stopped early: ${last.problem}]` : "";
        return { state: problem ? "failed" : "done", text: [last?.text, problem].filter(Boolean).join("\n") || "(It gave no report.)", turns: replies.length };
      } catch (error) {
        // Without the database nothing can be recorded, so the whole call ends.
        if (error instanceof DatabaseError) throw error;
        if (signal.aborted) return { ...stopped(), turns: 0 };
        return { state: "failed", text: `The helper could not work: ${error instanceof Error ? error.message : String(error)}`, turns: 0 };
      }
    };
    signal.addEventListener("abort", stop, { once: true });
    try {
      const ended = await work();
      const outcome = without.length ? { ...ended, text: `${without.join("\n")}\n\n${ended.text}` } : ended;
      // Once it is at rest and before it is deleted, however it ended.
      await engine().stop(child.id);
      const read = whatItRead();
      return read ? { ...outcome, private: read } : outcome;
    } finally {
      signal.removeEventListener("abort", stop);
      await engine().stop(child.id);
      engine().wasCut(child.id);
      await workspaces.close(child.id);
      space.deleteConversation(child.id);
    }
  };
}

/** Kept for each server, because several can run in one process. */
const known = new WeakMap<UserSpaces, RunOne>();
export function provideRunOne({ spaces }: Pick<Services, "spaces">, runOne: RunOne): void { known.set(spaces, runOne); }
/** The way to run one helper on this server. */
export function runOneOf({ spaces }: Pick<Services, "spaces">): RunOne {
  const runOne = known.get(spaces);
  if (!runOne) throw new Error("This server has no way to run a helper.");
  return runOne;
}
