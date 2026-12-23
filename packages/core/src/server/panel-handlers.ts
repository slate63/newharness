import { markWebText } from "../conversation/web-text.ts";
import { notFound, UserError } from "../errors.ts";
import { isShelf } from "../items/shelf.ts";
import { downloadName } from "../panel/panel.ts";
import { type PanelFrames, scriptsOffReason } from "../panel/frames.ts";
import { pageScriptsAllowed } from "../web/policies.ts";
import type { Handlers } from "./services.ts";

export const panelHandlers = (frames: PanelFrames): Handlers => ({
  "panel.list": { run: ({ conversationId }, { space }, s) => s.panel.list(space, conversationId) },
  "panel.content": { run: ({ conversationId, id, version }, { space }, s) => s.panel.content(space, conversationId, id, version) },
  "panel.frame": {
    run: ({ conversationId, id, version, theme }, { user, space, browser, panelOrigin }, s) => {
      const item = s.panel.get(space, conversationId, id);
      const number = version ?? item.versions.at(-1)?.number;
      if (!item.versions.some((entry) => entry.number === number)) throw notFound("version");
      // The address stays with this version, and with the person: what they can no longer see, it no longer shows.
      const load = () => {
        try {
          if (s.accounts.user(user.id)?.disabled !== false) return undefined;
          const own = s.spaces.get(user.id);
          const { type, title, language } = s.panel.get(own, conversationId, id);
          return { type, title, language, content: s.panel.content(own, conversationId, id, number).content };
        } catch (error) { if (error instanceof UserError && error.code === "not-found") return undefined; throw error; }
      };
      const token = frames.issue({ theme, mode: "show", load });
      const scripts = item.type !== "html" || pageScriptsAllowed(browser);
      return { url: `${panelOrigin}/panel/${token}`, scripts, reason: scripts ? "" : scriptsOffReason };
    },
  },
  "panel.restore": {
    run: async ({ conversationId, id, version }, { user, space }, s) => {
      const release = await s.panel.ensureRoom(user.id, Buffer.byteLength(s.panel.content(space, conversationId, id, version).content));
      try {
        const item = s.panel.restore(space, conversationId, id, version);
        const number = item.versions.at(-1)?.number ?? 1;
        // In the library nobody has to be told.
        if (!isShelf(space, conversationId) && !s.engine.isRunning(conversationId)) {
          // The notice brings text of the item into this conversation, or onto a branch, that may hold none from elsewhere yet.
          if (s.panel.hasWebText(space, conversationId, id)) markWebText(s, space, conversationId);
          s.engine.append(space, conversationId, "notice", { label: item.outside ? "panel-outside" : "panel", text: `The user went back to version ${version} of "${item.title}". It is now version ${number}.\n${s.panel.content(space, conversationId, id).content.slice(0, 4000)}` });
          s.panel.markSeen(space, conversationId, id, number);
        }
        s.bus.toUser(user.id, { type: "panel.changed", item });
        return item;
      } finally { release(); }
    },
  },
  "panel.download": {
    run: ({ conversationId, id, version }, { user, space }, s) => {
      const item = s.panel.get(space, conversationId, id);
      const { content } = s.panel.stored(space, conversationId, id, version);
      return s.tickets.issue(user.id, { name: downloadName(item), mediaType: "application/octet-stream", open: () => content });
    },
  },
});
