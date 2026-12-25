import { setImmediate } from "node:timers/promises";
import type { LeaveOut, Result, Sizes, User } from "@newharness/protocol";
import { type ArchiveEntry, entriesOf } from "../archive/archive.ts";
import { countedOnce, leaving } from "../archive/sizes.ts";
import { walk } from "../archive/walk.ts";
import { conversationJson, conversationMarkdown } from "../conversation/export.ts";
import { copiesOf } from "../shares/store.ts";
import { unfinished, type UserSpace } from "../users/space.ts";
import type { Services } from "./services.ts";

/** Tables whose rows are not the person's own items: the conversations are written apart, and nothing of the states of workspaces goes along. */
const skippedTables = /^(schema_version|search_texts|events|prefixes|conversations|checkpoints|snapshot_pins)$/;

const about = `This is what the server stores for you. It is for taking your data away and cannot be loaded back in.

Not in here:
- Passwords and keys.
- Private conversations.
- Snapshots of workspaces, which are kept to undo changes.
- Temporary files.
- Copies of conversations that were not finished yet.
- What programs of MCP servers keep for themselves, and their sign-ins.
- Workspaces, git history and installed packages that you chose to leave out.
- Folders of the server's machine.
- What other people share with you.

Files that could not be packed, such as those that the server cannot read, are listed in left-out.txt. Without that file there were none.
`;

/** Folders of the app's own at the top of a person's folder, and in the folder of each conversation. */
const ownFolders = new Set(["tmp", "snapshots", "connectors", "plugins"]);
const ownInConversation = new Set(["tmp", "checkpoints"]);

/** Whether a file or folder stays out of the export. `path` is relative to the person's folder. Only the app's own places count, so a person's file may have any name. */
export function leftOutOfExport(path: string): boolean {
  const [top = "", conversation = "", part = ""] = path.split("/");
  if (top !== "conversations") return ownFolders.has(top);
  return conversation.endsWith(unfinished) || ownInConversation.has(part);
}

/** `workspaces` left out means all. `leaveOut` is about them only. */
export type ExportChoice = { workspaces?: string[] | undefined; leaveOut?: LeaveOut | undefined };
type Own = { id: string; name: string };

/** The workspaces to pack. A folder of the server's machine is none of them. */
function chosen({ workspaceManager: manager }: Pick<Services, "workspaceManager">, space: UserSpace, { workspaces }: ExportChoice): Own[] {
  const own = manager.own(space);
  // One that is not there, or not theirs, fails here.
  return workspaces ? [...new Set(workspaces)].flatMap((id) => { manager.name(space, id); return own.filter((each) => each.id === id); }) : own;
}
/** The name is the person's own words, and must not become a path that leads elsewhere. */
const folderOf = ({ id, name }: Own): string => `workspaces/${name.replace(/[^\p{L}\p{N} ._-]/gu, "").slice(0, 100).trim() || "workspace"}-${id.slice(0, 6)}`;

/** What an export would hold. The texts of conversations count as they are stored, which is about what they become. */
export async function exportSizes(s: Pick<Services, "spaces" | "workspaceManager">, space: UserSpace, choice: ExportChoice = {}): Promise<Result<"account.exportSizes">> {
  const signal = AbortSignal.timeout(10_000);
  const none: Sizes = { bytes: 0, files: 0, gitBytes: 0, packageBytes: 0, whole: true };
  const [files, workspaces] = await Promise.all([
    countedOnce(s, space.id, space.folder, { skip: leftOutOfExport, signal }),
    Promise.all(chosen(s, space, choice).map(async (own) => ({
      ...own, ...await s.workspaceManager.toArchive(space, own.id).then(({ root }) => countedOnce(s, space.id, root, { ...(choice.leaveOut && { leaveOut: choice.leaveOut }), signal })).catch(() => none),
    }))),
  ]);
  const { number } = space.db.get("SELECT count(*) AS number FROM conversations") ?? {};
  const { bytes } = space.db.get("SELECT coalesce(sum(length(body)), 0) AS bytes FROM events") ?? {};
  const sum = (part: "bytes" | "files" | "gitBytes" | "packageBytes") => workspaces.reduce((all, each) => all + each[part], 0);
  const copies = copiesOf(s, space.id);
  return {
    bytes: files.bytes + Number(bytes) + sum("bytes") + copies.reduce((all, { text }) => all + Buffer.byteLength(text), 0), files: files.files + 2 * Number(number) + sum("files") + copies.length, gitBytes: sum("gitBytes"), packageBytes: sum("packageBytes"),
    whole: files.whole && workspaces.every(({ whole }) => whole), workspaces,
  };
}

/** Everything a person made, read as it is asked for, so that nobody else waits for a large export. */
export async function* exportEntries(s: Pick<Services, "spaces" | "workspaceManager">, space: UserSpace, user: User, choice: ExportChoice): AsyncGenerator<ArchiveEntry> {
  yield { path: "about.txt", text: about };
  yield { path: "account.json", text: JSON.stringify({ username: user.username, createdAt: user.createdAt }, null, 2) };
  for (const { id } of space.conversations.all()) {
    await setImmediate();
    if (!space.conversations.has(id)) continue;
    const conversation = space.conversations.get(id);
    const folder = `conversations/${conversation.createdAt.slice(0, 10)}-${id}`;
    yield { path: `${folder}/conversation.json`, text: conversationJson(conversation, space.conversations.events(id), space.conversations.head(id)) };
    yield { path: `${folder}/conversation.md`, text: conversationMarkdown(conversation, space.conversations.path(id)) };
  }
  for (const name of space.db.tables()) {
    if (skippedTables.test(name)) continue;
    await setImmediate();
    yield { path: `items/${name}.json`, text: JSON.stringify(space.db.all(`SELECT * FROM "${name}"`), (key, value: unknown) => (value instanceof Uint8Array || key === "words" ? undefined : value), 2) };
  }
  yield* entriesOf(walk(space.folder, { skip: leftOutOfExport }), "files");
  // The copies the person shows to others lie outside their folder.
  for (const { name, text } of copiesOf(s, space.id)) { await setImmediate(); yield { path: `shares/${name}.json`, text }; }
  for (const own of chosen(s, space, { workspaces: choice.workspaces?.filter((id) => s.workspaceManager.has(space, id)) })) {
    const folder = folderOf(own);
    const root = await s.workspaceManager.toArchive(space, own.id).then((found) => found.root, () => undefined);
    let begun = false;
    try {
      if (root) for await (const entry of entriesOf(walk(root, { skip: leaving(choice.leaveOut) }), folder)) { begun = true; yield entry; }
    } catch (error) {
      // Only what cannot be opened at all is passed over. Half of a workspace must not look like all of it.
      if (begun || !["ENOENT", "ENOTDIR", "ELOOP", "EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      yield { path: folder, leftOut: "The server cannot read this workspace." };
    }
    if (!root) yield { path: folder, leftOut: "The server cannot read this workspace." };
  }
}
