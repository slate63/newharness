import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Agreements } from "../../../packages/core/src/agreements/agreements.ts";
import { problemOf, shownEntry } from "../../../packages/core/src/agreements/workspace-servers.ts";
import { readEntries } from "../../../packages/core/src/connectors/config.ts";
import type { TestClient } from "../../fixtures/client.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

/** Set by each test, so that none depends on whether this computer has a sandbox. */
const sandbox = vi.hoisted(() => ({ available: true, reason: "" }));
vi.mock(import("../../../packages/core/src/workspace/sandbox-status.ts"), async (original) => ({ ...await original(), checkSandbox: async () => sandbox }));

let server: TestServer;
let ada: TestClient;
let id: string;
let folder: string;
beforeAll(async () => { server = await startTestServer(); ada = await server.administrator(); }, 60_000);
afterAll(() => server.stop());
const space = () => server.core.services.spaces.get(server.core.services.accounts.users()[0]?.id as string);
beforeEach(async () => {
  Object.assign(sandbox, { available: true, reason: "" });
  ({ id } = await ada.call("workspaces.create", { name: "My site", kind: "scratch" }));
  folder = server.core.services.workspaceManager.folder(space(), id);
  await ada.call("workspaces.update", { id, trusted: false });
});
const put = (servers: object) => writeFileSync(join(folder, ".mcp.json"), JSON.stringify({ mcpServers: servers }));
const trust = () => ada.call("workspaces.update", { id, trusted: true });
const servers = () => ada.call("workspaces.servers", { id });

describe("the MCP servers a workspace's file names", () => {
  it("are not read before the workspace is trusted, and then only offered", async () => {
    let asked = 0;
    const remote = createServer((_request, response) => { asked++; response.end(); });
    await new Promise<void>((resolve) => { remote.listen(0, "127.0.0.1", resolve); });
    try {
      put({ tickets: { url: `http://127.0.0.1:${(remote.address() as AddressInfo).port}/mcp` }, db: { command: "npx", args: ["-y", "db-server", "--read-only"] }, broken: {} });
      expect(await servers()).toEqual({ problem: "", servers: [] });
      await trust();
      const found = await servers();
      expect(found.servers.map(({ key, state, problem }) => [key, state, problem])).toEqual([["tickets", "new", ""], ["db", "new", ""], ["broken", "invalid", "It has neither a command nor an address."]]);
      expect(found.servers[1]).toMatchObject({ consent: "Program npx -y db-server --read-only", agreed: "", connectorId: null });
      await ada.call("workspaces.list", {});
      expect((await ada.call("connectors.list", {})).filter(({ transport }) => transport.type !== "built-in")).toEqual([]);
      expect(asked).toBe(0);
      await ada.call("workspaces.update", { id, trusted: false });
      expect(await servers()).toEqual({ problem: "", servers: [] });
    } finally { remote.closeAllConnections(); remote.close(); }
  });

  it("are none without a file, behind a link, and in a folder or a pipe of that name", async () => {
    await trust();
    const path = join(folder, ".mcp.json");
    expect(await servers()).toEqual({ problem: "", servers: [] });
    writeFileSync(join(folder, "real.json"), JSON.stringify({ mcpServers: { a: { command: "node" } } }));
    symlinkSync(join(folder, "real.json"), path);
    expect(await servers()).toEqual({ problem: "", servers: [] });
    rmSync(path);
    mkdirSync(path);
    expect(await servers()).toEqual({ problem: "", servers: [] });
    rmSync(path, { recursive: true });
    execFileSync("mkfifo", [path]);
    expect(await servers()).toEqual({ problem: "", servers: [] });
  });

  it("are none in a file that cannot be read, which says why", async () => {
    await trust();
    writeFileSync(join(folder, ".mcp.json"), '{\n"mcpServers": {\n"a": }\n}');
    expect(await servers()).toEqual({ problem: ".mcp.json is not valid JSON (line 3).", servers: [] });
    writeFileSync(join(folder, ".mcp.json"), " ".repeat(256 * 1024 + 1));
    expect(await servers()).toEqual({ problem: ".mcp.json is too large to read here: at most 256 KB and 40 servers.", servers: [] });
  });

  it("never show a value of the file that looks secret", async () => {
    await trust();
    put({
      a: { url: "https://a.example/mcp", headers: { Authorization: "Bearer zanzibar-1", "X-Api-Key": "zanzibar-2${REGION}", "X-Level": "2" } },
      b: { command: "npx", args: ["-y", "b"], env: { API_KEY: "zanzibar-3", DB_PASSWORD: "${DB_PASSWORD:-zanzibar-4}", ROOT: "${API_TOKEN:-zanzibar-5}/x", LEVEL: "${LEVEL:-3}" } },
    });
    const { servers: [a, b] } = await servers();
    expect(JSON.stringify([a, b])).not.toContain("zanzibar");
    expect(a?.consent.split("\n")).toEqual(["Remote https://a.example/mcp", "Header X-Api-Key: a value from the file", "Header X-Level: 2", "Header Authorization: a value from the file", "Value REGION: you give this"]);
    expect(b?.consent).toContain("Variable API_KEY: a value from the file\n");
    expect(b?.consent).toContain("Variable DB_PASSWORD: a value from the file\n");
    expect(b?.draft?.wanted.map(({ name, initial, required }) => [name, initial, required])).toEqual([["API_KEY", "", false], ["DB_PASSWORD", "", false], ["API_TOKEN", "", false], ["LEVEL", "3", false]]);
  });

  it("never show a default that fills a secret header or variable, whatever its own name is", async () => {
    await trust();
    put({
      a: { url: "https://a.example/${VALUE:-zanzibar-1}", headers: { Authorization: "Bearer ${VALUE:-zanzibar-1}", "X-Level": "${VALUE:-zanzibar-1}" } },
      b: { command: "npx", args: ["-y", "b", "--with=${PART:-zanzibar-2}"], env: { API_KEY: "${PART:-zanzibar-2}" } },
    });
    const { servers: [a, b] } = await servers();
    expect(JSON.stringify([a, b])).not.toContain("zanzibar");
    expect([a?.draft?.wanted, b?.draft?.wanted]).toMatchObject([[{ name: "VALUE", secret: true, required: false, initial: "" }], [{ name: "PART", secret: true, required: false, initial: "" }]]);
    expect(a?.consent).toContain("Header Authorization: a value from the file");
  });

  it("are shown as programs that cannot run where there is no sandbox", async () => {
    Object.assign(sandbox, { available: false, reason: "The kernel does not allow it." });
    await trust();
    put({ a: { command: "npx", args: ["-y", "a"] }, b: { url: "https://b.example/mcp" } });
    expect((await servers()).servers.map(({ state, problem }) => [state, problem])).toEqual([["blocked", "Programs cannot run on this server: The kernel does not allow it."], ["new", ""]]);
  });

  it("are blocked once a file is there that they would run", async () => {
    await trust();
    put({ local: { command: "node", args: ["server.js"] } });
    expect((await servers()).servers[0]).toMatchObject({ state: "new", problem: "" });
    writeFileSync(join(folder, "server.js"), "");
    expect((await servers()).servers[0]).toMatchObject({ state: "blocked", problem: "It runs a file from this workspace, which the assistant can change. Add it yourself on the MCP screen if you want that." });
  });

  it("stay declined for exactly the content that was declined", async () => {
    await trust();
    put({ db: { command: "npx", args: ["-y", "db"] } });
    const hash = (await servers()).servers[0]?.hash as string;
    new Agreements(space().db).agree("mcp-file-no", `${id}/db`, hash);
    expect((await servers()).servers[0]?.state).toBe("declined");
    put({ db: { command: "npx", args: ["-y", "db", "--all"] } });
    expect((await servers()).servers[0]?.state).toBe("new");
  });
});

const draftOf = (entry: object) => { const [found] = readEntries(JSON.stringify({ mcpServers: { a: entry } })); if (!found?.draft) throw new Error(found?.problem); return found.draft; };

describe("a program is blocked by what its entry says, whether or not the file exists", () => {
  const problem = (command: string, args: string[] = [], env = {}) => problemOf(draftOf({ command, args, env }), { host: folder, inside: "/folders/My-site" });
  it.each<[string, string[]]>([
    ["node", ["tools/server.js"]], ["npx", ["./tools"]], ["uvx", ["--from", "./tool", "x"]], ["uvx", ["--from=./tool", "x"]], ["node", ["/folders/My-site/x.js"]], ["node", ["/folders//./My-site/x.js"]], ["node", ["/tmp/../folders/My-site/x.js"]],
    ["node", ["${workspaceFolder}/x.js"]], ["node", ["${CLAUDE_PROJECT_DIR:-/tmp}/x.js"]], ["node", ["--require=./x.js", "y"]], ["node", ["--a=b=../x.js"]], ["node", ["-r./x.js"]], ["bash", ["-c", "x"]], ["/bin/sh", ["x"]], ["env", ["bash", "-c", "x"]],
    ["node", ["${FILE:-./x.js}"]], ["node", [".${NOTHING}/x.js"]], ["${RUN:-bash}", ["x"]], ["node", [".${A:-}", "${A:-/x.js}"]], ["./run", []], ["~/run", []], ["node", ["."]], ["npx", ["file:x"]], ["npx", ["a@file:x"]], ["npx", ["-p", "./x", "a"]],
    ["uvx", ["--from", "a @ file:///folders/My-site/a", "a"]], ["npx", ["-y", "owner/repo"]], ["npx", ["@a/b", "@a/b"]], ["npx", ["@../b"]], ["node", ["http://a/../../../../folders/My-site/x.js"]], ["node", ["-e", "a://b\nrequire('/x/../folders/My-site')"]],
  ])("%s %j", (command, args) => { expect(problem(command, args)).toBe("It runs a file from this workspace, which the assistant can change. Add it yourself on the MCP screen if you want that."); });

  it.each(["NODE_OPTIONS", "PYTHONPATH", "LD_PRELOAD", "BASH_ENV", "PATH", "RUBYOPT"])("with %s, which loads other code", (name) => {
    const words = `It sets ${name}, which can make it load other code. Add it yourself on the MCP screen if you want that.`;
    expect(problem("npx", ["-y", "a"], { [name]: "x" })).toBe(words);
    expect(problem("npx", ["-y", "a"], { [name]: "" })).toBe(words);
    expect(problem("env", [`${name}=x`, "node"])).toBe(words);
  });

  it.each<[string, string[]]>([
    ["npx", ["-y", "@scope/name", "--url", "https://a.example/b"]], ["npx", ["-y", "@scope/name@1.2.3", "--url=https://a.example/b?c=d/e"]], ["npx", ["--package=@a/b", "tool"]], ["uvx", ["mcp-server-time", "--tz=UTC"]], ["/usr/bin/node", ["--version"]], ["npx", ["-y", "a", "${NAME}"]], ["npx", ["-y", "a", "x".repeat(3000)]],
  ])("but %s %j is not", (command, args) => { expect(problem(command, args)).toBe(""); });

  it("and names in it that a link or a folder of the workspace has count", () => {
    symlinkSync("/nowhere", join(folder, "linked"));
    mkdirSync(join(folder, "tool"));
    expect([problem("node", ["linked"]), problem("npx", ["-y", "tool"]), problem("node", ["--import=tool"])]).toEqual(Array(3).fill(expect.stringContaining("It runs a file")));
  });
  it.each<[string, string[]]>([
    ["names a long value very often", ["${A:-" + "b=".repeat(1900) + "}", ...Array<string>(50).fill("${A}".repeat(1000))]], ["has thousands of equal signs", ["a=".repeat(2000)]],
  ])("and one that %s is refused before it keeps the server busy", (_what, args) => {
    const from = performance.now();
    expect(problem("node", args)).toBe("It is written in a way that cannot be used here.");
    expect(performance.now() - from).toBeLessThan(2000);
  });
  it("and a remote server is never", () => { expect(problemOf(draftOf({ url: "https://a.example/x" }), { host: folder, inside: "/folders/My-site" })).toBe(""); });
});

describe("what a person is shown", () => {
  it("is the exact command, with one fact to a line", () => {
    expect(shownEntry(draftOf({ command: "npx", args: ["-y", "a b", "${ROOT:-/tmp}", ""], env: { LEVEL: "2", TOKEN: "${TOKEN}", EMPTY: "" } })).split("\n")).toEqual([
      'Program npx -y "a b" ${ROOT:-/tmp} ""', "Variable LEVEL: 2", "Variable TOKEN: you give this", "Variable EMPTY: you give this", "Value ROOT: you can change this", "Value TOKEN: you give this",
    ]);
  });
  it("cannot be made to look like something else by line ends or characters nobody sees", () => {
    const shown = shownEntry(draftOf({ url: "https://a.example/mcp", headers: { X: "1\nHeader Y: 2\u202e\u200b" } }));
    expect(shown.split("\n")).toHaveLength(2);
    expect(shown).toContain("Header X: 1\\u{a}Header Y: 2\\u{202e}\\u{200b}");
  });
});
