import type { IsolationArea } from "./index.ts";

export const area: IsolationArea = {
  own: async () => {},
  attacks: ({ conversation, item, attachment }) => {
    const of = { conversationId: conversation, id: item };
    return {
      "panel.create": { conversationId: conversation, type: "markdown", title: "Mine", content: "x" }, "panel.save": { ...of, baseHash: "0".repeat(64), content: "x" }, "panel.update": { ...of, title: "Mine" },
      "panel.delete": of, "panel.copyTo": { ...of, to: { place: "new-chat" } }, "panel.export": { ...of, format: "md" }, "library.attachment": { conversationId: conversation, id: attachment },
    };
  },
  ownOnly: ["library.list"],
};
