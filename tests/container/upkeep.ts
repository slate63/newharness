/** In the container: old workspace snapshots are forgotten and newer ones still work; with --bundled, saved prompt states on the real runtime. */
import { TestClient } from "../fixtures/client.ts";
import { FakeModel } from "../fixtures/fake-model.ts";
import { psql, Stack } from "./stack.ts";

const withModel = process.argv.includes("--bundled");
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
const store = `/data/users/${userId}/conversations/${id}/checkpoints/store`;
const snapshots = () => stack.exec("server", `git --git-dir=${store} for-each-ref --format='%(refname)' refs/checkpoints | wc -l; git --git-dir=${store} count-objects`).output.trim();
const before = snapshots();
stack.exec("server", psql(`UPDATE user_${userId}.checkpoints SET at = '2020-01-01T00:00:00.000Z' WHERE event_id IN (SELECT event_id FROM user_${userId}.checkpoints ORDER BY at LIMIT 2)`));
stack.compose("restart", "server");
await stack.ready();
await new Promise((resolve) => setTimeout(resolve, 3000));
const after = snapshots();
check("snapshots over 30 days old are deleted, with their files", before.startsWith("3") && after.startsWith("1") && Number(/(\d+) objects/.exec(after)?.[1]) < Number(/(\d+) objects/.exec(before)?.[1]), `${before} -> ${after}`.replace(/\n/g, ", "));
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

if (withModel) {
  const real = new Stack("nhstates", 8106);
  real.remove();
  real.compose("create");
  real.docker("run", "--rm", "--entrypoint", "sh", "--user", "0", "-v", "nhstates_models:/to", "-v", `${process.cwd()}/.data/models:/from:ro`, "newharness-server", "-c", "cp /from/gemma-4-E4B-it-Q4_K_M.gguf /to/ && chown 10001 /to/*.gguf");
  real.up();
  await real.ready();
  const eve = new TestClient(real.port);
  await eve.signIn("setup", { code: real.setupCode(), username: "eve", password: eve.password });
  await eve.connect();
  const filler = (seed: number) => Array.from({ length: 120 }, (_, index) => `Item ${seed}-${index} is worth ${index * seed}.`).join(" ");
  const usage = async (conversation: string) => (await eve.call("conversations.performance", { id: conversation })).findLast((entry) => entry.usage)?.usage;
  const talk = async (seed: number) => { const made = await eve.call("conversations.create", { kind: "chat", effort: "off" }); await eve.say(made.id, `${filler(seed)} Say only OK.`); return made.id; };
  const one = await talk(3);
  const first = await usage(one);
  await talk(7);
  await eve.say(one, "Say only OK again.");
  const back = await usage(one);
  console.log(JSON.stringify({ first, back }));
  check("going back to a conversation does not read it again", (back?.cachedTokens ?? 0) > (first?.promptTokens ?? 0) * 0.9, JSON.stringify(back));
  const kept = await eve.call("account.storage", {});
  check("its state is in the person's own folder", kept.cacheBytes > 1e6 && real.exec("server", "ls /data/run/states | wc -l").output.trim() === "0", `${(kept.cacheBytes / 1e6).toFixed(0)} MB`);
  await eve.call("account.clearCaches", {});
  check("clear caches removes them", (await eve.call("account.storage", {})).cacheBytes === 0);
  eve.close();
  real.remove();
}
backend.closeAllConnections();
backend.close();
process.exit(failures ? 1 : 0);
