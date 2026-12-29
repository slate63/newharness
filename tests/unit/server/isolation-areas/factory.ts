import type { IsolationArea } from "./index.ts";

const settings = {
  checks: [{ name: "zanzibar", command: "zanzibar", minutes: 1 }], tests: { all: "zanzibar {report}", one: "zanzibar {file} {report}", minutes: 1 }, testFiles: ["**/*.test.ts"], locked: [],
  limits: { files: 10, lines: 300, minutes: 60, turns: 100, hours: 4 }, models: { brief: null, work: null },
};
const brief = { happens: "zanzibar", should: "zanzibar", show: "zanzibar", files: [], statements: ["zanzibar one", "zanzibar two"], outOfScope: "" };

export const area: IsolationArea = {
  own: async (_ada, made, server) => {
    const { db } = server.core.services.spaces.get(made.user), at = new Date().toISOString();
    made.line = "zanzibar-line";
    made.order = "zanzibar-order";
    db.run("INSERT INTO factory_lines (id, version, hash, updated_at, workspace_id, body) VALUES (?, 1, '', ?, ?, ?)", made.line, at, made.workspace, JSON.stringify({ name: "zanzibar", base: "main", settings, on: false, problem: "", tried: null, packages: null }));
    db.run("INSERT INTO work_orders (id, number, version, hash, created_at, updated_at, line_id, state, workspace_id, body) VALUES (?, 1, 1, '', ?, ?, ?, 'approve', NULL, ?)", made.order, at, at, made.line, JSON.stringify({
      title: "zanzibar", report: "zanzibar", asks: null, reason: "", try: 0, brief, briefHash: "zanzibar", base: null, branch: null, conversationId: null, test: null, changed: null, commit: null,
      settings: null, held: null, seen: null, judged: null, leavingSeen: null, testHash: null, shown: [], packages: null, round: 0, unanswered: 0, workedMs: 0, released: [], lastMark: "", lastOutput: "",
    }));
    db.run("INSERT INTO work_order_log (order_id, seq, at, state, body) VALUES (?, 1, ?, 'approve', ?)", made.order, at, JSON.stringify({ reason: "zanzibar", conversationId: null, commit: null, results: [] }));
  },
  attacks: ({ workspace: workspaceId, line, order: id }) => ({
    "factory.propose": { workspaceId }, "factory.saveLine": { id: line, version: 1, workspaceId, name: "mine", settings }, "factory.deleteLine": { id: line }, "factory.tryChecks": { id: line }, "factory.switchLine": { id: line, on: true },
    "factory.order": { id }, "factory.create": { lineId: line, title: "mine", report: "mine" }, "factory.saveBrief": { id, version: 1, brief }, "factory.approve": { id, briefHash: "zanzibar" }, "factory.release": { id, path: "package.json" },
    "factory.goOn": { id }, "factory.turnDown": { id, reason: "mine" }, "factory.deleteOrder": { id },
  }),
  ownOnly: ["factory.lines", "factory.orders"],
};
