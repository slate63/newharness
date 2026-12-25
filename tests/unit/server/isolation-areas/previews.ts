import { previews } from "../../../../packages/core/src/preview/previews.ts";
import type { IsolationArea } from "./index.ts";

export const area: IsolationArea = {
  own: async (ada, made, server) => {
    await ada.call("workspaces.saveFile", { id: made.workspace, path: "site/index.html", text: "<p>zanzibar</p>", base: null });
    // Opened where the method opens it, because it belongs to the session of a browser.
    const { spaces } = server.core.services;
    const viewer = { space: spaces.get(made.user), sessionId: made.session, browser: "", panelOrigin: `http://localhost:${server.port}` };
    made.preview = (await previews({ spaces }).open(viewer, { workspaceId: made.workspace, file: "site/index.html" })).id;
  },
  attacks: ({ workspace, preview }) => ({
    "previews.open": { workspaceId: workspace, file: "site/index.html" }, "previews.list": { workspaceId: workspace }, "previews.renew": { id: preview }, "previews.close": { id: preview }, "previews.report": { id: preview, entries: [] },
  }),
  ownOnly: [],
};
