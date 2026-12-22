import { globSync } from "node:fs";
import { join, relative } from "node:path";
import type { User } from "@newharness/protocol";
import { strToU8, zipSync, type Zippable } from "fflate";
import { conversationJson, conversationMarkdown } from "../conversation/export.ts";
import type { UserSpace } from "../users/space.ts";
import { readInside } from "../workspace/local.ts";

/** Tables whose rows are the person's own items; later milestones add to them. */
const skippedTables = /^(schema_version|search_texts|events|prefixes|conversations)$/;

/** One archive of everything a person made. */
export function exportEverything(space: UserSpace, user: User): Buffer {
  const files: Zippable = { "account.json": strToU8(JSON.stringify({ username: user.username, createdAt: user.createdAt }, null, 2)) };
  for (const conversation of space.conversations.all()) {
    const folder = `conversations/${conversation.createdAt.slice(0, 10)}-${conversation.id}`;
    files[`${folder}/conversation.json`] = strToU8(conversationJson(conversation, space.conversations.events(conversation.id), space.conversations.head(conversation.id)));
    files[`${folder}/conversation.md`] = strToU8(conversationMarkdown(conversation, space.conversations.path(conversation.id)));
  }
  for (const name of space.db.tables()) {
    if (skippedTables.test(name)) continue;
    files[`items/${name}.json`] = strToU8(JSON.stringify(space.db.all(`SELECT * FROM "${name}"`), (key, value: unknown) => (value instanceof Uint8Array || key === "words" ? undefined : value), 2));
  }
  for (const entry of globSync("**/*", { cwd: space.folder, withFileTypes: true })) {
    if (!entry.isFile() || entry.name.endsWith(".prompt-state")) continue;
    const path = join(entry.parentPath, entry.name);
    const bytes = readInside(space.folder, path);
    if (bytes) files[`files/${relative(space.folder, path)}`] = bytes;
  }
  return Buffer.from(zipSync(files, { level: 6 }));
}
