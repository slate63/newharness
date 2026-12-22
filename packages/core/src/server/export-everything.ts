import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { User } from "@newharness/protocol";
import { strToU8, zipSync, type Zippable } from "fflate";
import { conversationJson, conversationMarkdown } from "../conversation/export.ts";
import { unfinished, type UserSpace } from "../users/space.ts";
import { readInside } from "../workspace/local.ts";

/** Tables whose rows are the person's own items; later milestones add to them. */
const skippedTables = /^(schema_version|search_texts|events|prefixes|conversations)$/;

const about = `This is what the server stores for you. It is for taking your data away and cannot be loaded back in.

Not in here:
- Workspaces. Download them on their own pages.
- Private conversations.
- Snapshots of workspaces, which are kept to undo changes.
- Temporary files.
- Copies of conversations that were not finished yet.
- What programs of MCP servers keep for themselves, and their sign-ins.
- Passwords and keys.
- Files and folders that the server cannot read.
`;

/** Folders of the app's own at the top of a person's folder, and in the folder of each conversation. */
const ownFolders = new Set(["tmp", "snapshots", "connectors"]);
const ownInConversation = new Set(["tmp", "checkpoints"]);

/** Whether a file or folder stays out of the export. `path` is relative to the person's folder. Only the app's own places count, so a person's file may have any name. */
export function leftOutOfExport(path: string): boolean {
  const [top = "", conversation = "", part = ""] = path.split("/");
  if (top !== "conversations") return ownFolders.has(top);
  return conversation.endsWith(unfinished) || ownInConversation.has(part);
}

/** Why a file or folder is passed over: it is gone or something else by now, or cannot be read. */
const passedOver = new Set(["ENOENT", "ENOTDIR", "ELOOP", "EACCES", "EPERM", "ENAMETOOLONG"]);
function ifReadable<T>(read: () => T): T | undefined {
  try { return read(); } catch (error) {
    if (passedOver.has((error as NodeJS.ErrnoException).code ?? "")) return undefined;
    throw error;
  }
}

/** Every file below the person's folder that belongs in the export, hidden ones too. Links are not followed. */
function* filesOf(root: string): Generator<string> {
  const folders = [""];
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    for (const entry of ifReadable(() => readdirSync(join(root, folder), { withFileTypes: true })) ?? []) {
      const path = folder ? `${folder}/${entry.name}` : entry.name;
      if (leftOutOfExport(path)) continue;
      if (entry.isDirectory()) folders.push(path);
      else if (entry.isFile()) yield path;
    }
  }
}

/** One archive of everything a person made. */
export function exportEverything(space: UserSpace, user: User): Buffer {
  const files: Zippable = { "about.txt": strToU8(about), "account.json": strToU8(JSON.stringify({ username: user.username, createdAt: user.createdAt }, null, 2)) };
  for (const conversation of space.conversations.all()) {
    const folder = `conversations/${conversation.createdAt.slice(0, 10)}-${conversation.id}`;
    files[`${folder}/conversation.json`] = strToU8(conversationJson(conversation, space.conversations.events(conversation.id), space.conversations.head(conversation.id)));
    files[`${folder}/conversation.md`] = strToU8(conversationMarkdown(conversation, space.conversations.path(conversation.id)));
  }
  for (const name of space.db.tables()) {
    if (skippedTables.test(name)) continue;
    files[`items/${name}.json`] = strToU8(JSON.stringify(space.db.all(`SELECT * FROM "${name}"`), (key, value: unknown) => (value instanceof Uint8Array || key === "words" ? undefined : value), 2));
  }
  for (const path of filesOf(space.folder)) {
    const bytes = ifReadable(() => readInside(space.folder, join(space.folder, path)));
    if (bytes) files[`files/${path}`] = bytes;
  }
  return Buffer.from(zipSync(files, { level: 6 }));
}
