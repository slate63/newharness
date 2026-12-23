import type { Attachment, ModelRef } from "@newharness/protocol";
import { plainName } from "../conversation/source.ts";
import type { EventOf, StoredConversation } from "../conversation/store.ts";
import { UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import { sha256 } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";
import { chooseModel } from "./choice.ts";
import { parseHelper } from "./file.ts";
import { type Helper, helperKinds, mayUse, type OwnCopy } from "./kinds.ts";
import { copyOf } from "./offer.ts";
import { type HelperPlace, helpersOf } from "./own.ts";
import { noHelper } from "./plan.ts";

const agentOnly = "Helpers work in agent work only.";
/** What `delegate` takes as one task. */
const longestTask = 20_000;

/** Why a name starts nothing, for the person who wrote it. */
function whyNot(s: Services, space: UserSpace, conversation: StoredConversation, name: string): string {
  const there = helpersOf(s).list(space, conversation).filter((helper) => helper.name === name);
  if (there.some((helper) => helper.changed)) return `The helper "${name}" changed since you switched it on. Look at it again.`;
  if (there.some((helper) => helper.enabled)) return `At most 20 helpers can be used in one conversation. Pin "${name}", or switch another one off.`;
  if (there.length) return `The helper "${name}" is switched off.`;
  return noHelper(name, helpersOf(s).usable(space, conversation).map((helper) => helper.name));
}

/** The call that a message such as `/helper:release-notes for version 2` carries. It is refused here when it could not start, so that nothing is written down. */
export async function helperFromMessage(s: Services, space: UserSpace, conversation: StoredConversation, text: string, files: readonly Attachment[]): Promise<EventOf<"user">["body"]["start"]> {
  const match = /^\/helper:([\w:-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!match) return undefined;
  const [, name = "", said = ""] = match;
  if (conversation.kind !== "agent") throw new UserError("refused", agentOnly);
  if (!mayUse(conversation, "delegate")) throw new UserError("refused", "A helper cannot start another one.");
  await helpersOf(s).prepare(space, conversation);
  if (!Object.hasOwn(helperKinds, name) && !helpersOf(s).find(space, conversation, name)) throw new UserError("refused", whyNot(s, space, conversation, name));
  if (!said.trim()) throw new UserError("invalid", "Say what the helper should do, after its name.");
  const task = [said, files.length && `These files came with the message, and you cannot read them: ${files.map((file) => plainName(file.name)).join(", ")}. If you need one, say so in your report.`].filter(Boolean).join("\n\n");
  if (task.length > longestTask) throw new UserError("invalid", "That is too long to start a helper with. Put it in a file in the workspace and name the file.");
  return { tool: "delegate", arguments: JSON.stringify({ tasks: [{ id: name.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40), helper: name, task }] }) };
}

/** For agent work with a helper itself: what its conversation carries, and the model it names when that can be used. */
export async function helperFor(s: Services, space: UserSpace, { kind, ...place }: HelperPlace & { kind: string }, wanted: { id: string } | { text: string }): Promise<{ helper: Helper & { own: OwnCopy }; model?: ModelRef }> {
  if (kind !== "agent") throw new UserError("refused", agentOnly);
  const { name, ...own } = "text" in wanted ? fromText(wanted.text) : await kept(s, space, place, wanted.id);
  const { model } = chooseModel(s.connections, space.id, own.model);
  return { helper: { kind: name, files: null, taskId: "", own }, ...(model ? { model } : {}) };
}
async function kept(s: Services, space: UserSpace, place: HelperPlace, id: string): Promise<OwnCopy & { name: string }> {
  await helpersOf(s).prepare(space, place);
  const found = helpersOf(s).usable(space, place).find((helper) => helper.id === id);
  if (!found) throw new UserError("refused", "This helper cannot be used here. Look at it, and switch it on first.");
  return { ...copyOf(found), name: found.name };
}
/** One that the person is writing. It is kept nowhere, so it has no place for notes. */
function fromText(text: string): OwnCopy & { name: string } {
  const { name, instructions, tools, writes, model, effort, mode, skills, servers, steps } = parseHelper(text, "user");
  return { name, id: "", hash: sha256(text), brief: instructions, tools, writes, model, effort, mode, skills, servers, maxTurns: steps, notes: "", keepsNotes: false, outside: false };
}
/** The skills that a helper's file names, for the first message to its own conversation. Nobody is asked there, so commands that a skill runs as it loads are left out unless they were allowed before. */
export async function skillsAtFirst(s: Services, space: UserSpace, conversation: StoredConversation): Promise<EventOf<"notice">["body"][]> {
  const names = conversation.parentId ? undefined : conversation.helper?.own?.skills;
  if (!names?.length || space.storeFor(conversation.id).path(conversation.id).some((event) => event.kind === "user")) return [];
  const { notices, problems } = await s.skills.forHelper(space, conversation, names, async () => ({ kind: "permission", allow: false }));
  return [...notices, ...(problems.length ? [{ label: "hint", text: problems.join("\n") }] : [])];
}
