import type { ConversationEvent } from "@newharness/protocol";
import type { StoredConversation } from "../conversation/store.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import { inside, type WorkFiles } from "./workfiles.ts";

const mostPaths = 100;
const mostNames = 20;
const label = "user-files:";

/** Tells the person's open pages that files changed. No paths: whoever shows any looks again. */
export function sayChanged({ bus }: Pick<Services, "bus">, space: UserSpace, id: string, paths: readonly string[], by: "person" | "assistant" | "command"): void {
  bus.toUser(space.id, { type: "workspace.files", id, paths: paths.length > mostPaths ? [] : paths.map(inside), by });
}

/** The files that calls of the file tools named, as far as they are in the workspace. */
function namedIn(calls: readonly { name: string; arguments: string }[]): string[] {
  return calls.filter(({ name }) => name === "edit" || name === "write").flatMap((call) => {
    try {
      const { path, move_to } = JSON.parse(call.arguments) as { path?: unknown; move_to?: unknown };
      return [path, move_to].filter((each) => typeof each === "string").map((each) => inside(each.replace(/^(~|\.)\//, ""))).filter((each) => each !== "" && !each.startsWith("/"));
    } catch { return []; }
  });
}
/** After a round of tool calls: commands and helpers can have changed anything. */
export function sayWorked(s: Pick<Services, "bus">, space: UserSpace, { kind, workspaceId }: StoredConversation, calls: readonly { name: string; arguments: string }[]): void {
  if (kind !== "agent" || !workspaceId) return;
  const paths = [...new Set(namedIn(calls))];
  if (paths.length) sayChanged(s, space, workspaceId, paths, "assistant");
  if (calls.some(({ name }) => name === "run" || name === "delegate")) sayChanged(s, space, workspaceId, [], "command");
}

const toldAt = (event: ConversationEvent): string | undefined => (event.kind === "notice" && event.body.label.startsWith(label) ? event.body.label.slice(label.length) : undefined);
/** Tells the model once what the person changed since it was last told, or since the conversation began. A helper is not told. */
export function tellModel(work: WorkFiles, space: UserSpace, { id, kind, workspaceId, parentId }: StoredConversation, append: (notice: { label: string; text: string }) => unknown): void {
  if (kind !== "agent" || !workspaceId || parentId) return;
  const last = work.lastByPerson(space, workspaceId);
  if (last === undefined) return;
  const path = space.storeFor(id).path(id);
  const since = path.map(toldAt).findLast((time) => time !== undefined) ?? path[0]?.at;
  if (since === undefined || last <= since) return;
  // A name can hold anything, also a new line that would look like the app's own words.
  const names = work.byPerson(space, workspaceId, since).map((name) => name.replace(/[\p{Cc}\u2028\u2029]/gu, " "));
  const more = names.length - mostNames;
  append({ label: label + last, text: `The user changed these files themselves: ${names.slice(0, mostNames).join(", ")}${more > 0 ? ` and ${more} more` : ""}. Read them again before you change them.` });
}
