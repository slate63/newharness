import type { IsolationArea } from "./index.ts";

const target = { kind: "file" as const, path: "a.ts", side: "new" as const, from: 1, to: 1, quote: "zanzibar", hash: "" };

export const area: IsolationArea = {
  own: async (ada, made) => { made.comment = (await ada.call("comments.save", { conversationId: made.conversation, target, text: "about zanzibar" })).id; },
  attacks: ({ conversation, comment }) => ({
    "comments.list": { conversationId: conversation }, "comments.save": { conversationId: conversation, id: comment, version: 1, target, text: "mine now" }, "comments.remove": { conversationId: conversation, id: comment },
  }),
  ownOnly: [],
};
