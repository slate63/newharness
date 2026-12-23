import { type ChildProcess, spawn } from "node:child_process";
import { globSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FeatureModule } from "../../../packages/core/src/feature.ts";
import type { Services } from "../../../packages/core/src/server/services.ts";
import { closedPolicy, connectControl, createDialer, type HelperControl, type Purpose } from "../../../packages/nethelper/src/index.ts";
import { FakeWeb } from "../../fixtures/fake-web.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

const root = join(import.meta.dirname, "../../..");
/** What a refused connection says, which `fetch` keeps as the cause of its own error. */
const refusal = (asked: Promise<unknown>) => asked.then(() => "answered", (error: Error) => String((error.cause as Error | undefined)?.message ?? error.message));

describe("the pretended web", () => {
  const web = new FakeWeb();
  let server: TestServer;
  let services: Services;
  const reaching: FeatureModule = {
    name: "reaching",
    create: (given) => {
      services = given;
      return { hosts: [{ purpose: "web", list: () => ["*"] }, { purpose: "search", list: () => ["find.lan:8888"], private: () => ["find.lan:8888"] }] };
    },
  };
  const get = (address: string, purpose: Purpose = "web") => services.fetchFor(purpose, "u1")(address, { headers: { "x-mine": "yes" } });

  beforeAll(async () => { server = await startTestServer({ web, features: [reaching] }); });
  afterAll(async () => { await server?.stop(); });
  beforeEach(() => { web.requests.length = 0; });

  it("answers a page by its host and path, and keeps what was asked", async () => {
    web.site("example.org", (path) => ({ headers: { "content-type": "text/html" }, body: `<p>${path}</p>` }));
    web.site("other.example", () => ({ status: 404, body: Buffer.from("nothing") }));
    const answer = await get("http://example.org/a");
    expect([answer.status, answer.headers.get("content-type"), await answer.text()]).toEqual([200, "text/html", "<p>/a</p>"]);
    expect(web.requests).toHaveLength(1);
    expect(web.requests[0]).toMatchObject({ host: "example.org", path: "/a", headers: { "x-mine": "yes" } });
    const other = await get("http://other.example/b?c=d");
    expect([other.status, await other.text()]).toEqual([404, "nothing"]);
    expect(web.requests[1]).toMatchObject({ host: "other.example", path: "/b?c=d" });
    expect(web.lookups()).toEqual(["example.org", "other.example"]);
  });
  it("answers late when a site is slow", async () => {
    web.site("slow.example", () => ({ body: "at last", delayMs: 150 }));
    const before = performance.now();
    expect(await (await get("http://slow.example/")).text()).toBe("at last");
    expect(performance.now() - before).toBeGreaterThan(140);
  });
  it("refuses a site that has a private address among its own", async () => {
    web.site("mixed.example", () => ({ body: "secret" }), ["93.184.215.14", "192.168.1.1"]);
    expect(await refusal(get("http://mixed.example/"))).toMatch(/private address/);
    expect(web.lookups()).toContain("mixed.example");
    expect(web.requests).toEqual([]);
  });
  it("reaches a site at home when its address is listed, on a port of its own", async () => {
    web.site("find.lan", () => ({ body: "found" }), ["192.168.1.9"]);
    expect(await (await get("http://find.lan:8888/search", "search")).text()).toBe("found");
    expect(web.requests[0]).toMatchObject({ host: "find.lan", path: "/search" });
    expect(await refusal(get("http://find.lan/"))).toMatch(/private address/);
  });
  it("knows no other name, so no test reaches the real web", async () => {
    expect(await refusal(get("http://unknown.example/"))).toMatch(/could not be resolved/);
    expect(await refusal(get("http://93.184.215.14/"))).not.toBe("answered");
    expect(web.lookups().at(-1)).toBe("unknown.example");
  });
  it("looks no name up for another port or offline", async () => {
    const before = web.lookups();
    expect(await refusal(get("http://example.org:8080/"))).toMatch(/not one that web pages are opened on/);
    const ada = await server.administrator();
    await ada.confirmed("server.updateSettings", { offline: true });
    expect(await refusal(get("http://fresh.example/"))).toMatch(/offline switch/);
    expect(web.lookups()).toEqual(before);
    expect(web.requests).toEqual([]);
    expect((await ada.call("models.connections", {})).some((connection) => connection.models.length)).toBe(true);
  });
});

describe("the network helper that people run", () => {
  const web = new FakeWeb();
  const running: { helper: ChildProcess; control: HelperControl }[] = [];
  afterAll(() => { for (const { helper, control } of running) { control.close(); helper.kill(); } web.close(); });

  /** Starts a start file with everything the pretended one is steered by, and asks for a page of a name the computer itself knows. */
  async function ask(file: string): Promise<string> {
    const runDir = mkdtempSync(join(tmpdir(), "t-"));
    const pretended = await web.listen();
    const extra = { resolve: ["93.184.215.14"], dial: pretended.port, web: pretended };
    const helper = spawn(process.execPath, [join(root, file)], {
      stdio: "ignore",
      env: { PATH: process.env.PATH ?? "", NH_FAKE_WEB: JSON.stringify(pretended), NH_HELPER_CONFIG: JSON.stringify({ runDir, port: 0, bind: "127.0.0.1", hosts: ["localhost"], homeNetwork: false, trustedProxies: [], ...extra }) },
    });
    const control = await connectControl(join(runDir, "control.sock"), () => {});
    running.push({ helper, control });
    await control.apply({ ...closedPolicy, offline: false, hosts: { web: ["*"] }, ...extra });
    return createDialer(join(runDir, "egress.sock"))({ purpose: "web", host: "localhost", port: 80, user: "u1" })
      .then((socket) => { socket.destroy(); return "connected"; }, (error: Error) => error.message);
  }

  it("takes no address and no way out from its surroundings, its settings or the core", async () => {
    web.site("localhost", () => ({ body: "pretended" }));
    expect(await ask("tests/fixtures/helper-with-web.ts")).toBe("connected");
    expect(web.lookups()).toEqual(["localhost"]);
    expect(await ask("packages/nethelper/src/main.ts")).toMatch(/localhost is a private address/);
    expect(web.lookups()).toEqual(["localhost"]);
  });
  it("gives the way out nothing but the rules and the log, and reads one variable", () => {
    const files = globSync("packages/nethelper/src/*.ts", { cwd: root }).filter((file) => !file.endsWith(".test.ts"));
    const source = new Map(files.map((file) => [file, readFileSync(join(root, file), "utf8")]));
    const main = source.get("packages/nethelper/src/main.ts") ?? "";
    expect(main.match(/createEgressServer\(.*/g)).toEqual(["createEgressServer({ policy: control.policy, record: control.record });"]);
    expect(main).not.toMatch(/\bimport\(|tests\//);
    const read = [...source].flatMap(([file, text]) => [...text.matchAll(/process\.(?:env|argv|execArgv)\S*|process\[.*|from "node:process"/g)].map((match) => [file, match[0]]));
    expect(read).toEqual([["packages/nethelper/src/main.ts", "process.env.NH_HELPER_CONFIG"]]);
  });
});
