import type { IsolationArea } from "./index.ts";

export const area: IsolationArea = {
  own: async () => {},
  attacks: ({ conversation }) => ({
    "web.pages": { conversationId: conversation }, "web.pageText": { conversationId: conversation, number: 1 },
    // Administration, refused to a member whatever the parameters.
    "web.settings": {}, "web.saveSettings": { provider: "wikipedia" }, "web.test": {},
  }),
  ownOnly: ["web.status"],
};
