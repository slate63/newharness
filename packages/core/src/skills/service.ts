import { nearestNames } from "@newharness/runtime";
import { z } from "zod";
import type { SkillBefore } from "../conversation/engine.ts";
import type { PrefixPart } from "../conversation/prefix.ts";
import type { EventOf, StoredConversation } from "../conversation/store.ts";
import { skillPart } from "../conversation/skill-texts.ts";
import { estimateTokens } from "../conversation/tokens.ts";
import { lexicalScores, lowestScore, mergeRankings, rankByScore } from "../search/rank.ts";
import type { FindSource } from "../tools/find.ts";
import { type Ask, type Answer, defineTool } from "../tools/tool.ts";
import type { UserSpace, UserSpaces } from "../users/space.ts";
import type { Workspaces } from "../workspace/registry.ts";
import { fitsPattern } from "./file-patterns.ts";
import { fillInstructions } from "./format.ts";
import { type LoadedSkill, SkillLibrary } from "./library.ts";

const descriptionLimit = 200;
/** How long the file patterns of all skills may be tried after a step, because a skill from elsewhere can name any number. */
const longestTryMs = 250;
const catalogueBudget = { chat: 1000, agent: 1500 } as const;
/** Ranks texts against a query; the embedding model joins in when one is assigned. */
export type Ranker = (userId: string, query: string, texts: string[]) => Promise<number[]>;
export const lexicalRanker: Ranker = async (_user, query, texts) => rankByScore(lexicalScores(query, texts));

const describe = (skill: LoadedSkill) => `${skill.name.replace(/[-_]/g, " ")} ${skill.description} ${skill.parsed.header.whenToUse}`;
const short = (text: string) => { const line = text.replace(/\s+/g, " "); return line.length > descriptionLimit ? `${line.slice(0, descriptionLimit - 1)}…` : line; };

/** The argument hint is shown because the model fills the arguments in. */
export const catalogueLine = (skill: LoadedSkill) => `- ${skill.name}: ${short(skill.description)}${skill.argumentHint ? ` Arguments: ${skill.argumentHint.slice(0, 80)}` : ""}`;

export class Skills {
  readonly #libraries = new Map<string, SkillLibrary>();
  readonly #bundled: string;
  readonly #spaces: UserSpaces;
  readonly #workspaces: Workspaces;
  readonly #suggested = new Map<string, string[]>();
  ranker: Ranker = lexicalRanker;

  constructor(bundledFolder: string, spaces: UserSpaces, workspaces: Workspaces) { this.#bundled = bundledFolder; this.#spaces = spaces; this.#workspaces = workspaces; }

  library(space: UserSpace): SkillLibrary {
    let library = this.#libraries.get(space.id);
    if (!library) this.#libraries.set(space.id, (library = new SkillLibrary(space.db, space.folder, this.#bundled)));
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
    let room = catalogueBudget[conversation.kind] - 120;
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

  /** Loads a skill into a conversation: a snapshot of its files, and its instructions as text for the model. */
  async activate(space: UserSpace, conversation: StoredConversation, skill: LoadedSkill, args: string, by: "model" | "user", ask?: (request: Ask) => Promise<Answer>, carried = false): Promise<string> {
    const library = this.library(space);
    library.copyTo(skill, this.#workspaces.skillFolder(space, conversation.id, skill.name));
    const folder = `/skills/${skill.name}`;
    const workspace = this.#workspaces.for(space, conversation);
    const outputs = new Map<string, string>();
    if (skill.loadCommands.length && workspace.sandbox.available) {
      let allowed = skill.loadConsent;
      if (!allowed && ask) {
        const answer = await ask({ kind: "permission", tool: "activate_skill", title: `Let the skill "${skill.name}" run these commands each time it loads?`, subject: skill.loadCommands.join("\n"), subjectKind: "command", reason: "They run in the sandbox and their output becomes part of the instructions.", rule: null, destructive: false });
        allowed = answer.kind === "permission" && answer.allow;
        if (allowed) library.update(skill.id, { loadConsent: true });
      }
      if (allowed) for (const command of skill.loadCommands) outputs.set(command, (await workspace.run(command, { timeoutMs: 20_000, signal: AbortSignal.timeout(25_000) })).output.trim().slice(0, 8000));
    }
    const files = library.contents(skill.id).map((file) => file.path).filter((path) => path !== "SKILL.md");
    const store = space.storeFor(conversation.id);
    const current = store.get(conversation.id);
    // Closed while its commands ran: carrying it on would bring it back.
    if (carried && !current.skills.some((entry) => entry.name === skill.name)) return "";
    store.update(conversation.id, { skills: [...current.skills.filter((entry) => entry.name !== skill.name), { id: skill.id, name: skill.name, by }], retiredSkills: current.retiredSkills.filter((name) => name !== skill.name) });
    this.#suggested.delete(conversation.id);
    const notes = [
      files.length ? `Files in ${folder}: ${files.slice(0, 40).join(", ")}${files.length > 40 ? `, and ${files.length - 40} more` : ""}. Read or run them when the instructions say so.` : "",
      skill.missingTools.length ? `This app has no ${skill.missingTools.join(", ")}; work without ${skill.missingTools.length > 1 ? "them" : "it"}.` : "",
    ].filter(Boolean).join("\n");
    return `<skill name="${skill.name}" folder="${folder}">\n${fillInstructions(skill.parsed.instructions, { folder, args, outputs })}\n</skill>${notes ? `\n${notes}` : ""}`;
  }

  readonly tool = () => defineTool({
    name: "activate_skill",
    description: "Load a skill's instructions by name. Do this first when a request matches a skill.",
    kinds: ["chat", "agent"],
    parameters: z.object({ name: z.string().min(1), arguments: z.string().optional().describe("The skill's arguments as plain values in the order its hint gives, separated by spaces") }),
    run: async ({ name, arguments: args = "" }, context) => {
      const space = this.#spaces.get(context.userId);
      const usable = this.library(space).usable(context.conversation.projectId).filter((entry) => entry.modelMayActivate);
      const skill = usable.find((entry) => entry.name === name) ?? usable.find((entry) => entry.name.toLowerCase() === name.trim().replace(/^\//, "").toLowerCase());
      if (!skill) return { ok: false, text: usable.length ? `There is no skill named "${name}". The nearest are: ${nearestNames(name, usable.map((entry) => entry.name)).join(", ")}.` : "No skills are installed.", summary: `no skill "${name}"` };
      const text = await this.activate(space, context.conversation, skill, args, "model", context.ask);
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

  /** A message that begins with `/name`. */
  async fromMessage(space: UserSpace, conversation: StoredConversation, text: string): Promise<{ skill: string; notices: EventOf<"notice">["body"][] } | undefined> {
    const match = /^\/([\w:-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
    const skill = match && this.library(space).find(conversation.projectId, match[1] as string);
    if (!match || !skill?.userMayActivate) return undefined;
    return { skill: skill.name, notices: [{ label: `skill:${skill.name}`, text: `The user started a skill. Follow it now.\n${await this.activate(space, conversation, skill, match[2]?.trim() ?? "", "user")}` }] };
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
    if (messages.length !== 1 || conversation.skills.length) { this.#suggested.delete(conversation.id); return []; }
    const usable = this.library(space).usable(conversation.projectId).filter((skill) => skill.userMayActivate);
    const scores = lexicalScores(messages[0]?.body.text ?? "", usable.map(describe));
    const names = scores.map((score, index) => ({ score, name: usable[index]?.name as string })).filter((entry) => entry.score > lowestScore(3.5, usable.length)).sort((a, b) => b.score - a.score).slice(0, 3).map((entry) => entry.name);
    if (names.length) this.#suggested.set(conversation.id, names);
    return names;
  }
  suggestions(conversationId: string): string[] { return this.#suggested.get(conversationId) ?? []; }
}
