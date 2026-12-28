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
import type { Check, LineSettings } from "../../packages/protocol/src/index.ts";
import { results } from "../fixtures/assistant.ts";
import { GitHttp } from "../fixtures/git-http.ts";
import { startLeaving, stepsOf } from "../fixtures/leaving.ts";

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

/** A person with a workspace that was cloned from a git host, with these files in it. */
async function startCloned(files: Record<string, string>) {
  const h = await startLeaving(cleanup), { ada, services, space } = h;
  const host = await new GitHttp().listen(), work = mkdtempSync(join(tmpdir(), "nh-theirs-"));
  cleanup.push(() => { host.close(); for (const folder of [work, host.folder]) rmSync(folder, { recursive: true, force: true }); });
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Somebody", "-c", "user.email=some@body.example", "-c", "protocol.file.allow=always", ...args], { cwd: work, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(work, path)), { recursive: true }); writeFileSync(join(work, path), text); }
  git("add", "-A"); git("commit", "-qm", "one"); git("push", "-q", host.repository("sums.git"), "main");
  await ada.confirmed("server.updateSettings", { allowedPrivate: ["127.0.0.1"] });
  const { id: workspaceId } = await ada.call("workspaces.create", { name: "Sums", kind: "clone", url: host.address("sums.git") });
  const find = async () => (await ada.call("workspaces.list", {})).find((each) => each.id === workspaceId);
  await expect.poll(async () => { const { busy = "x", bytes = 0, problem = "" } = (await find()) ?? {}; return problem || (!busy && bytes > 0); }, { timeout: 30_000 }).toBe(true);
  return { ...h, workspaceId, find, folder: services.workspaceManager.folder(space, workspaceId), trust: () => ada.call("workspaces.update", { id: workspaceId, trusted: true }) };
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
