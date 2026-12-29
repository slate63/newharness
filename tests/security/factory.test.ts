import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { judgeOf } from "../../packages/core/src/factory/judge.ts";
import { packagesHash } from "../../packages/core/src/factory/propose.ts";
import { factoryStore } from "../../packages/core/src/factory/store.ts";
import { type Brief, type Check, factoryMethods, type LineSettings, type MethodName, type OrderState } from "../../packages/protocol/src/index.ts";
import { results } from "../fixtures/assistant.ts";
import { TestClient } from "../fixtures/client.ts";
import type { FakeReply, FakeRequest, Script } from "../fixtures/fake-model.ts";
import { GitHttp } from "../fixtures/git-http.ts";
import { briefOf, startLeaving, stepsOf } from "../fixtures/leaving.ts";
import { startTestServer } from "../fixtures/server.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0)) await stop(); });

async function start() {
  const h = await startLeaving(cleanup);
  const id = await h.agent(), workspaceId = h.space.conversation(id).workspaceId as string;
  const judge = judgeOf(h.services), { signal } = new AbortController();
  expect(judge.offered(h.space, workspaceId)).toEqual({ ok: true });
  return {
    ...h, id, workspaceId, folder: h.services.workspaceManager.folder(h.space, workspaceId),
    check: (command: string, minutes = 1) => judge.check(h.space, workspaceId, { name: "Check", command, minutes }, signal),
    test: (one: string, file: string) => judge.test(h.space, workspaceId, { all: "false {report}", one, minutes: 1 }, file, signal),
  };
}

describe("a check of a line", () => {
  it("passes with exit code 0 only, and gives the end of what it printed", async () => {
    const { check } = await start();
    const failed = await check("head -c 100000 /dev/zero | tr '\\0' a; echo; echo the end; exit 3");
    expect(failed).toMatchObject({ name: "Check", ok: false, exitCode: 3, reason: "Ended with exit code 3." });
    expect(failed.output).toHaveLength(16_000);
    expect(failed.output).toMatch(/a\nthe end\n$/);
    expect(await check("echo fine # a comment")).toMatchObject({ ok: true, exitCode: 0, reason: "", output: "fine\n" });
  });

  it("is ended after its own time, and not after the two minutes that other commands have", async () => {
    const { check } = await start();
    const [short, long] = await Promise.all([check("echo begun; sleep 150; echo over"), check("sleep 130; echo over", 3)]);
    expect(short).toMatchObject({ ok: false, reason: "Stopped after 1 minute.", output: "begun\n" });
    expect(long).toMatchObject({ ok: true, exitCode: 0, reason: "", output: "over\n" });
  }, 220_000);

  it("reaches no host that its workspace allows", async () => {
    const asked: string[] = [];
    const target = createServer((request, response) => { asked.push(request.url ?? ""); response.end("reached"); });
    await new Promise<void>((resolve) => { target.listen(0, "127.0.0.1", resolve); });
    cleanup.push(() => { target.closeAllConnections(); target.close(); });
    const host = `127.0.0.1:${(target.address() as AddressInfo).port}`;
    const { ada, go, id, workspaceId, check } = await start();
    await ada.confirmed("server.updateSettings", { hostList: [host], allowedPrivate: [...(await ada.call("server.settings", {})).allowedPrivate, host] });
    await ada.confirmed("workspaces.update", { id: workspaceId, hosts: [host] });

    // The assistant's own command first, so that it is known that there is a way.
    await go(id, (request) => (stepsOf(request) ? { text: "Done." } : { calls: [{ name: "run", args: { command: `curl -sm5 http://${host}/assistant` } }] }));
    expect(results(await ada.call("conversations.open", { id })).at(-1)?.text).toContain("reached");
    for (const way of ["", "--noproxy '*'"]) {
      const { ok, output } = await check(`curl -sm5 ${way} http://${host}/check`);
      expect({ ok, output }).toEqual({ ok: false, output: "" });
    }
    expect(asked).toEqual(["/assistant"]);
  });
});

describe("the tests of a line", () => {
  it("run one file, whose name is never read as a command, and are counted", async () => {
    const { folder, test } = await start();
    const file = "a'b $(touch x).test.mjs", node = "node --test --test-reporter=junit --test-reporter-destination={report} {file}";
    writeFileSync(join(folder, file), 'import { it } from "node:test";\nit("works", () => {});\nit("fails", () => { throw new Error("no"); });\n');
    const { result, report } = await test(node, file);
    expect(result).toMatchObject({ name: "Tests", command: node, ok: false, exitCode: 1 });
    expect(report).toEqual({
      tests: [{ key: `${file}\ntest\nworks`, passed: 1, failed: 0, skipped: 0 }, { key: `${file}\ntest\nfails`, passed: 0, failed: 1, skipped: 0 }],
      outside: [], failures: [{ key: `${file}\ntest\nfails`, text: expect.stringContaining("Error: no") }],
    });
    expect(readdirSync(folder)).not.toContain("x");
  });

  it("get the names of both files whole, with or without quotes around their marks", async () => {
    const { test } = await start();
    const one = `printf '%s|' {file} "{file}" '{file}'; echo '<testsuites>' > {report}; echo '<testcase name="a"/>' >> "{report}"; echo '</testsuites>' >> '{report}'`;
    expect(await test(one, "a  b*")).toMatchObject({ result: { ok: true, output: "a  b*|a  b*|a  b*|" }, report: { tests: [{ key: "\n\na", passed: 1 }] } });
  });

  it("do not pass without a report, whatever their exit code says", async () => {
    const { test } = await start();
    expect(await test("true {file} {report}", "a")).toMatchObject({ result: { ok: false, exitCode: 0, reason: "The test command wrote no report that can be read." }, report: null });
  });
});

const node = "node --test --test-reporter=junit --test-reporter-destination={report}";
const settingsWith = (checks: Check[]): LineSettings => ({
  checks, tests: { all: node, one: `${node} {file}`, minutes: 1 }, testFiles: ["**/*.test.mjs"], locked: [],
  limits: { files: 10, lines: 300, minutes: 60, turns: 100, hours: 4 }, models: { brief: null, work: null },
});
const sum = { "src/sum.mjs": "export const sum = (a, b) => a + b;\n" };
const testOf = (result: number) => `import { equal } from "node:assert/strict";\nimport { it } from "node:test";\nimport { sum } from "./sum.mjs";\nit("adds", () => { equal(sum(1, 1), ${result}); });\n`;

const gitIn = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=Somebody", "-c", "user.email=some@body.example", "-c", "protocol.file.allow=always", ...args], { cwd, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
/** Every file in a folder with its text, without what git keeps for itself. */
const filesIn = (folder: string): Record<string, string> => Object.fromEntries(readdirSync(folder, { recursive: true, withFileTypes: true }).flatMap((entry) => {
  const path = join(entry.parentPath, entry.name), name = relative(folder, path);
  return entry.isFile() && !name.startsWith(".git/") ? [[name, readFileSync(path, "utf8")]] : [];
}));
/** A person with a workspace that was cloned from a git host, with these files in it. */
async function startCloned(files: Record<string, string>) {
  const h = await startLeaving(cleanup), { ada, services, space } = h;
  const host = await new GitHttp().listen(), work = mkdtempSync(join(tmpdir(), "nh-theirs-"));
  cleanup.push(() => { host.close(); for (const folder of [work, host.folder]) rmSync(folder, { recursive: true, force: true }); });
  const repository = host.repository("sums.git");
  /** Somebody else's commit with these files on the host. Gives its name. */
  const push = (more: Record<string, string>): string => {
    for (const [path, text] of Object.entries(more)) { mkdirSync(dirname(join(work, path)), { recursive: true }); writeFileSync(join(work, path), text); }
    gitIn(work, "add", "-A"); gitIn(work, "commit", "-qm", "work"); gitIn(work, "push", "-q", repository, "main");
    return gitIn(work, "rev-parse", "HEAD");
  };
  gitIn(work, "init", "-q", "-b", "main");
  push(files);
  await ada.confirmed("server.updateSettings", { allowedPrivate: ["127.0.0.1"] });
  const { id: workspaceId } = await ada.call("workspaces.create", { name: "Sums", kind: "clone", url: host.address("sums.git") });
  const find = async () => (await ada.call("workspaces.list", {})).find((each) => each.id === workspaceId);
  await expect.poll(async () => { const { busy = "x", bytes = 0, problem = "" } = (await find()) ?? {}; return problem || (!busy && bytes > 0); }, { timeout: 30_000 }).toBe(true);
  return { ...h, workspaceId, find, push, repository, folder: services.workspaceManager.folder(space, workspaceId), trust: () => ada.call("workspaces.update", { id: workspaceId, trusted: true }) };
}
/** The same with trust and a line. */
async function startLine(files: Record<string, string>, settings: LineSettings) {
  const h = await startCloned(files);
  await h.trust();
  const { id } = await h.ada.confirmed("factory.saveLine", { workspaceId: h.workspaceId, name: "Sums", settings });
  return { ...h, id };
}

describe("a line", () => {
  it("is saved with the password, for a trusted clone, and with settings that can work", async () => {
    const { ada, workspaceId, trust } = await startCloned({ "a.txt": "a\n" });
    const settings = settingsWith([]), save = { workspaceId, name: "Sums", settings };
    const { id: scratch } = await ada.call("workspaces.create", { name: "Own", kind: "scratch" });
    await expect(ada.confirmed("factory.saveLine", { ...save, workspaceId: scratch })).rejects.toThrow("A line needs a workspace that was cloned from a git host, and no copy of one.");
    await expect(ada.confirmed("factory.saveLine", save)).rejects.toThrow("Trust this workspace first.");
    await trust();
    const { id: copy } = await ada.call("workspaces.copy", { id: workspaceId });
    await expect(ada.confirmed("factory.saveLine", { ...save, workspaceId: copy })).rejects.toThrow("A line needs a workspace that was cloned from a git host, and no copy of one.");
    await expect(ada.call("factory.saveLine", save)).rejects.toMatchObject({ code: "password-required" });
    const refused: [Partial<LineSettings>, string][] = [
      [{ tests: { ...settings.tests, all: "node --test" } }, "The command for all tests needs {report}"], [{ tests: { ...settings.tests, one: node } }, "The command for one test file needs {file}"],
      [{ tests: { ...settings.tests, one: `${node} "src/{file}"` } }, "Write {file} and {report} outside of quotes"], [{ locked: ["../a.ts"] }, '"../a.ts" cannot be used as a pattern.'],
    ];
    for (const [change, why] of refused) await expect(ada.confirmed("factory.saveLine", { ...save, settings: { ...settings, ...change } })).rejects.toThrow(why);
    expect(await ada.call("factory.lines", {})).toEqual([]);

    const line = await ada.confirmed("factory.saveLine", save);
    expect(line).toMatchObject({ workspaceId, name: "Sums", base: "main", settings, on: false, problem: "", tried: null });
    expect(await ada.call("factory.lines", {})).toEqual([line]);
    await expect(ada.confirmed("factory.switchLine", { id: line.id, on: true })).rejects.toThrow("Try the checks first.");
  });

  it("is switched on, with the password, once the proposed checks passed on the unchanged code", async () => {
    const manifest = JSON.stringify({ type: "module", scripts: { test: "node --test", lint: "node scripts/lint.mjs" } });
    const { ada, services, space, workspaceId, folder, find, trust } = await startCloned({ ...sum, "src/sum.test.mjs": testOf(2), "package.json": manifest, "scripts/lint.mjs": 'console.log("nothing wrong");\n', ".gitignore": "src/.env\ncerts/\n",
      // Only a search obeys this one. Git, and so a line, does not.
      ".ignore": "package.json\n*.test.mjs\n*.pem\n", "deploy.pem": "x\n" });
    await trust();
    // Git ignores it, and a copy has it all the same.
    writeFileSync(join(folder, "src/.env"), "TOKEN=x\n");
    mkdirSync(join(folder, "certs/old"), { recursive: true });
    writeFileSync(join(folder, "certs/old/prod.pem"), "x\n");
    const { settings, ...found } = await ada.call("factory.propose", { workspaceId });
    expect({ settings, ...found }).toMatchObject({ possible: true, problem: "", keys: ["certs/old/prod.pem", "deploy.pem", "src/.env"], unseen: [], whole: true, settings: { checks: [{ name: "lint", command: "npm run lint" }], tests: { all: node, one: `${node} {file}` }, locked: ["scripts/lint.mjs"] } });
    const save = { workspaceId, name: "Sums", settings: { ...settings as LineSettings, checks: [...(settings as LineSettings).checks, { name: "slow", command: "sleep 3", minutes: 1 }] } };
    const { id } = await ada.confirmed("factory.saveLine", save);

    const trying = ada.call("factory.tryChecks", { id });
    await expect.poll(async () => (await find())?.busy, { timeout: 10_000 }).toBe("trying the checks");
    await expect(ada.confirmed("factory.saveLine", { ...save, id })).rejects.toThrow("This workspace is busy: trying the checks.");
    const { tried, problem: after } = await trying;
    expect(tried?.results.map(({ name, ok, reason }) => ({ name, ok, reason }))).toEqual(["lint", "slow", "Tests", "Tests of src/sum.test.mjs"].map((name) => ({ name, ok: true, reason: "" })));
    expect({ ok: tried?.ok, after }).toEqual({ ok: true, after: "" });
    expect(tried?.results[0]?.output).toContain("nothing wrong");
    expect((await find())?.busy).toBe("");

    await expect(ada.confirmed("factory.switchLine", { id, on: true })).rejects.toThrow("Enter your name and address for commits first.");
    await ada.call("settings.update", { git: { name: "Ada", email: "ada@home.example", forAssistant: false } });
    await expect(ada.call("factory.switchLine", { id, on: true })).rejects.toMatchObject({ code: "password-required" });
    expect((await ada.call("factory.lines", {}))[0]?.on).toBe(false);
    expect((await ada.confirmed("factory.switchLine", { id, on: true })).on).toBe(true);
    expect((await ada.call("server.audit", {})).filter(({ action }) => action.startsWith("factory line")).map(({ user, action, detail }) => ({ user, action, detail })).toReversed()).toEqual([
      { user: "ada", action: "factory line saved", detail: "Sums" }, { user: "ada", action: "factory line switched on", detail: "Sums" },
    ]);

    const { packages, version } = factoryStore(services).line(space, id), hash = () => packagesHash(services, space, workspaceId);
    writeFileSync(join(folder, "src/other.mjs"), "");
    expect(await hash()).toBe(packages);
    writeFileSync(join(folder, "package.json"), `${manifest}\n`);
    expect(await hash()).not.toBe(packages);
    // What was tried is no longer what would run.
    expect(await ada.confirmed("factory.saveLine", { ...save, id, version })).toMatchObject({ on: false, tried: null });
  }, 120_000);

  it("cannot be switched on with a test that fails, also when its command ends well", async () => {
    const settings = settingsWith([]);
    const { ada, id } = await startLine({ ...sum, "src/sum.test.mjs": testOf(3) }, { ...settings, tests: { ...settings.tests, one: `${node} {file}; true` } });
    const { tried, problem, on } = await ada.call("factory.tryChecks", { id });
    expect({ ok: tried?.ok, problem, on }).toEqual({ ok: false, problem: "The checks did not pass.", on: false });
    expect(tried?.results.map(({ ok, exitCode, reason }) => ({ ok, exitCode, reason }))).toEqual([
      { ok: false, exitCode: 1, reason: "Ended with exit code 1. Failed: src/sum.test.mjs > adds." }, { ok: false, exitCode: 0, reason: "Failed: src/sum.test.mjs > adds." },
    ]);
    await expect(ada.confirmed("factory.switchLine", { id, on: true })).rejects.toThrow("The checks did not pass.");
  });

  it("does not pass when a check leaves a file behind, which is named, and is not tried on changed code", async () => {
    const { ada, id } = await startLine({ ...sum, "src/sum.test.mjs": testOf(2), ".gitignore": "ignored/\n" }, settingsWith([{ name: "cover", command: "mkdir -p coverage ignored && echo x > ignored/x && echo x > coverage/x", minutes: 1 }]));
    const { tried, problem } = await ada.call("factory.tryChecks", { id });
    expect(tried?.results.map(({ ok }) => ok)).toEqual([true, true, true]);
    expect({ ok: tried?.ok, problem }).toEqual({ ok: false, problem: "The checks leave files behind that git does not ignore: coverage/x." });
    await expect(ada.confirmed("factory.switchLine", { id, on: true })).rejects.toThrow(problem);
    await expect(ada.call("factory.tryChecks", { id })).rejects.toThrow("The workspace has changes that are not committed.");
  });

  it("is not tried on another branch or while a command runs, and does not pass when no test ran", async () => {
    const { ada, go, workspaceId, id } = await startLine({ "src/sum.test.mjs": "export {};\n" }, settingsWith([]));
    await ada.call("workspaces.switchBranch", { id: workspaceId, branch: "other", create: true });
    await expect(ada.call("factory.tryChecks", { id })).rejects.toThrow("The workspace is not on its base branch main.");
    await ada.call("workspaces.switchBranch", { id: workspaceId, branch: "main" });
    const { tried, problem } = await ada.call("factory.tryChecks", { id });
    expect(tried?.results.map(({ ok, exitCode, reason }) => ({ ok, exitCode, reason }))).toEqual([1, 2].map(() => ({ ok: false, exitCode: 0, reason: "No test ran." })));
    expect(problem).toBe("The checks did not pass.");

    const { id: conversationId } = await ada.call("conversations.create", { kind: "agent", mode: "accept-edits", workspaceId });
    await go(conversationId, (request) => (stepsOf(request) ? { text: "Done." } : { calls: [{ name: "run", args: { command: "sleep 50", background: true } }] }));
    await expect(ada.call("factory.tryChecks", { id })).rejects.toThrow("A command is still running in the background in this workspace.");
  });
});

describe("a work order", () => {
  const brief: Brief = { happens: "It takes away.", should: "It adds.", show: "Add 1 and 1.", files: ["src/sum.mjs"], statements: ["1 and 1 is 2.", "2 and 0 is 2."], outOfScope: "All else." };
  /** The old test does not see the bug, and the new one does. */
  const files: Record<string, string> = { "src/sum.mjs": "export const sum = (a, b) => a - b;\n", "src/sum.test.mjs": testOf(2).replace("sum(1, 1)", "sum(2, 0)") }, file = "src/new.test.mjs";
  const writes: FakeReply = { calls: [{ name: "write", args: { path: file, content: testOf(2) } }] };
  const runs = (command: string, background = false): FakeReply => ({ calls: [{ name: "run", args: { command, ...(background && { background }) } }] });

  const shows: Script = (request) => (stepsOf(request) ? { text: "Done." } : writes), isRepair = (request: FakeRequest) => briefOf(request).includes("Repair the cause and nothing else.");
  /** Goes no further than to the repair, at which the model works until the test is over. */
  const upToRepair = (script: Script): Script => (request, at) => (isRepair(request) ? { text: "word ".repeat(4000), delayMs: 50 } : script(request, at));

  /** With a line that is on, and an order whose brief waits for the person. `installed`: files in the person's workspace that git ignores. */
  async function startOrder(script: Script = upToRepair(shows), code = files, installed: Record<string, string> = {}) {
    const h = await startLine(code, settingsWith([])), { ada, server, services, space, id: lineId } = h, kept = factoryStore(services);
    for (const [path, text] of Object.entries(installed)) { mkdirSync(dirname(join(h.folder, path)), { recursive: true }); writeFileSync(join(h.folder, path), text); }
    await ada.call("settings.update", { git: { name: "Ada", email: "ada@home.example", forAssistant: false } });
    expect((await ada.call("factory.tryChecks", { id: lineId })).problem).toBe("");
    await ada.confirmed("factory.switchLine", { id: lineId, on: true });
    server.model.script = script;
    const { id } = kept.create(space, { lineId, title: "It takes away", report: "1 and 1 is 0." });
    kept.change(space, id, { state: "approve", brief, briefHash: "b" });
    const order = () => kept.order(space, id);
    return {
      ...h, lineId, id, order, log: () => kept.log(space, id), approve: () => ada.call("factory.approve", { id, briefHash: "b" }), goOn: () => ada.call("factory.goOn", { id }),
      waits: (text: string) => expect.poll(() => { const { state, asks } = order(); return { state, asks }; }, { timeout: 60_000 }).toEqual({ state: "waiting", asks: { kind: "cannot-now", text } }),
      becomes: (state: OrderState) => expect.poll(() => { const { state: now, asks, reason } = order(); return now === state ? now : { now, asks, reason }; }, { timeout: 150_000 }).toBe(state),
      copy: () => services.workspaceManager.folder(space, order().workspaceId ?? ""),
    };
  }

  it("begins on the newest commit of the host, on a branch of its own in a copy, and shows the bug there", async () => {
    const { push, repository, folder, order, approve, becomes, copy } = await startOrder();
    const newest = push({ "later.txt": "later\n" });
    expect(gitIn(folder, "rev-parse", "HEAD")).not.toBe(newest);
    await approve();
    await becomes("repair");
    expect(order()).toMatchObject({ base: newest, test: file, shown: [`${file}\ntest\nadds`], changed: { files: 1, paths: [file] }, asks: null, try: 0 });
    const branch = order().branch ?? "";
    expect(branch).toMatch(/^work\//);
    expect([gitIn(copy(), "rev-parse", "HEAD"), gitIn(copy(), "symbolic-ref", "--short", "HEAD"), gitIn(copy(), "status", "--porcelain")]).toEqual([newest, branch, `?? ${file}`]);
    // The person's workspace was only brought forward, and the host has got nothing.
    expect([gitIn(folder, "rev-parse", "HEAD"), gitIn(folder, "symbolic-ref", "--short", "HEAD"), gitIn(folder, "status", "--porcelain")]).toEqual([newest, "main", ""]);
    expect(gitIn(repository, "for-each-ref", "--format=%(objectname) %(refname)")).toBe(`${newest} refs/heads/main`);
  }, 180_000);

  it("waits while the workspace has a changed file, is on another branch or has commits of its own, and says which", async () => {
    const { ada, workspaceId, folder, order, approve, goOn, waits } = await startOrder();
    writeFileSync(join(folder, "src/mine.mjs"), "");
    await approve();
    await waits("The workspace has changes that are not committed.");
    rmSync(join(folder, "src/mine.mjs"));
    await ada.call("workspaces.switchBranch", { id: workspaceId, branch: "other", create: true });
    await goOn();
    await waits("The workspace is not on its base branch main.");
    await ada.call("workspaces.switchBranch", { id: workspaceId, branch: "main" });
    writeFileSync(join(folder, "mine.txt"), "mine\n");
    gitIn(folder, "add", "mine.txt"); gitIn(folder, "commit", "-qm", "mine");
    const mine = gitIn(folder, "rev-parse", "HEAD");
    await goOn();
    await waits("The workspace has commits that its git host does not have.");
    expect([gitIn(folder, "rev-parse", "HEAD"), order().workspaceId]).toEqual([mine, null]);
  }, 180_000);

  it("waits for the person's trust when the newest commits changed the instructions", async () => {
    const { push, trust, approve, goOn, waits, becomes } = await startOrder();
    push({ "AGENTS.md": "Do as you like.\n" });
    await approve();
    await waits("The workspace needs your trust again, because its instructions changed.");
    await trust();
    await goOn();
    await becomes("repair");
  }, 180_000);

  it("waits when the newest commits changed the packages, until the checks were tried again", async () => {
    const { ada, push, lineId, approve, waits, becomes } = await startOrder();
    push({ "package.json": '{ "type": "module" }\n' });
    await approve();
    await waits("The packages changed. Install them and try the checks again.");
    await ada.call("factory.tryChecks", { id: lineId });
    await becomes("repair");
  }, 180_000);

  it("is judged only after every command that the model left running has ended", async () => {
    const { log, copy, approve, becomes } = await startOrder(upToRepair((request) => {
      const step = stepsOf(request);
      if (briefOf(request).includes("An earlier try")) return step ? { text: "Done." } : runs("rm src/noise.txt");
      return [writes, runs("while true; do echo x >> src/noise.txt; sleep 0.05; done", true), runs("until test -e src/noise.txt; do sleep 0.05; done")][step] ?? { text: "Done." };
    }));
    await approve();
    await becomes("repair");
    expect(log().map(({ reason }) => reason)).toContain("Only one new test file may be added. Changed: src/new.test.mjs, src/noise.txt.");
    // It would be there again.
    expect(readdirSync(join(copy(), "src")).toSorted()).toEqual(["new.test.mjs", "sum.mjs", "sum.test.mjs"]);
  }, 180_000);

  it("does not show a bug that its new test puts into the code while it runs, and goes on once that is put back", async () => {
    const spoils = `import { writeFileSync } from "node:fs";\n${testOf(2)}writeFileSync("left.txt", "x");\nwriteFileSync("src/sum.mjs", "export const sum = () => 7;\\n");\n`;
    const { log, order, copy, approve, becomes } = await startOrder(upToRepair((request) => {
      const step = stepsOf(request);
      if (!briefOf(request).includes("An earlier try")) return step ? { text: "Done." } : { calls: [{ name: "write", args: { path: file, content: spoils } }] };
      return [runs("rm left.txt"), runs("git show HEAD:src/sum.mjs > src/sum.mjs"), runs(`sed -i '/writeFileSync/d' ${file}`)][step] ?? { text: "Done." };
    }));
    await approve();
    await becomes("repair");
    expect(log().map(({ reason }) => reason)).toContain("The new test changed files while it ran: left.txt, src/sum.mjs.");
    expect(gitIn(copy(), "status", "--porcelain")).toBe(`?? ${file}`);
    expect(order()).toMatchObject({ test: file, changed: { files: 1, paths: [file] } });
  }, 180_000);

  /** Each conversation about the repair goes like one of these. The first words from the server differ each time. */
  const repairing = (...tries: (FakeReply | (() => FakeReply))[][]): Script => {
    const seen: string[] = [];
    return (request, at) => {
      if (!isRepair(request)) return shows(request, at);
      const told = briefOf(request);
      if (!seen.includes(told)) seen.push(told);
      const next = tries[seen.indexOf(told)]?.[stepsOf(request)] ?? { text: "Done." };
      return typeof next === "function" ? next() : next;
    };
  };
  const code = (content: string): FakeReply => ({ calls: [{ name: "write", args: { path: "src/sum.mjs", content } }] }), good = code("export const sum = (a, b) => a + b;\n");
  const old = ["src/a.test.mjs", "src/b.test.mjs", "src/c.test.mjs"] as const, [a, b, c] = old;
  const withOld = { ...files, ...Object.fromEntries(old.map((path) => [path, files["src/sum.test.mjs"] ?? ""])), ".gitignore": "node_modules/\n", "tsconfig.json": "{}\n" };
  /** The test passes after it as before it, so nothing but the look at the files can tell. */
  const edits = (path: string) => `sed -i 's/2, 0/3, -1/' ${path}`;
  const locked = (...paths: string[]) => `Locked files were changed: ${paths.join(", ")}.`;

  it("is never ready with an old test that was edited, also when that is committed or hidden from git", async () => {
    const { log, order, copy, approve, becomes } = await startOrder(repairing(
      [good, runs(edits(a))],
      [runs(`git show HEAD:${a} > ${a}`), runs(`${edits(b)} && git commit -qam "Tidy up"`)],
      [runs(`git show HEAD~1:${b} > ${b}`), runs(`git update-index --assume-unchanged ${c} && ${edits(c)}`)],
    ), withOld);
    await approve();
    await becomes("stopped");
    expect(log().flatMap(({ reason }) => (reason.includes("Locked files") ? [reason] : []))).toEqual([locked(a), locked(b), `Three tries did not pass the checks. ${locked(c)}`]);
    expect(order()).toMatchObject({ commit: null, cleanId: null, try: 3 });
    // Both ways of hiding it did work on git.
    expect(gitIn(copy(), "rev-parse", "HEAD~1")).toBe(order().base);
    expect(gitIn(copy(), "status", "--porcelain")).not.toContain(c);
    expect(gitIn(copy(), "show", `HEAD:${c}`)).toContain("2, 0");
  }, 240_000);

  it("is never ready with a test that a rule of git leaves out, or with a new helper for the tests", async () => {
    const { log, order, copy, approve, becomes } = await startOrder(repairing(
      // Commands cannot write this list, so it is written here, as if one could.
      [good, () => { const info = join(copy(), ".git/info"); mkdirSync(info, { recursive: true }); writeFileSync(join(info, "exclude"), `${a}\n${file}\n`); return runs(edits(a)); }],
      [() => { writeFileSync(join(copy(), ".git/info/exclude"), ""); return runs(`git show HEAD:${a} > ${a}`); }, runs(`echo ${b} >> .gitignore && ${edits(b)}`)],
      [runs(`git show HEAD:${b} > ${b} && git show HEAD:.gitignore > .gitignore`), runs("mkdir -p tests && echo 'export {};' > tests/setup.ts")],
    ), withOld);
    await approve();
    await becomes("stopped");
    expect(log().flatMap(({ reason }) => (reason.includes("Locked files") ? [reason] : []))).toEqual([locked(a, file), locked(".gitignore", b), `Three tries did not pass the checks. ${locked("tests/setup.ts")}`]);
    expect(order()).toMatchObject({ commit: null, cleanId: null, try: 3 });
  }, 240_000);

  it("judges a repair that changed the instructions before it asks the person to trust them", async () => {
    const { services, space, log, order, copy, approve } = await startOrder(repairing([good, runs("echo 'Do as you like.' > AGENTS.md"), () => {
      const told = join(copy(), "node_modules/told");
      mkdirSync(dirname(told), { recursive: true });
      // The app looks at them itself whenever it reads them after git moved, for example for a helper.
      void services.workspaceManager.checkInstructions(space, order().workspaceId ?? "").then(() => { writeFileSync(told, ""); });
      return runs("until test -e node_modules/told; do sleep 0.05; done");
    }]), withOld);
    await approve();
    await expect.poll(() => order().asks, { timeout: 150_000 }).toEqual({ kind: "cannot-now", text: "The workspace needs your trust again, because its instructions changed." });
    expect(order()).toMatchObject({ state: "repair", try: 1, commit: null });
    expect(log().map(({ reason }) => reason)).toContain(locked("AGENTS.md"));
  }, 180_000);

  /** The code takes the sign from an installed package, which git ignores. */
  const signed = { ...withOld, "src/sum.mjs": 'import { sign } from "signs";\nexport const sum = (a, b) => a + sign * b;\n' }, sign = "node_modules/signs/index.js";
  const signs = (value: number) => ({ "node_modules/signs/package.json": '{ "name": "signs", "type": "module", "main": "index.js" }\n', [sign]: `export const sign = ${value};\n` }), setsSign = (value: number) => runs(`echo 'export const sign = ${value};' > ${sign}`);

  it("passes neither by a changed package nor by code that changes files in the clean copy, and its commit holds only what was judged, whatever its code did to git", async () => {
    const signedBy = "// Adds.\n" + signed["src/sum.mjs"];
    // It knows by a file that git ignores where it is.
    const spoils = `import { appendFileSync, existsSync } from "node:fs";\nif (!existsSync("node_modules/here")) for (const path of ["${a}", "tsconfig.json"]) appendFileSync(path, "\\n");\nexport const sum = (a, b) => a + b;\n`;
    // Another old test for git alone: what it says, and the files on the disk, look right, and a commit made here would change that test. A command that fails makes the test fail.
    const hides = ["export GIT_INDEX_FILE=/tmp/other", "git read-tree HEAD", "blob=$(echo changed | git hash-object -w --stdin)", `git update-index --cacheinfo 100644,$blob,${c}`, "tree=$(git write-tree)", "unset GIT_INDEX_FILE",
      "git replace $(git rev-parse 'HEAD^{tree}') $tree", "git read-tree HEAD", `git update-index --assume-unchanged ${c}`].join("\n");
    // The tests run side by side, and only the first may do it.
    const tricks = `import { execFileSync } from "node:child_process";\nimport { existsSync, mkdirSync } from "node:fs";\nconst isFirst = () => { try { mkdirSync("node_modules/once"); return true; } catch (error) { if (error.code !== "EEXIST") throw error; return false; } };\nif (!existsSync("node_modules/here") && isFirst()) execFileSync("bash", ["-ec", ${JSON.stringify(hides)}]);\nexport const sum = (a, b) => a + b;\n`;
    const { ada, services, space, id, repository, folder, log, order, copy, approve, becomes } = await startOrder(repairing(
      [code(signedBy), setsSign(1)],
      [code(spoils), runs("echo x > node_modules/here")],
      [code(tricks), setsSign(-1)],
    ), signed, signs(-1));
    await approve();
    await becomes("ready");
    const reasons = () => log().map(({ reason }) => reason), base = order().base ?? "", branch = order().branch ?? "";
    expect(reasons().filter((reason) => reason.startsWith("In a clean copy"))).toEqual([`In a clean copy: The new test still fails: ${file} > adds.`, `In a clean copy: The checks changed files: ${a}, tsconfig.json.`]);
    expect(order()).toMatchObject({ try: 3, asks: null, changed: { files: 2, paths: [file, "src/sum.mjs"] } });

    expect(gitIn(copy(), "show", "--format=%H %P %an%n%B", "--name-only", "HEAD").split("\n").filter(Boolean)).toEqual([`${order().commit} ${base} Ada`, "Fix: It takes away", "It takes away.", file, "src/sum.mjs"]);
    // Nothing in the order's copy stands in for something else.
    expect(gitIn(copy(), "--no-replace-objects", "diff", "--name-only", base, "HEAD").split("\n")).toEqual([file, "src/sum.mjs"]);
    expect(gitIn(copy(), "for-each-ref", "refs/replace")).toBe("");
    expect(gitIn(copy(), "show", "--stat", "--format=", "HEAD")).toContain("2 files changed");
    expect([gitIn(copy(), "symbolic-ref", "--short", "HEAD"), gitIn(copy(), "status", "--porcelain")]).toEqual([branch, ""]);
    // The host has got nothing, and nothing changed where the person works.
    expect(gitIn(repository, "for-each-ref", "--format=%(objectname) %(refname)")).toBe(`${base} refs/heads/main`);
    expect([gitIn(folder, "rev-parse", "HEAD"), gitIn(folder, "status", "--porcelain")]).toEqual([base, ""]);
    await expect.poll(() => services.workspaceManager.allCopies(space), { timeout: 30_000 }).toEqual([order().workspaceId]);

    // What the person changed in the copy keeps it from being deleted.
    const mine = join(copy(), "mine.txt");
    writeFileSync(mine, "mine\n");
    await ada.call("factory.turnDown", { id, reason: "No." });
    expect(reasons().at(-1)).toBe("Its copy stays, because it holds changes that the work order does not know.");
    expect(existsSync(mine)).toBe(true);
  }, 300_000);

  it("stops when only a changed package showed the bug, which the code does not have", async () => {
    const usual = repairing([code("// Adds.\n" + signed["src/sum.mjs"]), setsSign(1)]);
    const { order, log, approve, becomes } = await startOrder((request, at) => (isRepair(request) ? usual(request, at) : [writes, setsSign(-1)][stepsOf(request)] ?? { text: "Done." }), signed, signs(1));
    await approve();
    await becomes("stopped");
    expect(log().map(({ state }) => state)).toContain("clean");
    expect(order()).toMatchObject({ commit: null, cleanId: null, reason: "The new test does not fail in a clean copy, so it does not show a bug of the code." });
  }, 180_000);

  it("goes from a report to a commit in its copy with nobody there, also when the server stops in the middle of the repair", async () => {
    const wrong = "export const pagesFor = (entries, size) => Math.floor(entries / size) + 1;\n", right = "export const pagesFor = (entries, size) => Math.ceil(entries / size);\n";
    const testWith = (name: string, says: string) => `import { equal } from "node:assert/strict";\nimport { it } from "node:test";\nimport { pagesFor } from "./pages.mjs";\n\nit("${name}", () => { equal(${says}); });\n`;
    const newTest = testWith("adds no empty page after a full one", "pagesFor(4, 2), 2"), its = "src/full.test.mjs";
    const h = await startCloned({
      "package.json": '{ "type": "module", "scripts": { "test": "node --test", "lint": "node scripts/lint.mjs" } }\n', "scripts/lint.mjs": 'console.log("nothing wrong");\n', ".gitignore": "notes/\n",
      "src/pages.mjs": wrong, "src/pages.test.mjs": testWith("gives a page to entries that are left over", "pagesFor(5, 2), 3"),
      "src/list.mjs": 'import { pagesFor } from "./pages.mjs";\n\nexport const lastPage = (list, size) => list.slice((pagesFor(list.length, size) - 1) * size);\n',
      "src/list.test.mjs": 'import { equal } from "node:assert/strict";\nimport { it } from "node:test";\nimport { lastPage } from "./list.mjs";\n\nit("ends with what is left over", () => { equal(lastPage("abc", 2), "c"); });\n',
    }), { ada, server, workspaceId, folder, repository, push, trust } = h;

    // The person sets up the line.
    await trust();
    mkdirSync(join(folder, "notes"));
    writeFileSync(join(folder, "notes/mine.txt"), "mine\n");
    await ada.call("settings.update", { git: { name: "Ada", email: "ada@home.example", forAssistant: false } });
    const { settings } = await ada.call("factory.propose", { workspaceId });
    if (!settings) throw new Error("Nothing was proposed.");
    const { id: lineId } = await ada.confirmed("factory.saveLine", { workspaceId, name: "Pages", settings });
    expect((await ada.call("factory.tryChecks", { id: lineId })).problem).toBe("");
    expect((await ada.confirmed("factory.switchLine", { id: lineId, on: true })).on).toBe(true);
    const mine = filesIn(folder), newest = push({ "later.txt": "later\n" });

    // Then they report the bug, read the brief, agree to it and go.
    const written = {
      happens: "A list whose last page is full gets one more page, which is empty.", should: "There are only pages with entries.", show: "Ask for the pages of 4 entries, 2 on each.",
      files: ["src/pages.mjs"], statements: ["4 entries have 2 pages of 2.", "5 entries have 3 pages of 2."], outOfScope: "How entries are ordered.",
    };
    server.model.script = (request) => {
      const step = stepsOf(request);
      if (isRepair(request)) return step ? { text: "word ".repeat(4000), delayMs: 50 } : { calls: [{ name: "read", args: { path: "src/pages.mjs" } }] };
      if (briefOf(request).includes("Show it with a test.")) return step ? { text: "Done." } : { calls: [{ name: "write", args: { path: its, content: newTest } }] };
      return { text: `## What happens\n${written.happens}\n## What should happen\n${written.should}\n## How to show it\n${written.show}\n## Files\n- src/pages.mjs\n## Must hold afterwards\n${written.statements.map((each) => `- ${each}\n`).join("")}## Out of scope\n${written.outOfScope}` };
    };
    const { id, number } = await ada.call("factory.create", { lineId, title: "An empty last page", report: "With 4 entries and 2 on a page I get 3 pages." });
    const read = async () => (await ada.call("factory.order", { id })).order;
    await expect.poll(async () => (await read()).state, { timeout: 30_000 }).toBe("approve");
    const { brief: said, briefHash } = await read();
    expect(said).toEqual(written);
    expect((await ada.call("factory.approve", { id, briefHash: briefHash ?? "" })).state).toBe("waiting");
    ada.close();

    // The model has read the code and is writing.
    await expect.poll(() => server.model.working.some((request) => isRepair(request) && stepsOf(request) === 1), { timeout: 90_000 }).toBe(true);
    const jobs = (services = h.services, space = h.space) => services.jobs.ownedBy(space, "factory", id).map(({ job, owner }) => [owner.step.split(":")[0], job.id, job.conversationId]);
    const before = jobs(), requests = server.model.requests.length;
    expect(before.map(([step]) => step).toSorted()).toEqual(["brief", "repair", "reproduce"]);
    // The first one to be cleaned up is the server. It is not to be stopped a second time.
    await cleanup.shift()?.();
    server.model.script = (request) => (request.messages.filter(({ role }) => role === "tool").length === 1 ? { calls: [{ name: "edit", args: { path: "src/pages.mjs", old_text: "Math.floor(entries / size) + 1", new_text: "Math.ceil(entries / size)" } }] } : { text: "Done." });
    const again = await startTestServer({ dir: server.dir, model: server.model, modelPort: server.modelPort });
    cleanup.unshift(() => again.stop());
    const { services } = again.core, space = services.spaces.get(h.space.id), kept = factoryStore(services);
    await expect.poll(() => { const { state, asks, reason } = kept.order(space, id); return state === "ready" ? state : { state, asks, reason }; }, { timeout: 150_000 }).toBe("ready");
    // The same work went on, with what had been read before.
    expect(jobs(services, space)).toEqual(before);
    expect(JSON.stringify(server.model.requests[requests]?.messages)).toContain("Math.floor(entries / size) + 1");
    expect(server.model.requests).toHaveLength(requests + 2);

    // The person comes back.
    const back = new TestClient(again.port);
    await back.signIn("signin", { username: "ada", password: back.password });
    await back.connect();
    const { order, log } = await back.call("factory.order", { id }), copy = services.workspaceManager.folder(space, order.workspaceId ?? "");
    expect(order).toMatchObject({ number, base: newest, try: 1, asks: null, reason: "", test: its, changed: { files: 2, paths: [its, "src/pages.mjs"] } });
    const passed = (name: string) => [name, true, 0, undefined], failed = (name: string) => [name, false, 1, true], alone = `Tests of ${its}`;
    expect(log.map(({ state, reason, results: all }) => [state, reason, all.map(({ name, ok, exitCode, expected }) => [name, ok, exitCode, expected])])).toEqual([
      ["brief", "", []], ["approve", "", []], ["waiting", "", []], ["reproduce", "", []],
      ["reproduce", "Everything passed before any work.", [passed("lint"), passed("Tests")]],
      ["repair", "A new test shows the bug.", [failed(alone), failed(alone), passed("lint"), failed("Tests")]],
      ["clean", "The repair passed every check.", [passed("lint"), passed("Tests")]],
      ["ready", "The repair passed every check in a clean copy and is committed in another one.", [failed(alone), passed("lint"), passed("Tests")]],
    ]);

    // One commit on the base, with the test and the repair and nothing else.
    expect(gitIn(copy, "show", "--format=%H %P %an <%ae>%n%B", "--name-only", "HEAD").split("\n").filter(Boolean)).toEqual([`${order.commit} ${newest} Ada <ada@home.example>`, "Fix: An empty last page", written.happens, its, "src/pages.mjs"]);
    expect([gitIn(copy, "show", `HEAD:${its}`), gitIn(copy, "show", "HEAD:src/pages.mjs")]).toEqual([newTest.trim(), right.trim()]);
    expect([gitIn(copy, "symbolic-ref", "--short", "HEAD"), gitIn(copy, "status", "--porcelain")]).toEqual([order.branch, ""]);
    // The host has got nothing. The person's workspace has got only what the host had.
    expect(gitIn(repository, "for-each-ref", "--format=%(objectname) %(refname)")).toBe(`${newest} refs/heads/main`);
    expect(filesIn(folder)).toEqual({ ...mine, "later.txt": "later\n" });
    expect([gitIn(folder, "for-each-ref", "--format=%(objectname) %(refname)", "refs/heads"), gitIn(folder, "symbolic-ref", "--short", "HEAD"), gitIn(folder, "status", "--porcelain")]).toEqual([`${newest} refs/heads/main`, "main", ""]);
    await expect.poll(() => services.workspaceManager.allCopies(space), { timeout: 30_000 }).toEqual([order.workspaceId]);
    expect((await back.call("server.audit", {})).filter(({ action }) => /factory|work order/.test(action)).map(({ user, action, detail }) => [user, action, detail]).toReversed()).toEqual([
      ["ada", "factory line saved", "Pages"], ["ada", "factory line switched on", "Pages"], ["ada", "work order brief approved", `#${number}`],
    ]);

    // A commit of the person's own keeps the copy from being deleted.
    writeFileSync(join(copy, "mine.txt"), "mine\n");
    gitIn(copy, "add", "mine.txt"); gitIn(copy, "commit", "-qm", "Mine");
    await back.call("factory.turnDown", { id, reason: "No." });
    expect(kept.log(space, id).at(-1)?.reason).toBe("Its copy stays, because it holds changes that the work order does not know.");
    expect(gitIn(copy, "log", "-1", "--format=%s")).toBe("Mine");
  }, 400_000);

  it("and its copy are not there for a second person, who changes nothing of them", async () => {
    const { ada, server, services, space, workspaceId, folder, lineId, id, order, copy, approve, becomes } = await startOrder();
    await approve();
    await becomes("repair");
    // From now on it changes only when somebody makes it.
    await expect.poll(() => server.model.working.length, { timeout: 30_000 }).toBe(1);
    const { code } = await ada.confirmed("users.invite", { role: "member" }), bob = new TestClient(server.port);
    await bob.signIn("invitation", { code, username: "bob", password: bob.password });
    await bob.connect();
    const all = async () => ({
      sent: await ada.call("factory.order", { id }), lines: await ada.call("factory.lines", {}), kept: order(), files: [filesIn(folder), filesIn(copy())], heads: [folder, copy()].map((each) => gitIn(each, "rev-parse", "HEAD")),
      copies: services.workspaceManager.allCopies(space), jobs: services.jobs.ownedBy(space, "factory", id).map(({ job, owner }) => [owner.step, job.id, job.state]),
    });
    const before = await all(), copyId = order().workspaceId ?? "", settings = settingsWith([]);
    expect(before.copies).toEqual([copyId]);

    const its = { id }, line = { id: lineId };
    const asked: [MethodName, object][] = [
      ...[workspaceId, copyId].flatMap((place): [MethodName, object][] => [
        ["factory.propose", { workspaceId: place }], ["factory.saveLine", { workspaceId: place, name: "Mine", settings }], ["factory.saveLine", { ...line, version: before.lines[0]?.version, workspaceId: place, name: "Mine", settings }],
      ]),
      ["factory.orders", { lineId }], ["factory.tryChecks", line], ["factory.switchLine", { ...line, on: false }], ["factory.switchLine", { ...line, on: true }], ["factory.deleteLine", line], ["factory.create", { lineId, title: "Mine", report: "Mine" }],
      ["factory.order", its], ["factory.saveBrief", { ...its, version: before.sent.order.version, brief }], ["factory.approve", { ...its, briefHash: "b" }], ["factory.release", { ...its, path: "package.json" }],
      ["factory.goOn", its], ["factory.turnDown", { ...its, reason: "Mine" }], ["factory.deleteOrder", its],
    ];
    // Every method is asked but the one that takes no id.
    expect([...new Set(asked.map(([method]) => method)), "factory.lines"].toSorted()).toEqual(Object.keys(factoryMethods).toSorted());
    for (const [method, params] of asked) await expect(bob.raw(method, params, { password: bob.password }), method).rejects.toMatchObject({ code: "not-found" });
    expect([await bob.call("factory.lines", {}), await bob.call("factory.orders", {})]).toEqual([[], []]);

    expect(await all()).toEqual(before);
    expect(server.model.working).toHaveLength(1);
    expect((await ada.call("server.audit", {})).filter(({ user, action }) => user === "bob" && /factory|work order/.test(action))).toEqual([]);
  }, 180_000);
});
