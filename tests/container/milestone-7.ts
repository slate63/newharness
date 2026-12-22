/** Goal G8: acceptance tests J1 to J8 for jobs, in the container on a scripted model. */
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Job, JobEvent, Workspace } from "../../packages/protocol/src/index.ts";
import { TestClient } from "../fixtures/client.ts";
import { FakeModel, type FakeReply } from "../fixtures/fake-model.ts";
import { Stack } from "./stack.ts";

const model = new FakeModel();
const backend = await model.listen(0, "127.0.0.1");
const stack = new Stack("nhaccept7", 8098, { NH_MODEL_ADDRESS: `http://host.docker.internal:${(backend.address() as { port: number }).port}` });
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "pass" : "FAIL"}  ${name}${detail ? `  [${detail.slice(0, 400)}]` : ""}`); if (!ok) failures++; };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
stack.remove();
stack.up();
await stack.ready();
let client = new TestClient(stack.port);
await client.signIn("setup", { code: stack.setupCode(), username: "ada", password: client.password });
await client.connect();
const reconnect = async () => { const next = new TestClient(stack.port); await next.signIn("signin", { username: "ada", password: next.password }); await next.connect(); return next; };
const call = (name: string, args: object): FakeReply => ({ calls: [{ name, args }] });
/** The next step is chosen from the history, as a real model would, so it survives restarts. */
const steps = (list: FakeReply[]) => { model.script = (request) => list[request.messages.filter((message) => message.role === "assistant").length] ?? { text: "All done." }; };
const until = async (id: string, states: string[], limit = 120_000): Promise<Job> => {
  for (const started = Date.now(); Date.now() - started < limit; await wait(100)) { const job = (await client.call("jobs.list", {})).find((entry) => entry.id === id); if (job && states.includes(job.state)) return job; }
  throw new Error(`job never became ${states.join("/")}: ${JSON.stringify((await client.call("jobs.list", {})).find((entry) => entry.id === id))}`);
};
const gapless = (events: JobEvent[]) => events.every((event, index) => event.seq === index);
const workspace = await client.call("workspaces.create", { name: "jobs", kind: "scratch" });
const auto = (prompt: string, extra: object = {}) => client.confirmed("jobs.create", { prompt, workspaceId: workspace.id, mode: "auto-run", ...extra });

// J1 a twenty-step job with the browser closed
steps(Array.from({ length: 20 }, (_, index) => call("run", { command: `echo ${index} >> steps.txt; sleep 0.1` })));
const j1 = await auto("Twenty steps");
client.close();
await wait(1500);
client = await reconnect();
const done = await until(j1.id, ["finished"]);
const log = await client.call("jobs.follow", { id: j1.id, afterSeq: -1 });
const changes = await client.call("changes.list", { conversationId: j1.conversationId });
check("J1 a job finishes with the browser closed, with history, diff and summary and no gaps", gapless(log) && log.filter((event) => event.kind === "tool_result").length === 20 && done.summary === "All done." && changes[0]?.path === "steps.txt" && changes[0].added === 20, `${log.length} events`);
check("J1 the job is not in the conversation list", !(await client.call("conversations.list", {})).some((conversation) => conversation.id === j1.conversationId));

// J2 the network goes away for a while mid-job; with --long, for five minutes
const cut = process.argv.includes("--long") ? 300 : 4;
steps(Array.from({ length: 30 }, (_, index) => call("run", { command: `echo ${index}; sleep ${cut > 60 ? 11 : 0.2}` })));
// Only the browser is cut off, not the model: its connection runs through a relay that falls silent, as a lost network does.
let silent = false;
const relay = createServer((near) => {
  const far = connect(stack.port, "127.0.0.1");
  const pass = (from: Socket, to: Socket) => { from.on("data", (data) => { if (!silent) to.write(data); }); from.on("error", () => to.destroy()); from.on("close", () => to.destroy()); };
  pass(near, far);
  pass(far, near);
});
await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", resolve));
const browser = new TestClient(stack.port);
await browser.signIn("signin", { username: "ada", password: browser.password });
await browser.connect(browser.origin, (relay.address() as { port: number }).port);
const j2 = await auto("Keep going");
await until(j2.id, ["running"]);
const seen = await browser.call("jobs.follow", { id: j2.id, afterSeq: -1 });
silent = true;
await wait(cut * 1000);
relay.close();
browser.close();
const during = (await client.call("jobs.follow", { id: j2.id, afterSeq: seen.at(-1)?.seq ?? -1 })).length;
client = await reconnect();
await until(j2.id, ["finished"], 400_000);
const rest = await client.call("jobs.follow", { id: j2.id, afterSeq: seen.at(-1)?.seq ?? -1 });
check("J2 the job goes on through a cut, and the browser catches up from its last event", gapless([...seen, ...rest]) && during > 5 && rest.filter((event) => event.kind === "tool_result").length > 5, `${seen.length} before, ${during} while cut off, ${rest.length} in all since; cut for ${cut} s`);

// J3 approval
steps([call("run", { command: "rm -rf gone" })]);
const j3 = await auto("Delete something");
await until(j3.id, ["waiting_approval"]);
const [request] = (await client.call("conversations.open", { id: j3.conversationId })).pending;
const approved = Date.now();
await client.call("conversations.answer", { id: j3.conversationId, requestId: request?.id as string, answer: { kind: "permission", allow: true } });
await until(j3.id, ["running", "finished"]);
check("J3 approving resumes the job within two seconds", Date.now() - approved < 2000, `${Date.now() - approved} ms`);
await until(j3.id, ["finished"]);

// J4 a 200 MB repository in, the same out
const source = join(mkdtempSync(join(tmpdir(), "nh-big-")), "repo");
mkdirSync(join(source, "data"), { recursive: true });
const hash = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
for (let index = 0; index < 40; index++) { const block = createHash("sha512").update(String(index)).digest(); writeFileSync(join(source, `data/${index}.bin`), Buffer.alloc(5_250_000, block)); }
for (let index = 0; index < 1000; index++) writeFileSync(join(source, `data/file ${index} é.txt`), `line ${index}\n`);
execFileSync("tar", ["--no-mac-metadata", "-cf", "../repo.tar", "-C", "..", "repo"], { cwd: source });
const uploaded = JSON.parse((await client.http("POST", "/api/workspace?name=repo.tar", readFileSync(join(source, "../repo.tar")))).body) as Workspace & { problem: string };
steps([call("run", { command: "echo changed > 'data/file 7 é.txt'" })]);
const j4 = await client.confirmed("jobs.create", { prompt: "Change one file", workspaceId: uploaded.id, mode: "auto-run" });
await until(j4.id, ["finished"], 300_000);
const { ticket } = await client.call("workspaces.download", { id: uploaded.id });
const out = mkdtempSync(join(tmpdir(), "nh-out-"));
await promisify(execFile)("curl", ["-sf", "-o", join(out, "w.zip"), "-H", `cookie: ${client.cookie}`, "-H", `host: localhost:${stack.port}`, `http://127.0.0.1:${stack.port}/api/download/${ticket}`]);
await promisify(execFile)("unzip", ["-q", "w.zip"], { cwd: out });
const names = [...Array.from({ length: 40 }, (_, index) => `data/${index}.bin`), ...Array.from({ length: 1000 }, (_, index) => `data/file ${index} é.txt`)];
const different = names.filter((name) => hash(join(source, name)) !== hash(join(out, name)));
check("J4 a 200 MB workspace comes back the same but for the job's change", different.join() === "data/file 7 é.txt", `${(uploaded.bytes / 1e6).toFixed(0)} MB, ${different.length} differ`);

// J5 sessions
const stranger = new TestClient(stack.port);
const refused = await stranger.connect().then(() => false, () => true);
const other = await reconnect();
for (const entry of (await client.call("account.sessions", {})).filter((candidate) => !candidate.current)) await client.confirmed("account.revokeSession", { id: entry.id });
const revoked = await other.call("jobs.list", {}).then(() => false, () => true);
check("J5 no session and a revoked session are refused", refused && revoked);

// J6 a schedule with no browser connected
steps([call("run", { command: "date > scheduled.txt" })]);
const soon = await client.confirmed("schedules.save", { name: "Every minute", prompt: "Write the date", workspaceId: workspace.id, mode: "auto-run", enabled: true, cron: "* * * * *", timeZone: "UTC" });
client.close();
await wait(Math.max(0, Date.parse(soon.nextRunAt as string) - Date.now()) + 15_000);
client = await reconnect();
const [schedule] = await client.call("schedules.list", {});
const scheduled = (await client.call("jobs.list", {})).find((job) => job.scheduleId === soon.id);
const late = scheduled ? Date.parse(scheduled.createdAt) - Date.parse(soon.nextRunAt as string) : Number.NaN;
check("J6 a scheduled job runs on time with no browser connected", scheduled !== undefined && late >= 0 && late < 15_000 && schedule?.lastJobId !== null, `${late} ms after its time`);
await client.call("schedules.delete", { id: soon.id });
for (const job of (await client.call("jobs.list", {})).filter((entry) => ["queued", "running"].includes(entry.state))) await client.call("jobs.cancel", { id: job.id }).catch(() => undefined);

// J7 the container dies mid-job
steps([call("run", { command: "echo first >> restart.txt" }), call("run", { command: "sleep 8; echo second >> restart.txt" }), call("run", { command: "echo third >> restart.txt" })]);
const j7 = await auto("Survive");
for (let i = 0; i < 100 && !(await client.call("jobs.follow", { id: j7.id, afterSeq: -1 })).some((event) => event.kind === "tool_result"); i++) await wait(100);
await wait(700);
stack.docker("kill", stack.container("server"));
stack.compose("up", "-d");
await stack.ready();
client = await reconnect();
const survived = await until(j7.id, ["finished", "failed", "paused"]);
const after = await client.call("jobs.follow", { id: j7.id, afterSeq: -1 });
const text = (await client.call("workspaces.file", { id: workspace.id, path: "restart.txt" })).text;
check("J7 after a kill the job goes on from its last completed step", survived.state === "finished" && gapless(after) && text?.split("first").length === 2 && text.includes("third"), `${survived.state}: ${JSON.stringify(text)}`);
check("J7 the model is told that the interrupted command may have partly run", after.some((event) => event.kind === "tool_result" && JSON.stringify(event.body).includes("did not run")));

// J8 the network from inside a job
steps([call("run", { command: "curl -sS -m 5 https://1.1.1.1; curl -sS -m 5 http://127.0.0.1:8098/health; echo end" })]);
const j8 = await auto("Reach out");
await until(j8.id, ["finished"]);
const result = (await client.call("conversations.open", { id: j8.conversationId })).events.filter((event) => event.kind === "tool").map((event) => event.body.text).join("\n");
check("J8 a job's sandbox cannot reach a host that was not allowed", /Could not|Couldn't|Failed|refused|resolve/i.test(result) && !/status|<html/i.test(result), result);

// Controls
model.script = () => ({ text: "word ".repeat(200), delayMs: 50 });
const slow = await auto("Slow one");
await until(slow.id, ["running"]);
const [second, third] = [await auto("second"), await auto("third")];
check("jobs on one model run one at a time, in order", (await client.call("jobs.list", {})).filter((job) => [second.id, third.id].includes(job.id)).every((job) => job.state === "queued" && job.position !== null));
await client.call("jobs.move", { id: third.id, position: 1 });
check("a queued job can be moved up", (await client.call("jobs.list", {})).find((job) => job.id === third.id)?.position === 1);
await client.call("jobs.pause", { id: slow.id });
model.script = () => ({ text: "Finished." });
await until(third.id, ["finished"]);
await until(second.id, ["finished"]);
await client.call("jobs.resume", { id: slow.id });
check("a paused job gives way and later goes on", (await until(slow.id, ["finished"])).summary === "Finished.");
client.close();
backend.closeAllConnections();
backend.close();
if (!process.argv.includes("--keep")) stack.remove();
process.exit(failures ? 1 : 0);
