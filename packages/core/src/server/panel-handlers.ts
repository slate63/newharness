import { downloadName } from "../panel/panel.ts";
import { type PanelFrames, scriptsOffReason } from "../panel/frames.ts";
import { pageScriptsAllowed } from "../web/policies.ts";
import type { Handlers } from "./services.ts";

export const panelHandlers = (frames: PanelFrames): Handlers => ({
  "panel.list": { run: ({ conversationId }, { space }, s) => s.panel.list(space, conversationId) },
  "panel.content": { run: ({ conversationId, id, version }, { space }, s) => s.panel.content(space, conversationId, id, version) },
  "panel.frame": {
    run: ({ conversationId, id, version, theme }, { space, browser, panelOrigin }, s) => {
      const item = s.panel.get(space, conversationId, id);
      const token = frames.issue({ type: item.type, title: item.title, language: item.language, theme, content: s.panel.content(space, conversationId, id, version).content });
      const scripts = item.type !== "html" || pageScriptsAllowed(browser);
      return { url: `${panelOrigin}/panel/${token}`, scripts, reason: scripts ? "" : scriptsOffReason };
    },
  },
  "panel.restore": {
    run: ({ conversationId, id, version }, { user, space }, s) => {
      const item = s.panel.restore(space, conversationId, id, version);
      if (!s.engine.isRunning(conversationId)) s.engine.append(space, conversationId, "notice", { label: "panel", text: `The user went back to version ${version} of "${item.title}". It is now version ${item.versions.at(-1)?.number}.\n${s.panel.content(space, conversationId, id).content.slice(0, 4000)}` });
      s.bus.toUser(user.id, { type: "panel.changed", item });
      return item;
    },
  },
  "panel.download": {
    run: ({ conversationId, id, version }, { user, space }, s) => {
      const item = s.panel.get(space, conversationId, id);
      const { content } = s.panel.content(space, conversationId, id, version);
      return s.tickets.issue(user.id, { name: downloadName(item), mediaType: "application/octet-stream", open: () => content });
    },
  },
});
