/** In the container: old workspace snapshots are forgotten and newer ones still work. */
import { TestClient } from "../fixtures/client.ts";
import { FakeModel } from "../fixtures/fake-model.ts";
import { psql, Stack } from "./stack.ts";

const model = new FakeModel();
const backend = await model.listen(0, "127.0.0.1");
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "pass" : "FAIL"}  ${name}${detail ? `  [${detail.slice(0, 400)}]` : ""}`); if (!ok) failures++; };
const stack = new Stack("nhupkeep", 8105, { NH_MODEL_ADDRESS: `http://host.docker.internal:${(backend.address() as { port: number }).port}` });
stack.remove();
stack.up();
await stack.ready();
const ada = new TestClient(stack.port);
await ada.signIn("setup", { code: stack.setupCode(), username: "ada", password: ada.password });
await ada.connect();
const userId = (await ada.call("server.info", {})).user.id;

const workspace = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
const { id } = await ada.call("conversations.create", { kind: "agent", workspaceId: workspace.id, mode: "accept-edits" });
for (const [index, text] of ["one", "two", "three"].entries()) {
  model.script = (request) => (request.messages.at(-1)?.role === "tool" ? { text: "ok" } : { calls: [{ name: "write", args: { path: "note.txt", content: `${text}\n` } }] });
  await ada.say(id, `write ${index}`);
}
const objects = `/data/users/${userId}/snapshots/objects`;
const contents = () => Number(stack.exec("server", `find ${objects} -type f | wc -l`).output.trim());
const before = contents();
// What was stored within the last hour always stays.
stack.exec("server", `find ${objects} -type f -exec touch -d "2 hours ago" {} +`);
stack.exec("server", psql(`UPDATE user_${userId}.checkpoints SET at = '2020-01-01T00:00:00.000Z' WHERE event_id IN (SELECT event_id FROM user_${userId}.checkpoints ORDER BY at LIMIT 2)`));
stack.compose("restart", "server");
await stack.ready();
await new Promise((resolve) => setTimeout(resolve, 3000));
const after = contents();
check("snapshots over 30 days old are deleted, with their files", before === 5 && after === 2, `${before} -> ${after}`);
const again = new TestClient(stack.port);
await again.signIn("signin", { username: "ada", password: ada.password });
await again.connect();
const view = await again.call("conversations.open", { id });
const last = view.events.findLast((event) => event.kind === "user")?.id as string;
await again.call("changes.rewind", { conversationId: id, eventId: last, what: "files" });
check("a newer snapshot still restores the files", (await again.call("workspaces.file", { id: workspace.id, path: "note.txt" })).text === "two\n");
again.close();
ada.close();
stack.remove();
backend.closeAllConnections();
backend.close();
process.exit(failures ? 1 : 0);
