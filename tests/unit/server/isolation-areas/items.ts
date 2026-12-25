import type { IsolationArea } from "./index.ts";

export const area: IsolationArea = {
  own: async () => {},
  attacks: ({ conversation, item, attachment, project }) => {
    const of = { conversationId: conversation, id: item };
    return {
      "panel.create": { conversationId: conversation, type: "markdown", title: "Mine", content: "x" }, "panel.save": { ...of, baseHash: "0".repeat(64), content: "x" }, "panel.update": { ...of, title: "Mine" },
      "panel.delete": of, "panel.copyTo": { ...of, to: { place: "new-chat" } }, "panel.export": { ...of, format: "md" }, "panel.keep": { ...of, format: "source", to: { projectId: project } }, "library.attachment": { conversationId: conversation, id: attachment },
      "panel.data": of, "panel.saveData": { ...of, changes: [["mine", "x"]] }, "panel.clearData": of,
    };
  },
  ownOnly: ["library.list"],
};
