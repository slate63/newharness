import type { IsolationArea } from "./index.ts";

export const area: IsolationArea = {
  own: async (_ada, made, server) => {
    const { db } = server.core.services.spaces.get(made.user), at = new Date().toISOString();
    made.review = "zanzibar-review";
    made.finding = "zanzibar-finding";
    db.run("INSERT INTO reviews (id, version, hash, updated_at, created_at, workspace_id, conversation_id, state, body) VALUES (?, 1, '', ?, ?, ?, NULL, 'stopped', ?)", made.review, at, at, made.workspace, JSON.stringify({
      of: { kind: "files", paths: ["zanzibar.ts"] }, depth: "quick", wish: "", why: "", leftOut: [], notReviewed: [], done: 0, hashes: {}, pieces: [{ path: "zanzibar.ts", from: 1, to: 1, text: "1 + zanzibar", changed: [1], names: [] }],
    }));
    db.run("INSERT INTO review_findings (id, review_id, place, state, body) VALUES (?, ?, 0, 'open', ?)", made.finding, made.review, JSON.stringify({ path: "zanzibar.ts", line: 1, quote: "zanzibar", problem: "zanzibar", seriousness: "low", proposal: null, isDoubted: false }));
  },
  attacks: ({ workspace, conversation, review: id, finding: findingId }) => ({
    "reviews.start": { workspaceId: workspace, of: { kind: "changes", conversationId: conversation }, depth: "quick" }, "reviews.stop": { id }, "reviews.goOn": { id }, "reviews.decide": { id, findingId, state: "dismissed" },
    "reviews.propose": { id, findingId }, "reviews.apply": { id, findingId }, "reviews.post": { id, findingIds: [findingId] }, "reviews.files": { workspaceId: workspace, of: { kind: "changes", conversationId: conversation } },
    "reviews.list": { workspaceId: workspace }, "reviews.get": { id },
  }),
  ownOnly: [],
};
