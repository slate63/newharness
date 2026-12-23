import { isUtf8 } from "node:buffer";
import type { FileHandle } from "node:fs/promises";
import { extname, posix } from "node:path";
import type { MadeFile, PanelType, Params } from "@newharness/protocol";
import { entriesOf, writeArchive } from "../archive/archive.ts";
import { archivesOf } from "../archive/places.ts";
import type { Entry } from "../archive/walk.ts";
import { largestAttachment } from "../attachments/attachments.ts";
import { UserError } from "../errors.ts";
import { rootOf } from "../online/root.ts";
import { largestItem } from "../panel/panel.ts";
import { tellOfReferenceFile } from "../server/knowledge-handlers.ts";
import type { Handlers, Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import { sayChanged } from "../workfiles/news.ts";
import { FileError, refusalFor } from "../workspace/files.ts";
import { fittingName, numbered } from "./names.ts";

/** A text up to this size is shown. */
const largestShown = 1_000_000;
const panelTypes: Record<string, PanelType> = { ".md": "markdown", ".html": "html", ".svg": "svg", ".mmd": "diagram" };

const gone = () => new UserError("not-found", "This file is no longer there.");
const notText = () => new UserError("invalid", "Only text can be put into the side panel.");
/** Below the folder that its place stands for. */
const below = (file: MadeFile): string => file.path.split("/").slice(2).join("/");

async function opened<T>(s: Services, space: UserSpace, conversationId: string, id: string, work: (file: FileHandle, bytes: number) => Promise<T>): Promise<T> {
  const found = await s.spaces.made.open(space, conversationId, id);
  if (!found) throw gone();
  try { return await work(found.file, found.bytes); } finally { await found.file.close(); }
}
/** Up to the size it had when it was opened, because a command may still be writing to it. */
async function readAll(file: FileHandle, bytes: number): Promise<Buffer> {
  const content = Buffer.alloc(bytes);
  let done = 0;
  while (done < bytes) { const { bytesRead } = await file.read(content, done, bytes - done, done); if (!bytesRead) break; done += bytesRead; }
  return content.subarray(0, done);
}
const contentOf = (s: Services, space: UserSpace, conversationId: string, id: string, most: number, tooLarge: string): Promise<Buffer> =>
  opened(s, space, conversationId, id, (file, bytes) => { if (bytes > most) throw new UserError("invalid", tooLarge); return readAll(file, bytes); });
/** Undefined for anything that would not come out as it went in. */
const textIn = (bytes: Buffer): string | undefined => (isUtf8(bytes) && !bytes.includes(0) ? bytes.toString("utf8") : undefined);

async function withRoom<T>(s: Services, space: UserSpace, bytes: number, work: () => T | Promise<T>): Promise<T> {
  const release = await s.disk.ensureRoom(space.id, bytes);
  try { return await work(); } finally { release(); }
}

/** Writes a file under the first name that is free there, and answers its path. As for the model, because it may have written both content and name. */
async function intoWorkspace(s: Services, space: UserSpace, workspaceId: string, folder: string, name: string, bytes: Buffer): Promise<string> {
  const files = s.workspaceManager.filesFor(space, workspaceId, "model");
  const place = folder.replace(/^\/workspace(?=\/|$)/, "").replace(/^\/+|\/+$/g, "");
  const at = (file: string) => (place ? `${place}/${file}` : file);
  const fitting = fittingName(name);
  // Before a free name is looked for, or a protected file that is there already would be passed by.
  const refusal = refusalFor(at(fitting), "model");
  if (refusal) throw new UserError("refused", refusal);
  return withRoom(s, space, bytes.length, async () => {
    for (let copy = 1; ; copy++) {
      const file = numbered(fitting, copy);
      if (await files.stat(at(file))) continue;
      try { await files.writeBytes(at(file), bytes, { base: null }); } catch (error) {
        // Somebody took the name just now.
        if (error instanceof FileError && error.fileCode === "ECHANGED") continue;
        throw error;
      }
      s.workspaceManager.measureAfterWork(space, workspaceId);
      return at(file);
    }
  });
}

type Place = Params<"panel.keep">["to"];
/** Throws unless the project or the workspace is this person's. */
export function mustBeOwn(s: Services, space: UserSpace, to: Place): void {
  if ("projectId" in to) s.projects.get(space, to.projectId); else s.workspaceManager.folder(space, to.workspaceId);
}
/** Puts a file beside what is in a project or a workspace, and answers the name that was free. */
export async function keepIn(s: Services, space: UserSpace, to: Place, name: string, bytes: Buffer): Promise<string> {
  if ("workspaceId" in to) {
    const path = await intoWorkspace(s, space, to.workspaceId, to.folder, name, bytes);
    sayChanged(s, space, to.workspaceId, [path], "person");
    return posix.basename(path);
  }
  const file = await withRoom(s, space, bytes.length, () => s.projects.addFile(space, to.projectId, name, bytes, { beside: true }));
  tellOfReferenceFile(s, space, to.projectId, file);
  return file.name;
}

/** The files that a conversation takes along into a workspace. Refuses before anything else is done for it. */
export async function filesToTake(s: Services, space: UserSpace, conversationId: string): Promise<MadeFile[]> {
  const files = (await s.spaces.made.list(space, conversationId)).files.filter((file) => !file.gone);
  const large = files.find((file) => file.bytes > largestAttachment);
  if (large) throw new UserError("invalid", `${large.name} is larger than 100 MB, so the files cannot be copied into the workspace. Continue without them.`);
  await withRoom(s, space, files.reduce((sum, file) => sum + file.bytes, 0), () => undefined);
  return files;
}
/** Puts them into `from-chat`, in the folders they were in. One that was deleted meanwhile is passed over. */
export async function takeFiles(s: Services, space: UserSpace, workspaceId: string, files: readonly MadeFile[]): Promise<void> {
  for (const file of files) {
    let bytes: Buffer;
    try { bytes = await contentOf(s, space, file.conversationId, file.id, largestAttachment, `${file.name} is larger than 100 MB.`); } catch (error) {
      if (error instanceof UserError && error.code === "not-found") continue;
      throw error;
    }
    await intoWorkspace(s, space, workspaceId, posix.join("from-chat", posix.dirname(below(file))), file.name, bytes);
  }
}

/** As a walk through the folders would give them: each folder before what is in it. */
async function* walked(s: Services, space: UserSpace, files: readonly MadeFile[]): AsyncGenerator<Entry> {
  let inside: string[] = [];
  for (const { conversationId, id, path } of files.map((file) => ({ ...file, path: below(file) }))) {
    const above = path.split("/").slice(0, -1);
    const shared = above.findIndex((step, index) => step !== inside[index]);
    for (let depth = shared < 0 ? above.length : shared; depth < above.length; depth++) yield { path: Buffer.from(above.slice(0, depth + 1).join("/")), kind: "folder", bytes: 0, modified: new Date() };
    inside = above;
    const entry = { path: Buffer.from(path), kind: "file" as const };
    const found = await s.spaces.made.open(space, conversationId, id);
    if (!found) { yield { ...entry, bytes: 0, modified: new Date(), problem: "It was changed or removed meanwhile." }; continue; }
    try { const { mtime, mode } = await found.file.stat(); yield { ...entry, bytes: found.bytes, modified: mtime, mode, file: found.file }; } finally { await found.file.close(); }
  }
}
/** Files of one folder follow each other. Those that tools handed over come last and lie at the top. */
function inOrder(files: readonly MadeFile[]): MadeFile[] {
  const steps = (file: MadeFile) => below(file).split("/");
  return files.toSorted((a, b) => {
    if (a.place !== b.place) return Number(a.place === "tool") - Number(b.place === "tool");
    const [one, two] = [steps(a), steps(b)];
    const at = one.findIndex((step, index) => step !== two[index]);
    return at < 0 ? one.length - two.length : (one[at] as string) < (two[at] ?? "") ? -1 : 1;
  });
}

export const fileHandlers: Handlers = {
  "files.list": { run: ({ conversationId }, { space }, s) => s.spaces.made.list(space, conversationId) },
  "files.text": {
    run: ({ conversationId, id }, { space }, s) => opened(s, space, conversationId, id, async (file, bytes) => ({ bytes, text: bytes > largestShown ? null : (textIn(await readAll(file, bytes)) ?? null) })),
  },
  "files.download": {
    run: async ({ conversationId, id }, { space }, s) => {
      const { made } = s.spaces;
      if (id !== undefined) {
        const { name, gone: missing } = made.get(space, conversationId, id);
        if (missing) throw gone();
        return s.tickets.issue(space.id, {
          name, mediaType: "application/octet-stream",
          open: async () => {
            const found = await made.open(space, conversationId, id);
            if (!found) throw gone();
            return { body: found.file.createReadStream({ start: 0 }), bytes: found.bytes };
          },
        });
      }
      const files = inOrder((await made.list(space, conversationId)).files.filter((file) => !file.gone));
      if (!files.length) throw new UserError("not-found", "There are no files here to download.");
      const title = space.conversation(rootOf(space, conversationId)).title.replace(/[^\p{L}\p{N} ._-]/gu, "").trim() || "files";
      const { free } = archivesOf(s).places.take(space.id);
      return s.tickets.issue(space.id, { name: `${title}.zip`, mediaType: "application/zip", open: () => writeArchive(entriesOf(walked(s, space, files), ""), new AbortController().signal), done: free });
    },
  },
  "files.keep": {
    run: async ({ conversationId, id, to }, { space }, s) => {
      const { name, mediaType } = s.spaces.made.get(space, conversationId, id);
      if ("panel" in to) {
        const extension = extname(name).toLowerCase();
        const text = textIn(await contentOf(s, space, conversationId, id, largestItem, "That is too large for the side panel: at most 2 MB."));
        const type = panelTypes[extension] ?? "code";
        if (text === undefined || (type === "code" && mediaType.startsWith("image/"))) throw notText();
        // A step made the file, perhaps on another branch, so its text is never taken for the person's own.
        const item = await withRoom(s, space, Buffer.byteLength(text), () => s.panel.create(space, rootOf(space, conversationId), { type, title: name, content: text, language: type === "code" ? extension.slice(1) : "" }, "model", { outside: true }));
        s.bus.toUser(space.id, { type: "panel.changed", item });
        return { name: item.title };
      }
      // What it goes to must be the person's own, which is asked before the file is read.
      mustBeOwn(s, space, to);
      const bytes = await contentOf(s, space, conversationId, id, largestAttachment, "That file is larger than 100 MB, so it was not kept.");
      return { name: await keepIn(s, space, to, name, bytes) };
    },
  },
  "files.attach": {
    run: async ({ conversationId, id }, { space }, s) => {
      const { name } = s.spaces.made.get(space, conversationId, id);
      const bytes = await contentOf(s, space, conversationId, id, largestAttachment, "That file is larger than 100 MB.");
      return withRoom(s, space, bytes.length, () => s.attachments.add(space, rootOf(space, conversationId), name, false, bytes));
    },
  },
};
