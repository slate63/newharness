import { UserError } from "../errors.ts";
import { newConversation } from "../server/conversation-handlers.ts";
import type { Caller, Handlers, Services } from "../server/services.ts";
import { exportItem } from "./export/export-item.ts";
import { busyConverting } from "./export/run-export.ts";
import { keepItem } from "./keep.ts";
import { listLibrary } from "./library.ts";
import { clearEntries, entriesOf, saveEntries } from "./page-data.ts";
import { shelfOf } from "./shelf.ts";

/** While somebody types, a save every second or two must not count all their files again. */
const whileTyping = 60_000;
/** Files that were made and wait in memory to be downloaded, together. */
const mostHeld = 200 * 1024 * 1024;
let held = 0;
const languageOf = (type: string, language = ""): string => (type === "code" ? language.trim() : "");

/** `write` does not wait for anything, so what it compares cannot change before it has written. */
async function withRoom<T>(s: Services, userId: string, bytes: number, write: () => T, freshMs?: number): Promise<T> {
  const release = await s.panel.ensureRoom(userId, bytes, freshMs);
  try { return write(); } finally { release(); }
}
/** A new chat with the copy in it, or none at all. */
function intoNewChat(s: Services, { user, space }: Caller, from: { conversationId: string; id: string }) {
  const { id } = newConversation(s, user, space, { kind: "chat" });
  try {
    const item = s.panel.copy(space, from, id);
    s.engine.announce(space, id);
    return item;
  } catch (error) { space.deleteConversation(id); throw error; }
}

export const itemHandlers: Handlers = {
  "panel.create": {
    run: async ({ conversationId, type, title, language, content }, { user, space }, s) => {
      if (conversationId !== undefined) space.conversation(conversationId);
      const item = await withRoom(s, user.id, Buffer.byteLength(content), () => s.panel.create(space, conversationId ?? shelfOf(space), { type, title, content, language: languageOf(type, language) }, "user"));
      s.bus.toUser(user.id, { type: "panel.changed", item });
      return item;
    },
  },
  "panel.save": {
    run: async ({ conversationId, id, baseHash, content, changes }, { user, space }, s) => {
      if ((content === undefined) === (changes === undefined)) throw new UserError("invalid", "Give either the whole text or the changes in it.");
      const change = content === undefined ? { changes: changes ?? [] } : { content };
      const bytes = s.panel.bytesToSave(space, conversationId, id, baseHash, change);
      if (bytes === null) return s.panel.get(space, conversationId, id);
      const item = await withRoom(s, user.id, bytes, () => s.panel.save(space, conversationId, id, baseHash, change), whileTyping);
      s.bus.toUser(user.id, { type: "panel.changed", item });
      return item;
    },
  },
  "panel.update": {
    run: ({ conversationId, id, title, language, dataOpen }, { user, space }, s) => {
      const { type } = s.panel.get(space, conversationId, id);
      const item = s.panel.change(space, conversationId, id, { title, language: language === undefined ? undefined : languageOf(type, language), dataOpen });
      s.bus.toUser(user.id, { type: "panel.changed", item });
      return item;
    },
  },
  "panel.delete": {
    run: ({ conversationId, id }, { user, space }, s) => {
      s.panel.remove(space, conversationId, id);
      s.bus.toUser(user.id, { type: "panel.deleted", conversationId, id });
      return {};
    },
  },
  "panel.copyTo": {
    run: async ({ conversationId, id, to }, caller, s) => {
      const { user, space } = caller;
      const from = { conversationId, id };
      const { bytes } = s.panel.get(space, conversationId, id);
      if (to.place === "chat") space.conversation(to.id);
      const item = await withRoom(s, user.id, bytes, () => (to.place === "new-chat" ? intoNewChat(s, caller, from) : s.panel.copy(space, from, to.place === "chat" ? to.id : shelfOf(space))));
      s.bus.toUser(user.id, { type: "panel.changed", item });
      return item;
    },
  },
  "panel.export": {
    run: async (params, { user, space }, s) => {
      if (held >= mostHeld) throw busyConverting();
      const { name, mediaType, bytes, lost } = await exportItem(s, space, params);
      held += bytes.length;
      return { ...s.tickets.issue(user.id, { name, mediaType, open: () => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length), done: () => { held -= bytes.length; } }), lost };
    },
  },
  "panel.keep": { run: (params, { space }, s) => keepItem(s, space, params) },
  "panel.data": { run: ({ conversationId, id }, { space }, s) => entriesOf(s.panel, space, conversationId, id) },
  "panel.saveData": {
    run: async ({ conversationId, id, changes }, { user, space }, s) => {
      s.panel.get(space, conversationId, id);
      const bytes = changes.reduce((sum, [name, value]) => sum + (value === null ? 0 : Buffer.byteLength(name) + Buffer.byteLength(value)), 0);
      const kept = await withRoom(s, user.id, bytes, () => saveEntries(s.panel, space, conversationId, id, changes), whileTyping);
      s.bus.toUser(user.id, { type: "panel.data-changed", conversationId, id, ...kept });
      return { revision: kept.revision };
    },
  },
  "panel.clearData": {
    run: ({ conversationId, id }, { user, space }, s) => {
      const cleared = clearEntries(s.panel, space, conversationId, id);
      if (cleared) s.bus.toUser(user.id, { type: "panel.data-changed", conversationId, id, ...cleared });
      return {};
    },
  },
  "library.list": { run: (params, { space }, s) => listLibrary(s, space, params) },
  "library.attachment": {
    run: async ({ conversationId, id }, { user, space }, s) => {
      const opened = async () => {
        const found = await s.attachments.open(space, conversationId, id);
        if (!found) throw new UserError("not-found", "This file is no longer there.");
        return found;
      };
      const { name, file } = await opened();
      await file.close();
      return s.tickets.issue(user.id, { name, mediaType: "application/octet-stream", open: async () => { const { file: body } = await opened(); return { body: body.createReadStream({ start: 0 }), bytes: (await body.stat()).size }; } });
    },
  },
};
