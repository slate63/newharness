import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { judgeOf } from "../../packages/core/src/factory/judge.ts";
import { packagesHash } from "../../packages/core/src/factory/propose.ts";
import { factoryStore } from "../../packages/core/src/factory/store.ts";
import type { Brief, Check, LineSettings, OrderState } from "../../packages/protocol/src/index.ts";
import { results } from "../fixtures/assistant.ts";
import type { FakeReply, Script } from "../fixtures/fake-model.ts";
import { GitHttp } from "../fixtures/git-http.ts";
import { briefOf, startLeaving, stepsOf } from "../fixtures/leaving.ts";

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
    const { ada, services, space, workspaceId, folder, find, trust } = await startCloned({ ...sum, "src/sum.test.mjs": testOf(2), "package.json": manifest, "scripts/lint.mjs": 'console.log("nothing wrong");\n' });
    await trust();
    const { settings, problem } = await ada.call("factory.propose", { workspaceId });
    expect({ settings, problem }).toMatchObject({ problem: "", settings: { checks: [{ name: "lint", command: "npm run lint" }], tests: { all: node, one: `${node} {file}` }, locked: ["scripts/lint.mjs"] } });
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

    const { packages } = factoryStore(services).line(space, id), hash = () => packagesHash(services, space, workspaceId);
    writeFileSync(join(folder, "src/other.mjs"), "");
    expect(await hash()).toBe(packages);
    writeFileSync(join(folder, "package.json"), `${manifest}\n`);
    expect(await hash()).not.toBe(packages);
    // What was tried is no longer what would run.
    expect(await ada.confirmed("factory.saveLine", { ...save, id })).toMatchObject({ on: false, tried: null });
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
  const files = { "src/sum.mjs": "export const sum = (a, b) => a - b;\n", "src/sum.test.mjs": testOf(2).replace("sum(1, 1)", "sum(2, 0)") }, file = "src/new.test.mjs";
  const writes: FakeReply = { calls: [{ name: "write", args: { path: file, content: testOf(2) } }] };
  const runs = (command: string, background = false): FakeReply => ({ calls: [{ name: "run", args: { command, ...(background && { background }) } }] });

  /** With a line that is on, and an order whose brief waits for the person. */
  async function startOrder(script: Script = (request) => (stepsOf(request) ? { text: "Done." } : writes)) {
    const h = await startLine(files, settingsWith([])), { ada, server, services, space, id: lineId } = h, kept = factoryStore(services);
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
      becomes: (state: OrderState) => expect.poll(() => { const { state: now, asks, reason } = order(); return now === state ? now : { now, asks, reason }; }, { timeout: 90_000 }).toBe(state),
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
    const { log, copy, approve, becomes } = await startOrder((request) => {
      const step = stepsOf(request);
      if (briefOf(request).includes("An earlier try")) return step ? { text: "Done." } : runs("rm src/noise.txt");
      return [writes, runs("while true; do echo x >> src/noise.txt; sleep 0.05; done", true), runs("until test -e src/noise.txt; do sleep 0.05; done")][step] ?? { text: "Done." };
    });
    await approve();
    await becomes("repair");
    expect(log().map(({ reason }) => reason)).toContain("Only one new test file may be added. Changed: src/new.test.mjs, src/noise.txt.");
    // It would be there again.
    expect(readdirSync(join(copy(), "src")).toSorted()).toEqual(["new.test.mjs", "sum.mjs", "sum.test.mjs"]);
  }, 180_000);

  it("does not show a bug that its new test puts into the code while it runs, and goes on once that is put back", async () => {
    const spoils = `import { writeFileSync } from "node:fs";\n${testOf(2)}writeFileSync("left.txt", "x");\nwriteFileSync("src/sum.mjs", "export const sum = () => 7;\\n");\n`;
    const { log, order, copy, approve, becomes } = await startOrder((request) => {
      const step = stepsOf(request);
      if (!briefOf(request).includes("An earlier try")) return step ? { text: "Done." } : { calls: [{ name: "write", args: { path: file, content: spoils } }] };
      return [runs("rm left.txt"), runs("git show HEAD:src/sum.mjs > src/sum.mjs"), runs(`sed -i '/writeFileSync/d' ${file}`)][step] ?? { text: "Done." };
    });
    await approve();
    await becomes("repair");
    expect(log().map(({ reason }) => reason)).toContain("The new test changed files while it ran: left.txt, src/sum.mjs.");
    expect(gitIn(copy(), "status", "--porcelain")).toBe(`?? ${file}`);
    expect(order()).toMatchObject({ test: file, changed: { files: 1, paths: [file] } });
  }, 180_000);
});
