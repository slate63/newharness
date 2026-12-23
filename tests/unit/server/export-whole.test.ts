import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { unzipSync } from "../../../packages/core/node_modules/fflate/esm/browser.js";
import { afterEach, describe, expect, it } from "vitest";
import { leftOutOfExport } from "../../../packages/core/src/server/export-everything.ts";
import type { TestClient } from "../../fixtures/client.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

const running: TestServer[] = [];
afterEach(async () => { await Promise.all(running.splice(0).map((server) => server.stop())); });

/** What the export holds: each name with its text. */
async function exported(client: TestClient): Promise<Map<string, string>> {
  const { ticket } = await client.confirmed("account.export", {});
  const response = await fetch(`${client.origin}/api/download/${ticket}`, { headers: { cookie: client.cookie } });
  expect(response.status).toBe(200);
  return new Map(Object.entries(unzipSync(new Uint8Array(await response.arrayBuffer()))).map(([name, bytes]) => [name, Buffer.from(bytes).toString("utf8")]));
}

describe("an export of everything", () => {
  it("holds hidden files, and neither snapshots, temporary files nor what programs of MCP servers keep", async () => {
    const server = await startTestServer({ script: () => ({ text: "A reply" }) });
    running.push(server);
    const client = await server.administrator();
    const { user } = await client.call("server.info", {});
    const { id } = await client.call("conversations.create", { kind: "chat" });
    const folder = join(server.dir, "data", "users", user.id);
    const put = (path: string, text = path) => { mkdirSync(dirname(join(folder, path)), { recursive: true }); writeFileSync(join(folder, path), text); };
    const wanted = ["files/.hidden.txt", "files/.config/deep/.more", `conversations/${id}/scratch/.env`, `conversations/${id}/scratch/tmp/kept.txt`, `conversations/${id}/scratch/checkpoints/kept.txt`, "files/draft.unfinished"];
    const unwanted = [`conversations/${id}/checkpoints/store/HEAD`, `conversations/${id}/tmp/x`, "conversations/half.unfinished/scratch/a.txt", "tmp/y", "snapshots/store/z", "connectors/c1/home/.npmrc"];
    for (const path of [...wanted, ...unwanted]) put(path);

    const files = await exported(client);
    for (const path of wanted) expect(files.get(`files/${path}`)).toBe(path);
    for (const path of unwanted) expect([...files.keys()]).not.toContain(`files/${path}`);
    expect([...files.keys()].filter((name) => /^files\/(tmp|snapshots|connectors)\//.test(name))).toEqual([]);
    expect(files.get("account.json")).toContain("ada");
  });

  it("leaves out private conversations, and says what is missing", async () => {
    const server = await startTestServer({ script: () => ({ text: "A reply" }) });
    running.push(server);
    const client = await server.administrator();
    const open = await client.call("conversations.create", { kind: "chat" });
    await client.say(open.id, "zanzibar");
    const hidden = await client.call("conversations.create", { kind: "chat", incognito: true });
    await client.say(hidden.id, "timbuktu");

    const files = await exported(client);
    const all = [...files].flat().join("\n");
    expect(all).toContain("zanzibar");
    expect(all).not.toContain("timbuktu");
    expect(all).not.toContain(hidden.id);
    const about = files.get("about.txt") ?? "";
    for (const words of [/private conversations/i, /snapshots/i, /temporary files/i, /not finished/i, /MCP servers/, /workspaces/i, /passwords and keys/i]) expect(about).toMatch(words);
  });

  it("goes on when a folder or a file cannot be read", async () => {
    const server = await startTestServer();
    running.push(server);
    const client = await server.administrator();
    const { user } = await client.call("server.info", {});
    const folder = join(server.dir, "data", "users", user.id, "files");
    mkdirSync(join(folder, "closed"), { recursive: true });
    writeFileSync(join(folder, "own.txt"), "theirs");
    writeFileSync(join(folder, ".locked"), "locked");
    chmodSync(join(folder, ".locked"), 0);
    chmodSync(join(folder, "closed"), 0);
    try {
      const files = await exported(client);
      expect(files.get("files/files/own.txt")).toBe("theirs");
      expect(files.get("about.txt")).toMatch(/cannot read/);
    } finally { chmodSync(join(folder, "closed"), 0o700); }
  });

  it("goes by where a name stands, so a person's own files with such names stay", () => {
    for (const path of ["tmp", "tmp/a", "snapshots", "connectors/c1/home/.npmrc", "conversations/c1/tmp", "conversations/c1/checkpoints/store/HEAD", "conversations/c1.unfinished", "conversations/c1.unfinished/scratch/a"]) expect(leftOutOfExport(path), path).toBe(true);
    for (const path of ["conversations", "conversations/c1", "conversations/c1/scratch/tmp/a", "conversations/c1/scratch/checkpoints", "conversations/c1/attachments/a.unfinished", "files/tmp", "files/connectors/a", "projects/p1/snapshots", "tmpfile", "skills/tmp/SKILL.md"]) expect(leftOutOfExport(path), path).toBe(false);
  });
});
