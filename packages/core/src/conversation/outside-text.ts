import type { Services } from "../server/services.ts";
import { isOutsideText } from "../storage/settings.ts";
import type { UserSpace } from "../users/space.ts";
import { isBackgroundNews } from "../workspace/engines/background.ts";

/** Tools whose results are the person's own answers or the assistant's own words. */
const ownTools = ["ask_user", "note", "todo"];

/**
 * Whether a conversation holds text the person did not write, which could be what makes the assistant do something. The one check for
 * this: it puts the warning on a change card, and makes a memory from the note tool or the memory review wait for the person even with
 * approval off. It covers:
 * - standing instructions, project instructions and messages, such as a job's task, that the assistant wrote after it had read such text;
 * - the summary of the chat that this conversation continues, and the project's reference files;
 * - a cloned or uploaded workspace the person trusts, and in any workspace the instruction files that were read into the prefix;
 * - a folder on a computer of the person, whatever was read of it;
 * - tool descriptions of MCP servers that are always loaded;
 * - for a helper, its own instructions when a workspace, a plugin, an offer or the administrator brought them, reports of other helpers in its brief or the instructions of a skill that did not come with the app, and everything the conversation it works for holds;
 * - for a helper, notes from earlier runs, when one was written after it had read such text;
 * - attached files;
 * - skills that did not come with the app, whether the person or the assistant started them or the app offered them, and prompts from MCP servers;
 * - the report of a helper that did a skill, whoever made the skill, because the helper read things of its own;
 * - results of every tool, except the three above, the side panel's, bundled skills, and what the built-in MCP server or a search in its tools says in its own words;
 * - what a command in the background printed last, which a notice tells when it has ended;
 * - text of a side-panel item that is marked as from elsewhere, once the assistant was told of it, a result of `panel` showed it or a passage of it went with a message, and what the person entered in a page, once `panel` showed it: a script of the page wrote it down;
 * - what a feature says it brought in, by its `outsideText`.
 * What the conversation was given at any time counts, also when it has since left the project or the text was changed: it stays in the history.
 * It does not cover what is there in every conversation: the names of MCP servers' tools, the short descriptions in the list of skills,
 * memories and project notes, which the person agreed to.
 */
export function holdsOutsideText(s: Services, space: UserSpace, conversationId: string): boolean {
  const { projectId, parentId, helper, seed, kind, workspaceId } = space.conversation(conversationId);
  const project = projectId ? s.projects.get(space, projectId) : undefined;
  if (seed || helper?.reports || helper?.own?.outside || helper?.own?.notesFrom || (project && project.files.length > 0)) return true;
  if ([space.settings().instructions, project?.instructions ?? ""].some((text) => isOutsideText(space.db, text))) return true;
  // Its files come from elsewhere, and the server cannot look at them. So it counts from the start, trusted or not.
  if (kind === "agent" && workspaceId && s.workspaceManager.heldOf(space, workspaceId)) return true;
  if (kind === "agent" && workspaceId && s.workspaceManager.trusted(space, workspaceId) && s.workspaceManager.kind(space, workspaceId) !== "scratch") return true;
  if (s.connectors.alwaysLoaded(space.id).some((id) => s.connectors.describe(space.id, id).transport.type !== "built-in")) return true;
  if (parentId && holdsOutsideText(s, space, parentId)) return true;
  if (s.outsideText(space, conversationId)) return true;
  const bundled = (name: string) => s.skills.library(space).find(projectId, name)?.source === "bundled";
  const store = space.storeFor(conversationId);
  return store.path(conversationId).some((event) => {
    if (event.kind === "prefix") { const { outside, parts } = store.prefix(event.id); return outside === true || parts.some((part) => ["Instruction files", "Reference files"].includes(part.name)); }
    if (event.kind === "user") return event.body.attachments.length > 0 || event.body.about?.outside === true || isOutsideText(space.db, event.body.text);
    if (event.kind === "notice") {
      if (isBackgroundNews(event.body.label)) return true;
      if (/^panel-outside(:|$)/.test(event.body.label)) return true;
      const [, from, name = ""] = /^(prompt|skill|offer):(.*)$/s.exec(event.body.label) ?? [];
      return from === "prompt" || (from !== undefined && !bundled(name));
    }
    if (event.kind !== "tool") return false;
    const detail = (event.body.detail ?? {}) as { builtIn?: boolean; foreign?: boolean; skill?: string; forked?: boolean };
    if (event.body.name === "panel") return detail.foreign === true;
    if (event.body.name === "activate_skill") return detail.forked === true || (detail.skill !== undefined && !bundled(detail.skill));
    return !ownTools.includes(event.body.name) && (detail.builtIn !== true || detail.foreign === true);
  });
}
