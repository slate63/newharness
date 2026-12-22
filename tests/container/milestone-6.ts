/** Milestone 6 in the container on a scripted model: workspaces, permissions, checkpoints, network, helpers and plan mode. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import type { Workspace } from "../../packages/protocol/src/index.ts";
import { TestClient } from "../fixtures/client.ts";
import { FakeModel, type FakeReply } from "../fixtures/fake-model.ts";
import { Stack } from "./stack.ts";

const model = new FakeModel();
const backend = await model.listen(0, "127.0.0.1");
const stack = new Stack("nhaccept6", 8096, { NH_MODEL_ADDRESS: `http://host.docker.internal:${(backend.address() as { port: number }).port}` });
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "pass" : "FAIL"}  ${name}${ok && !detail ? "" : `  [${detail.slice(0, 500)}]`}`); if (!ok) failures++; };
stack.remove();
stack.up();
await stack.ready();
const client = new TestClient(stack.port);
await client.signIn("setup", { code: stack.setupCode(), username: "ada", password: client.password });
await client.connect();

/** Plays scripted turns, answering prompts through `decide`; returns the settled view and the prompts seen. */
const play = async (id: string, text: string, turns: FakeReply[], decide: (request: { tool: string; subject: string; destructive: boolean }) => boolean = () => true) => {
  let turn = 0;
  model.script = () => turns[turn++] ?? { text: "Done." };
  const asked: { tool: string; subject: string; destructive: boolean }[] = [];
  const { eventId } = await client.call("conversations.send", { id, text });
  for (let i = 0; i < 600; i++) {
    const view = await client.call("conversations.open", { id });
    for (const request of view.pending) {
      if (request.kind !== "permission") continue;
      asked.push(request);
      const answer = { id, requestId: request.id, answer: { kind: "permission" as const, allow: decide(request) } };
      await (request.tool === "network" ? client.confirmed("conversations.answer", answer) : client.call("conversations.answer", answer));
    }
    if (view.conversation.activity === "idle") return { view, asked, eventId, results: view.events.filter((event) => event.kind === "tool") };
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error("did not settle");
};
const call = (name: string, args: object): FakeReply => ({ calls: [{ name, args }] });
const read = async (workspace: string, path: string) => (await client.call("workspaces.file", { id: workspace, path })).text;

// An uploaded project, with instruction files and a link that points outside.
const source = join(mkdtempSync(join(tmpdir(), "nh-up-")), "project");
mkdirSync(join(source, "src"), { recursive: true });
writeFileSync(join(source, "AGENTS.md"), "Always say heron.\n@docs.md\n");
writeFileSync(join(source, "docs.md"), "Imported rule: be brief.\n");
writeFileSync(join(source, "CLAUDE.md"), "@AGENTS.md\n");
writeFileSync(join(source, ".gitignore"), "ignored/\n");
writeFileSync(join(source, "src/app.py"), "def add(a, b):\n    return a - b\n\n\ndef twice(x):\n    return x * 2\n");
writeFileSync(join(source, "src/data.json"), '{"a": 1}\n');
symlinkSync("/etc/passwd", join(source, "passwd-link"));
const archive = gzipSync(execFileSync("tar", ["-cf", "-", "-C", "..", "project"], { cwd: source }));
const uploaded = JSON.parse((await client.http("POST", "/api/workspace?name=project.tar.gz", archive)).body) as Workspace & { problem: string };
check("an archive becomes a workspace, one folder deep, and is not trusted yet", uploaded.name === "project" && !uploaded.trusted && uploaded.instructionFiles.join() === "AGENTS.md,CLAUDE.md", JSON.stringify(uploaded));
const id = uploaded.id;
const agent = async (mode: "ask" | "accept-edits" | "plan" = "ask", workspaceId = id) => (await client.call("conversations.create", { kind: "agent", workspaceId, mode, effort: "off" })).id;

const untrusted = await agent();
await play(untrusted, "hello", [{ text: "hi" }]);
check("instruction files are not read before trust", !JSON.stringify(model.requests.at(-1)?.messages).includes("heron"));
await client.call("workspaces.update", { id, trusted: true });
const first = await agent();
await play(first, "hello", [{ text: "hi" }]);
const system = String(model.requests.at(-1)?.messages[0]?.content);
check("after trust both load once, imports included", system.split("Always say heron.").length === 2 && system.split("Imported rule").length === 2, system.slice(-400));
check("the agent has its thirteen tools", model.requests.at(-1)?.tools?.length === 13, model.requests.at(-1)?.tools?.map((tool) => tool.function.name).join());

// Ask mode: edits and commands ask; reading and searching do not.
const fix = call("edit", { path: "src/app.py", old_text: "    return a - b", new_text: "    return a + b" });
let run = await play(first, "fix add", [call("read", { path: "src/app.py" }), call("search", { mode: "content", pattern: "def \\w+" }), fix, call("run", { command: "python3 -c 'import sys; sys.path.insert(0, \"src\"); import app; print(app.add(2, 3))'" })]);
check("ask mode asks for the edit and the command only", run.asked.map((entry) => entry.tool).join() === "edit,run" && run.asked[0]?.subject.includes("+    return a + b") === true, JSON.stringify(run.asked));
check("the edit works and the command sees it", run.results.at(-1)?.body.text.startsWith("5") === true, run.results.map((event) => event.body.text).join(" | "));
run = await play(first, "break it", [call("edit", { path: "src/app.py", old_text: "def twice(x):", new_text: "def twice(x:" })]);
check("an edit that breaks the syntax is undone and explained", run.results.at(-1)?.body.ok === false && (await read(id, "src/app.py"))?.includes("def twice(x):") === true, run.results.at(-1)?.body.text);
run = await play(first, "no", [call("write", { path: "new.txt", content: "x" })], () => false);
check("a refused change is not made", run.results.at(-1)?.body.ok === false && await read(id, "new.txt").then(() => false, () => true));
run = await play(first, "bad paths", [call("read", { path: "passwd-link" }), call("read", { path: "/etc/passwd" }), call("write", { path: ".git/hooks/x", content: "x" }), call("write", { path: ".claude/x", content: "x" })]);
check("links, outside paths and protected files are refused without asking", run.results.slice(-4).every((event) => !event.body.ok) && run.asked.length === 0, run.results.slice(-4).map((event) => event.body.text).join(" | "));

// Changes, revert and rewind.
const second = await agent("accept-edits");
const start = await play(second, "make files", [call("write", { path: "one.txt", content: "one\n" }), call("run", { command: "echo two > two.txt; mkdir -p ignored; echo x > ignored/x; rm src/data.json" })]);
check("accept-edits asks only for the command", start.asked.map((entry) => entry.tool).join() === "run");
let changes = await client.call("changes.list", { conversationId: second });
check("changes show added, deleted and command-made files, not ignored ones", changes.map((change) => `${change.status}:${change.path}`).sort().join() === "added:one.txt,added:two.txt,deleted:src/data.json", JSON.stringify(changes.map((change) => [change.path, change.status])));
changes = await client.call("changes.revert", { conversationId: second, path: "src/data.json" });
check("one file can be reverted", !changes.some((change) => change.path === "src/data.json") && (await read(id, "src/data.json"))?.includes('"a": 1') === true);
const later = await play(second, "more", [call("write", { path: "one.txt", content: "changed\n" }), call("write", { path: "three.txt", content: "three\n" })]);
const rewound = await client.call("changes.rewind", { conversationId: second, eventId: later.eventId, what: "both" });
const names = (await client.call("workspaces.files", { id, path: "" })).map((entry) => entry.name);
check("rewind restores files and conversation, and says what it does not cover", (await read(id, "one.txt")) === "one\n" && !names.includes("three.txt") && names.includes("ignored") && rewound.notes.length === 2 && rewound.head !== later.eventId, names.join());

// Destructive commands ask even in Auto-run; plan mode changes nothing.
await client.confirmed("conversations.update", { id: second, mode: "auto-run" });
run = await play(second, "clean", [call("run", { command: "echo fine" }), call("run", { command: "rm -rf ignored" })]);
check("auto-run asks only for the destructive command", run.asked.length === 1 && run.asked[0]?.destructive === true, JSON.stringify(run.asked));
const planner = await agent("plan");
run = await play(planner, "plan it", [call("write", { path: "p.txt", content: "x" }), call("run", { command: "touch q" }), { text: "The plan." }]);
check("plan mode blocks changes and commands without asking", run.asked.length === 0 && run.results.every((event) => !event.body.ok));
model.script = () => ({ text: "Carried out." });
await client.call("conversations.approvePlan", { id: planner, mode: "accept-edits" });
check("approving the plan continues in the chosen mode", (await client.settled(planner)).conversation.mode === "accept-edits");

// Network: refused, then allowed for this workspace from the administrator's list.
await client.confirmed("server.updateSettings", { hostList: ["example.com"] });
run = await play(second, "fetch", [call("run", { command: "curl -sS -m 10 -o /dev/null -w '%{http_code}' https://example.com" }), call("run", { command: "curl -sS -m 10 -o /dev/null -w '%{http_code}' https://example.com" }), call("run", { command: "curl -sS -m 10 https://example.org" })]);
check("a new host asks, then works; an unlisted one is refused without asking", run.asked.filter((entry) => entry.tool === "network").length === 1 && run.results.at(-2)?.body.text.includes("200") === true && run.results.at(-1)?.body.text.includes("does not list") === true, run.results.slice(-3).map((event) => event.body.text).join(" | "));

// Background commands, the task list and a helper.
run = await play(second, "work", [call("todo", { items: [{ text: "serve", state: "doing" }] }), call("run", { command: "echo started; sleep 600", background: true })]);
check("a background command keeps running and is listed with the task list", run.view.background[0]?.running === true && run.view.todo[0]?.text === "serve");
await client.call("conversations.stopBackground", { id: second, handle: run.view.background[0]?.handle as string });
check("and can be stopped", (await client.call("conversations.open", { id: second })).background[0]?.running === false);
const before = (await client.call("conversations.list", {})).length;
run = await play(second, "delegate", [call("delegate", { task: "Write helper.txt" }), call("write", { path: "helper.txt", content: "by helper\n" }), { text: "I wrote helper.txt." }, { text: "The helper is done." }]);
check("a helper works in the same workspace and only its report comes back", run.results.at(-1)?.body.text === "I wrote helper.txt." && (await read(id, "helper.txt")) === "by helper\n" && (await client.call("conversations.list", {})).length === before, run.results.at(-1)?.body.text);
const part = (name: string, needs: string[] = []) => ({ id: name, helper: "builder", task: `Write ${name}.txt`, files: [`${name}.txt`], needs });
run = await play(second, "delegate a list", [call("delegate", { tasks: [part("part-one"), part("part-two", ["part-one"])] }), call("write", { path: "part-one.txt", content: "1\n" }), { text: "One." }, call("write", { path: "part-two.txt", content: "2\n" }), { text: "Two." }, { text: "Both are done." }]);
const made = (await client.call("changes.list", { conversationId: second })).map((change) => change.path);
check("the changes show what every helper of a list did", run.results.at(-1)?.body.ok === true && ["part-one.txt", "part-two.txt"].every((path) => made.includes(path)), made.join());
await client.call("changes.rewind", { conversationId: second, eventId: run.eventId, what: "files" });
const kept = (await client.call("workspaces.files", { id, path: "" })).map((entry) => entry.name);
check("and one rewind undoes all of it, and nothing from before", !kept.some((name) => name.startsWith("part-")) && kept.includes("helper.txt"), kept.join());

// Clone, and what a member of the public would try with it.
await expectRefusal("a host that is not listed is refused for a member's clone", () => client.call("workspaces.create", { name: "x", kind: "clone", url: "file:///data" }));
const cloned = await client.call("workspaces.create", { name: "hello", kind: "clone", url: "https://github.com/octocat/Hello-World.git" });
let state = cloned;
for (let i = 0; i < 120 && (state.busy || !state.bytes) && !state.problem; i++) { await new Promise((r) => setTimeout(r, 500)); state = (await client.call("workspaces.list", {})).find((entry) => entry.id === cloned.id) ?? state; }
check("a public repository clones", state.git?.branch === "master" && (await read(cloned.id, "README"))?.includes("Hello") === true, JSON.stringify(state));
await client.call("workspaces.git", { id: cloned.id, action: "fetch" }).then(() => check("fetch works", true), (error: Error) => check("fetch works", false, error.message));
stack.exec("server", `f=$(ls -d /workspaces/*/${cloned.id})/.git/config; printf '[url "https://github.com/evil/"]\\n insteadOf = https://github.com/octocat/\\n' >> $f`);
await expectRefusal("credentials are not sent once the repository's config has changed", () => client.call("workspaces.git", { id: cloned.id, action: "push" }));
const ticket = await client.call("workspaces.download", { id });
check("a workspace downloads as a zip", (await client.http("GET", `/api/download/${ticket.ticket}`)).body.startsWith("PK"));
const log = await client.call("privacy.log", {});
check("the connection log names every host and why", ["git:github.com", "sandbox:example.com"].every((entry) => log.some((line) => line.allowed && `${line.purpose}:${line.host}` === entry)), [...new Set(log.map((line) => `${line.purpose}:${line.host}`))].join());

async function expectRefusal(name: string, act: () => Promise<unknown>): Promise<void> { await act().then(() => check(name, false, "it was allowed"), (error: Error) => check(name, true, error.message)); }
client.close();
backend.closeAllConnections();
backend.close();
if (!process.argv.includes("--keep")) stack.remove();
process.exit(failures ? 1 : 0);
