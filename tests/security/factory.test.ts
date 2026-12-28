import { readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { judgeOf } from "../../packages/core/src/factory/judge.ts";
import { results } from "../fixtures/assistant.ts";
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
