import type { ConversationEvent } from "@newharness/protocol";
import { nearestNames } from "@newharness/runtime";
import { z } from "zod";
import type { SkillBefore } from "../conversation/engine.ts";
import type { PrefixPart } from "../conversation/prefix.ts";
import { plainName, quoteOutside, quoteTag } from "../conversation/source.ts";
import type { EventOf, StoredConversation } from "../conversation/store.ts";
import { skillPart } from "../conversation/skill-texts.ts";
import { estimateTokens } from "../conversation/tokens.ts";
import { UserError } from "../errors.ts";
import { chooseEffort, chooseKind, type ModelChoice } from "../helpers/choice.ts";
import type { RunOne } from "../helpers/run-one.ts";
import { decide } from "../permissions/permissions.ts";
import { readByHelpers } from "../permissions/private-material.ts";
import { lexicalScores, lowestScore, mergeRankings, rankByScore } from "../search/rank.ts";
import type { FindSource } from "../tools/find.ts";
import { type Ask, type Answer, defineTool, type ToolContext, type ToolOutput } from "../tools/tool.ts";
import type { UserSpace, UserSpaces } from "../users/space.ts";
import type { Workspaces } from "../workspace/registry.ts";
import { fitsPattern } from "./file-patterns.ts";
import { fillInstructions } from "./format.ts";
import { type BroughtSkill, type LoadedSkill, SkillLibrary } from "./library.ts";

const descriptionLimit = 200;
/** How long the file patterns of all skills may be tried after a step, because a skill from elsewhere can name any number. */
const longestTryMs = 250;
const catalogueBudget = { chat: 1000, agent: 1500 } as const;
/** Ranks texts against a query; the embedding model joins in when one is assigned. `signal` ends what it asks that model. */
export type Ranker = (userId: string, query: string, texts: string[], signal?: AbortSignal) => Promise<number[]>;
export const lexicalRanker: Ranker = async (_user, query, texts) => rankByScore(lexicalScores(query, texts));

/** A path with a colon in it means something else to some programs. */
const folderOf = (name: string): string => name.replaceAll(":", ".");
const describe = (skill: LoadedSkill) => `${skill.name.replace(/[-_]/g, " ")} ${skill.description} ${skill.parsed.header.whenToUse}`;
const short = (text: string) => { const line = text.replace(/\s+/g, " "); return line.length > descriptionLimit ? `${line.slice(0, descriptionLimit - 1)}…` : line; };

/** The argument hint is shown because the model fills the arguments in. */
export const catalogueLine = (skill: LoadedSkill) => `- ${skill.name}: ${short(skill.description)}${skill.argumentHint ? ` Arguments: ${skill.argumentHint.slice(0, 80)}` : ""}`;

const startedByPerson = "The user started a skill. Follow it now.";
const cannotRunApart = "This skill asks to run apart, which only agent work can do. It runs here.";
/** What the arguments of a call in a message may take, as they are written down. */
const longestStart = 100_000;
/** Tokens that the skills which a helper's file names may take together. */
const helperSkills = 5000;

/** The message that a call was made for: the one that asked for it, or the last. */
function messageFor(path: readonly ConversationEvent[], { callId, startedBy }: Pick<ToolContext, "callId" | "startedBy">): EventOf<"user"> | undefined {
  const at = startedBy ? path.findLastIndex((event) => event.kind === "assistant" && event.body.toolCalls.some((call) => call.id === callId)) : path.length;
  const users = path.slice(0, at).filter((event) => event.kind === "user");
  const step = path[at];
  if (step?.kind !== "assistant") return users.at(-1);
  // Several messages can have waited, each with a call. The calls are in their order.
  const calls = step.body.toolCalls;
  return users.filter((event) => event.body.start).slice(-calls.length)[calls.findIndex((call) => call.id === callId)] ?? users.at(-1);
}

export class Skills {
  readonly #libraries = new Map<string, SkillLibrary>();
  readonly #bundled: string;
  readonly #spaces: UserSpaces;
  readonly #workspaces: Workspaces;
  readonly #suggested = new Map<string, string[]>();
  ranker: Ranker = lexicalRanker;
  /** The skills that what this person has installed brings. Asked again at every use. */
  brought: (space: UserSpace) => BroughtSkill[] = () => [];
  /** The hash of what is offered to a person now under this id. Undefined when it is not. */
  offered: (space: UserSpace, offerId: string) => string | undefined = () => undefined;
  /** The way to have a helper do a skill. Without it every skill runs in the conversation. */
  apart: RunOne | undefined;
  /** Finds the model that a skill which runs apart names. */
  chooseModel: (userId: string, named: string) => ModelChoice = () => ({});

  /** Tokens that another part of the instructions takes from the room of the list of skills in agent work. */
  taken: ((space: UserSpace, conversation: StoredConversation, firstMessage: string) => Promise<number>) | undefined;

  constructor(bundledFolder: string, spaces: UserSpaces, workspaces: Workspaces) { this.#bundled = bundledFolder; this.#spaces = spaces; this.#workspaces = workspaces; }

  library(space: UserSpace): SkillLibrary {
    let library = this.#libraries.get(space.id);
    if (!library) this.#libraries.set(space.id, (library = new SkillLibrary(space.db, space.folder, this.#bundled, () => this.brought(space), (offerId) => this.offered(space, offerId))));
    return library;
  }
  forget(userId: string): void { this.#libraries.delete(userId); }

  /** Pinned skills, then the best matches for the first message, up to the budget. */
  async catalogue(space: UserSpace, conversation: StoredConversation, firstMessage: string): Promise<PrefixPart[]> {
    const usable = this.library(space).usable(conversation.projectId).filter((skill) => skill.modelMayActivate);
    if (!usable.length) return [];
    const ranked = await this.ranker(space.id, firstMessage, usable.map(describe));
    const order = mergeRankings([usable.flatMap((skill, index) => (skill.pinned ? [index] : [])), ranked, usable.map((_skill, index) => index)], usable.length);
    const pinnedFirst = [...order.filter((index) => usable[index]?.pinned), ...order.filter((index) => !usable[index]?.pinned)];
    const lines: { name: string; text: string }[] = [];
    let room = catalogueBudget[conversation.kind] - 120 - ((await this.taken?.(space, conversation, firstMessage)) ?? 0);
    for (const index of pinnedFirst) {
      const skill = usable[index] as LoadedSkill;
      const line = catalogueLine(skill);
      room -= estimateTokens(line) + 1;
      if (room < 0) break;
      lines.push({ name: skill.name, text: line });
    }
    const rest = usable.length - lines.length;
    return [{
      name: "Skill catalogue",
      text: [
        "# Skills",
        "",
        `A skill holds the user's own instructions for one kind of task. They know things you do not, so a skill beats doing it your own way. Before you act on a request, check it against this list. If a skill fits, your first call must be activate_skill with its name, even if the task looks easy.${rest > 0 ? ` ${rest} more skills are not listed. If the request is a kind of task and none here fits, look for one with find, kind skills.` : ""}`,
        "",
        ...lines.map((line) => line.text),
      ].join("\n"),
      items: lines,
    }];
  }

  /** Puts a skill where a conversation can use it: a snapshot of its files, and its instructions as text for the model. */
  async #load(space: UserSpace, conversation: StoredConversation, skill: LoadedSkill, args: string, ask?: (request: Ask) => Promise<Answer>): Promise<string> {
    const library = this.library(space);
    library.copyTo(skill, this.#workspaces.skillFolder(space, conversation.id, folderOf(skill.name)));
    const folder = `/skills/${folderOf(skill.name)}`;
    const workspace = this.#workspaces.for(space, conversation);
    const outputs = new Map<string, string>();
    if (skill.loadCommands.length && workspace.commands.engine !== "none") {
      let allowed = skill.loadConsent;
      if (!allowed && ask) {
        const answer = await ask({ kind: "permission", tool: "activate_skill", title: `Let the skill "${skill.name}" run these commands each time it loads?`, subject: skill.loadCommands.join("\n"), subjectKind: "command", reason: `They run in the ${workspace.commands.engine === "built-in" ? "built-in shell" : "sandbox"} and their output becomes part of the instructions.`, rule: null, destructive: false });
        allowed = answer.kind === "permission" && answer.allow;
        if (allowed) library.update(skill.id, { loadConsent: true });
      }
      if (allowed) {
        // Such a command can open the files that wait to be sent, and no call in the history says that it ran.
        const store = space.storeFor(conversation.id);
        const noteFiles = () => {
          const names = store.attachments(conversation.id).map((file) => file.name);
          if (names.length) store.update(conversation.id, { filesRead: [...new Set([...(store.get(conversation.id).filesRead ?? []), ...names])] });
        };
        noteFiles();
        for (const command of skill.loadCommands) outputs.set(command, (await workspace.run(command, { timeoutMs: 20_000, signal: AbortSignal.timeout(25_000) })).output.trim().slice(0, 8000));
        noteFiles();
      }
    }
    const files = library.contents(skill.id).map((file) => file.path).filter((path) => path !== "SKILL.md");
    const notes = [
      files.length ? `Files in ${folder}: ${files.slice(0, 40).join(", ")}${files.length > 40 ? `, and ${files.length - 40} more` : ""}. Read or run them when the instructions say so.` : "",
      skill.missingTools.length ? `This app has no ${skill.missingTools.join(", ")}; work without ${skill.missingTools.length > 1 ? "them" : "it"}.` : "",
    ].filter(Boolean).join("\n");
    return `<skill name="${skill.name}" folder="${folder}">\n${fillInstructions(skill.parsed.instructions, { folder, args, outputs })}\n</skill>${notes ? `\n${notes}` : ""}`;
  }
  /** Loads a skill into a conversation, which follows it from then on. */
  async activate(space: UserSpace, conversation: StoredConversation, skill: LoadedSkill, args: string, by: "model" | "user", ask?: (request: Ask) => Promise<Answer>, carried = false): Promise<string> {
    return this.#follow(space, conversation, skill, await this.#load(space, conversation, skill, args, ask), by, carried);
  }
  /** From now on the conversation follows a skill that was loaded for it. */
  #follow(space: UserSpace, conversation: StoredConversation, skill: LoadedSkill, text: string, by: "model" | "user", carried = false): string {
    const store = space.storeFor(conversation.id);
    const current = store.get(conversation.id);
    // Closed while its commands ran: carrying it on would bring it back.
    if (carried && !current.skills.some((entry) => entry.name === skill.name)) return "";
    store.update(conversation.id, { skills: [...current.skills.filter((entry) => entry.name !== skill.name), { id: skill.id, name: skill.name, by }], retiredSkills: current.retiredSkills.filter((name) => name !== skill.name) });
    this.#suggested.delete(conversation.id);
    return skill.separateContext ? `${cannotRunApart}\n${text}` : text;
  }

  /** Loads the skills that a helper's file names, as if the person had started them. `problems` says for its report which it does not have. */
  async forHelper(space: UserSpace, conversation: StoredConversation, names: readonly string[], ask: (request: Ask) => Promise<Answer>): Promise<{ notices: EventOf<"notice">["body"][]; problems: string[] }> {
    const notices: EventOf<"notice">["body"][] = [];
    const problems: string[] = [];
    let room = helperSkills;
    for (const name of new Set(names)) {
      const skill = this.library(space).find(conversation.projectId, name);
      if (!skill?.userMayActivate) { problems.push(`The skill ${short(name)} was not available.`); continue; }
      // Looked at before its commands run as well, because one that is too long needs none.
      const text = estimateTokens(skill.parsed.instructions) > room ? undefined : await this.#load(space, conversation, skill, "", ask);
      const size = text === undefined ? Infinity : estimateTokens(text);
      if (text === undefined || size > room) { problems.push(`The skill ${skill.name} was left out, because the skills of one helper may take at most ${helperSkills.toLocaleString("en")} tokens together.`); continue; }
      room -= size;
      notices.push({ label: `skill:${skill.name}`, text: `${startedByPerson}\n${this.#follow(space, conversation, skill, text, "user")}` });
    }
    return { notices, problems };
  }

  /** Whether a helper does this skill. The conversation is read again, because its mode may have changed. */
  #runsApart(space: UserSpace, conversationId: string, skill: LoadedSkill): boolean {
    const { kind, parentId, mode } = space.conversation(conversationId);
    return skill.separateContext && this.apart !== undefined && kind === "agent" && !parentId && decide({ kind: "delegate" }, mode) !== "block";
  }
  /** Has a helper do a skill. It sees the instructions and the person's message, and the conversation gets its report. */
  async #runApart(runOne: RunOne, space: UserSpace, context: ToolContext, skill: LoadedSkill, args: string): Promise<ToolOutput> {
    const { agent, model: named, effort: wanted } = skill.parsed.header;
    const { model, problem } = this.chooseModel(space.id, named);
    const effort = chooseEffort(wanted);
    const { text = "", attachments = [] } = messageFor(space.storeFor(context.conversation.id).path(context.conversation.id), context)?.body ?? {};
    const outcome = await runOne(space, context, {
      kind: chooseKind(agent), files: null, id: skill.name, reports: skill.source !== "bundled", ...(model ? { model } : {}), ...(effort ? { effort } : {}),
      text: async (child) => [
        `This skill is your task. Follow it now.\n${await this.#load(space, child, skill, args, context.ask)}`,
        text.trim() && `The user's last message, which the skill was started for:\n<message>\n${quoteTag(text, "message")}\n</message>`,
        attachments.length && `These files came with the message and cannot be read here: ${attachments.map((file) => plainName(file.name)).join(", ")}. If the skill needs one, say so in your report.`,
      ].filter(Boolean).join("\n\n"),
    }, { signal: context.signal, away: (wait) => wait() });
    return {
      ok: outcome.state === "done", text: quoteOutside([problem, outcome.text].filter(Boolean).join("\n\n")), detail: { skill: skill.name, forked: true, private: readByHelpers([outcome]) },
      summary: `skill ${skill.name} ran apart: ${outcome.state} after ${outcome.turns} ${outcome.turns === 1 ? "step" : "steps"}`,
    };
  }

  readonly tool = () => defineTool({
    name: "activate_skill",
    description: "Load a skill's instructions by name. Do this first when a request matches a skill.",
    kinds: ["chat", "agent"],
    parameters: z.object({ name: z.string().min(1), arguments: z.string().optional().describe("The skill's arguments as plain values in the order its hint gives, separated by spaces") }),
    run: async ({ name, arguments: args = "" }, context) => {
      const space = this.#spaces.get(context.userId);
      const byPerson = context.startedBy === "person";
      const usable = this.library(space).usable(context.conversation.projectId).filter((entry) => (byPerson ? entry.userMayActivate : entry.modelMayActivate));
      const skill = usable.find((entry) => entry.name === name) ?? usable.find((entry) => entry.name.toLowerCase() === name.trim().replace(/^\//, "").toLowerCase());
      if (!skill) return { ok: false, text: usable.length ? `There is no skill named "${name}". The nearest are: ${nearestNames(name, usable.map((entry) => entry.name)).join(", ")}.` : "No skills are installed.", summary: `no skill "${name}"` };
      if (this.apart && this.#runsApart(space, context.conversation.id, skill)) return this.#runApart(this.apart, space, context, skill, args);
      const text = await this.activate(space, context.conversation, skill, args, byPerson ? "user" : "model", context.ask);
      return { text, summary: `activated skill ${skill.name}`, uncapped: true, keep: true, detail: { skill: skill.name } };
    },
  });

  readonly source = (): FindSource => ({
    kind: "skills", describe: "instructions for kinds of tasks.",
    search: async (query, context) => {
      const usable = this.library(this.#spaces.get(context.userId)).usable(context.conversation.projectId).filter((entry) => entry.modelMayActivate);
      const ranked = await this.ranker(context.userId, query, usable.map(describe));
      const hits = ranked.slice(0, 5).map((index) => usable[index] as LoadedSkill);
      return { text: hits.length ? `${hits.map(catalogueLine).join("\n")}\nLoad one with activate_skill.` : "No skill matches that.", summary: `found ${hits.length} skills for "${query.slice(0, 60)}"` };
    },
  });

  /** A message that begins with `/name`. A skill that runs apart is not loaded here: `start` is the call that does it, which the message carries. */
  async fromMessage(space: UserSpace, conversation: StoredConversation, text: string): Promise<{ skill: string; notices: EventOf<"notice">["body"][]; start?: EventOf<"user">["body"]["start"] } | undefined> {
    const match = /^\/([\w:-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
    const skill = match && this.library(space).find(conversation.projectId, match[1] as string);
    if (!match || !skill?.userMayActivate) return undefined;
    const args = match[2]?.trim() ?? "";
    if (this.#runsApart(space, conversation.id, skill)) {
      const start = { tool: "activate_skill" as const, arguments: JSON.stringify({ name: skill.name, ...(args ? { arguments: args } : {}) }) };
      if (start.arguments.length > longestStart) throw new UserError("invalid", "That is too long to start a skill with. Put it in a file in the workspace and name the file.");
      return { skill: skill.name, notices: [], start };
    }
    return { skill: skill.name, notices: [{ label: `skill:${skill.name}`, text: `${startedByPerson}\n${await this.activate(space, conversation, skill, args, "user")}` }] };
  }

  /**
   * A short reminder of the skills that look nearest to a message. Models tend to answer at once and forget the
   * list; naming the likely ones beside the request is what makes them look.
   */
  async hint(space: UserSpace, conversation: StoredConversation, text: string): Promise<EventOf<"notice">["body"][]> {
    if (text.trim().length < 15 || conversation.skills.length) return [];
    const closed = this.#closed(space, conversation);
    const usable = this.library(space).usable(conversation.projectId).filter((skill) => skill.modelMayActivate && !closed.has(skill.name));
    const scores = lexicalScores(text, usable.map(describe));
    const near = (await this.ranker(space.id, text, usable.map(describe))).filter((index) => (scores[index] ?? 0) > lowestScore(1, usable.length)).slice(0, 3).map((index) => usable[index]?.name as string);
    return near.length ? [{ label: "hint", text: `Skills that may fit this message: ${near.join(", ")}. If one does, activate it before anything else. If none does, ignore this.` }] : [];
  }

  /** A message that started a skill was taken back before it was read: the skill is as it was. */
  restore(space: UserSpace, conversationId: string, name: string, before: SkillBefore): void {
    const store = space.storeFor(conversationId);
    const { skills, retiredSkills } = store.get(conversationId);
    // The model may have started it as well meanwhile.
    if (before === "active" || !skills.some((entry) => entry.name === name && entry.by === "user")) return;
    store.update(conversationId, before === "none" ? { skills: skills.filter((entry) => entry.name !== name) } : { retiredSkills: [...retiredSkills.filter((entry) => entry !== name), name] });
  }

  /** Offers a skill whose file patterns match what was just touched, once per conversation. */
  offerByPath(space: UserSpace, conversation: StoredConversation, calls: { name: string; arguments: string }[]): EventOf<"notice">["body"][] {
    const paths = calls.filter((call) => ["read", "edit", "write"].includes(call.name)).flatMap((call) => { try { return [String((JSON.parse(call.arguments) as { path?: unknown }).path ?? "").replace(/^\/?workspace\//, "")]; } catch { return []; } }).filter(Boolean);
    if (!paths.length) return [];
    const said = new Set(space.storeFor(conversation.id).path(conversation.id).flatMap((event) => (event.kind === "notice" ? [event.body.label] : [])));
    const closed = this.#closed(space, conversation);
    const usable = this.library(space).usable(conversation.projectId);
    const until = performance.now() + longestTryMs;
    return usable
      .filter((skill) => !closed.has(skill.name) && skill.modelMayActivate && skill.pathTriggers.length && !said.has(`offer:${skill.name}`) && !conversation.skills.some((active) => active.name === skill.name))
      .filter((skill) => paths.some((path) => skill.pathTriggers.some((pattern) => performance.now() < until && fitsPattern(path, pattern))))
      .slice(0, 2).map((skill) => ({ label: `offer:${skill.name}`, text: `The skill "${skill.name}" is meant for files like the ones you just used: ${short(skill.description)} Activate it if it helps.` }));
  }

  /** Instructions of skills still in force, issued again after a compaction. */
  async retained(space: UserSpace, conversation: StoredConversation): Promise<PrefixPart[]> {
    const parts: PrefixPart[] = [];
    for (const active of conversation.skills.filter((entry) => !conversation.retiredSkills.includes(entry.name))) {
      const skill = this.library(space).find(conversation.projectId, active.name);
      const text = skill && (await this.activate(space, conversation, skill, "", active.by, undefined, true));
      if (skill && text) parts.push({ name: `${skillPart}${skill.name}`, text: `<notice>This skill is still in force.</notice>\n${text}` });
    }
    return parts;
  }
  /** Skills the user closed. They can start them again; the app does not propose them again. */
  #closed(space: UserSpace, conversation: StoredConversation): Set<string> {
    return new Set(space.storeFor(conversation.id).path(conversation.id).flatMap((event) => (event.kind === "notice" && event.body.label.startsWith("dismissed:") ? [event.body.label.slice("dismissed:".length)] : [])));
  }
  /** Skills from earlier tasks stop being carried once the person moves on and no task list is open. */
  retire(space: UserSpace, conversation: StoredConversation, tasksOpen: boolean): void {
    if (tasksOpen || !conversation.skills.length) return;
    space.storeFor(conversation.id).update(conversation.id, { retiredSkills: conversation.skills.map((entry) => entry.name) });
  }
  dismiss(space: UserSpace, conversation: StoredConversation, skillId: string): string | undefined {
    const active = conversation.skills.find((entry) => entry.id === skillId);
    space.storeFor(conversation.id).update(conversation.id, { skills: conversation.skills.filter((entry) => entry.id !== skillId) });
    return active?.name;
  }

  /** After a first reply that used no skill: up to three that fit well. */
  async suggest(space: UserSpace, conversation: StoredConversation): Promise<string[]> {
    const path = space.storeFor(conversation.id).path(conversation.id);
    const messages = path.filter((event) => event.kind === "user");
    const ranApart = path.some((event) => event.kind === "tool" && (event.body.detail as { forked?: boolean } | undefined)?.forked);
    if (messages.length !== 1 || conversation.skills.length || ranApart) { this.#suggested.delete(conversation.id); return []; }
    const usable = this.library(space).usable(conversation.projectId).filter((skill) => skill.userMayActivate);
    const scores = lexicalScores(messages[0]?.body.text ?? "", usable.map(describe));
    const names = scores.map((score, index) => ({ score, name: usable[index]?.name as string })).filter((entry) => entry.score > lowestScore(3.5, usable.length)).sort((a, b) => b.score - a.score).slice(0, 3).map((entry) => entry.name);
    if (names.length) this.#suggested.set(conversation.id, names);
    return names;
  }
  suggestions(conversationId: string): string[] { return this.#suggested.get(conversationId) ?? []; }
}
