import { notFound, UserError } from "../errors.ts";
import { entriesOf, keepsNot, passwordHere, withEntered } from "../items/page-data.ts";
import { downloadName } from "../panel/panel.ts";
import { askForSheetReason, type PanelFrames } from "../panel/frames.ts";
import { pageScriptsAllowed } from "../web/policies.ts";
import type { Handlers } from "./services.ts";

export const panelHandlers = (frames: PanelFrames): Handlers => ({
  "panel.list": { run: ({ conversationId }, { space }, s) => s.panel.list(space, conversationId) },
  "panel.content": { run: ({ conversationId, id, version }, { space }, s) => s.panel.content(space, conversationId, id, version) },
  "panel.frame": {
    run: ({ conversationId, id, version, theme, mode = "show" }, { user, space, browser, panelOrigin }, s) => {
      const item = s.panel.get(space, conversationId, id);
      if (mode === "present" && item.type !== "slides") throw new UserError("invalid", "Only slides can be presented.");
      const number = version ?? item.versions.at(-1)?.number;
      if (!item.versions.some((entry) => entry.number === number)) throw notFound("version");
      // The address stays with this version, and with the person: what they can no longer see, it no longer shows.
      const load = () => {
        try {
          if (s.accounts.user(user.id)?.disabled !== false) return undefined;
          const own = s.spaces.get(user.id);
          const { type, title, language } = s.panel.get(own, conversationId, id);
          const { content } = s.panel.content(own, conversationId, id, number);
          if (type !== "html") return { type, title, language, content };
          const why = keepsNot(s.panel, own, conversationId, id, number);
          // Where a field for a password is, not even what was kept before it came is given back.
          return { type, title, language, content, ...(why === passwordHere ? {} : { entered: { ...entriesOf(s.panel, own, conversationId, id), keeps: why === "" } }) };
        } catch (error) { if (error instanceof UserError && error.code === "not-found") return undefined; throw error; }
      };
      const token = frames.issue({ theme: mode === "print" ? "light" : theme, mode, load });
      const scripts = item.type !== "html" || mode === "print" || pageScriptsAllowed(browser);
      const why = item.type === "html" && scripts ? keepsNot(s.panel, space, conversationId, id, number) : "";
      return { url: `${panelOrigin}/panel/${token}`, scripts, keeps: item.type === "html" && scripts && why === "", reason: scripts ? why : askForSheetReason };
    },
  },
  "panel.restore": {
    run: async ({ conversationId, id, version }, { user, space }, s) => {
      const release = await s.panel.ensureRoom(user.id, Buffer.byteLength(s.panel.content(space, conversationId, id, version).content));
      try {
        const item = s.panel.restore(space, conversationId, id, version);
        s.bus.toUser(user.id, { type: "panel.changed", item });
        return item;
      } finally { release(); }
    },
  },
  "panel.download": {
    run: ({ conversationId, id, version, entered }, { user, space }, s) => {
      const item = s.panel.get(space, conversationId, id);
      const { content } = s.panel.stored(space, conversationId, id, version);
      // What was entered belongs to the item, whichever version is asked for.
      const file = entered && item.type === "html" ? withEntered(content, entriesOf(s.panel, space, conversationId, id).values) : content;
      return s.tickets.issue(user.id, { name: downloadName(item), mediaType: "application/octet-stream", open: () => file });
    },
  },
});
