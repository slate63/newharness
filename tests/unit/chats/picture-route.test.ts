import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { UserSpace } from "../../../packages/core/src/users/space.ts";
import { member } from "../../fixtures/assistant.ts";
import { TestClient } from "../../fixtures/client.ts";
import { gif, jpeg, png, svg } from "../../fixtures/pictures.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

let server: TestServer;
let ada: TestClient;
let bob: TestClient;
let space: UserSpace;
let offered: string;
beforeAll(async () => {
  offered = mkdtempSync(join(tmpdir(), "nh-pictures-"));
  mkdirSync(join(offered, "photos"));
  writeFileSync(join(offered, "photos", "a.png"), png(30, 20));
  server = await startTestServer({ script: () => ({ text: "Done." }), env: { NH_OFFERED_DIR: offered } });
  ada = await server.administrator();
  bob = await member(server, ada);
  space = server.core.services.spaces.get(await idOf(ada));
}, 60_000);
afterAll(() => server.stop());

const idOf = async (client: TestClient) => (await client.call("server.info", {})).user.id;
const chat = async (over: { incognito?: boolean } = {}) => (await ada.call("conversations.create", { kind: "chat", ...over })).id;
const attach = async (conversation: string, name: string, bytes: Buffer) => {
  const reply = await ada.http("POST", `/api/upload?${new URLSearchParams({ conversation, name })}`, bytes);
  expect(reply.status).toBe(200);
  return JSON.parse(reply.body) as { id: string; picture?: unknown; delivery: string };
};
/** Puts a file where a command of the chat would. */
function put(conversation: string, name: string, bytes: Buffer | string): string {
  const file = join(space.conversationFolder(conversation), "scratch", name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, bytes);
  return file;
}
const listed = async (conversationId: string, name: string) => (await ada.call("files.list", { conversationId })).files.find((file) => file.name === name);
const get = (of: Record<string, string>, { client = ada, headers = {} }: { client?: TestClient | null; headers?: Record<string, string> } = {}) =>
  fetch(`http://localhost:${server.port}/api/picture?${new URLSearchParams(of)}`, { headers: { ...(client ? { cookie: client.cookie } : {}), ...headers } });
/** Several addresses, each with other parts. */
const places = (all: Record<string, string>[]) => all;
const bytesOf = async (answer: Response) => Buffer.from(await answer.arrayBuffer());
const workspace = async (files: Record<string, Buffer | string>) => {
  const { id } = await ada.call("workspaces.create", { kind: "scratch", name: "Site" });
  const folder = server.core.services.workspaceManager.folder(space, id);
  for (const [path, bytes] of Object.entries(files)) { mkdirSync(dirname(join(folder, path)), { recursive: true }); writeFileSync(join(folder, path), bytes); }
  return { id, folder };
};

describe("a picture's address", () => {
  it("gives an attachment, a made file and a file of a workspace, each as what its bytes say", async () => {
    const id = await chat();
    const bytes = Buffer.concat([png(30, 20), Buffer.alloc(700_000, 7)]);
    const attachment = await attach(id, "notes.txt", bytes);
    put(id, "chart.txt", bytes);
    const file = await listed(id, "chart.txt");
    const { id: site } = await workspace({ "img/chart.html": bytes });
    for (const of of places([{ conversation: id, attachment: attachment.id }, { conversation: id, file: file?.id as string }, { workspace: site, path: "img/chart.html" }, { workspace: site, path: "/workspace/img/chart.html", view: "1" }])) {
      const answer = await get(of);
      expect([answer.status, answer.headers.get("content-type"), answer.headers.get("content-length")]).toEqual([200, "image/png", String(bytes.length)]);
      expect((await bytesOf(answer)).equals(bytes)).toBe(true);
    }
    const drawing = svg('width="5" height="5"', "<script>alert(1)</script>");
    const answer = await get({ conversation: id, attachment: (await attach(id, "logo.png", drawing)).id });
    expect([answer.headers.get("content-type"), (await bytesOf(answer)).equals(drawing)]).toEqual(["image/svg+xml", true]);
  });

  it("gives nothing that a browser would run or keep for others", async () => {
    const id = await chat();
    const { headers } = await get({ conversation: id, attachment: (await attach(id, 'Größe "1".png', png(3, 2))).id });
    expect(Object.fromEntries(["x-content-type-options", "content-security-policy", "content-disposition", "cross-origin-resource-policy", "cache-control"].map((name) => [name, headers.get(name)]))).toEqual({
      "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox", "cross-origin-resource-policy": "same-origin", "cache-control": "private, no-cache",
      "content-disposition": expect.stringMatching(/^attachment; filename="Gr__e [_ ]1_\.png"; filename\*=UTF-8''Gr%C3%B6%C3%9Fe%20/),
    });
    expect(headers.get("etag")).toMatch(/^"[\w-]+"$/);
    const hidden = await chat({ incognito: true });
    const answer = await get({ conversation: hidden, attachment: (await attach(hidden, "a.png", png(3, 2))).id });
    expect([answer.status, answer.headers.get("cache-control"), answer.headers.get("etag")]).toEqual([200, "no-store", null]);
  });

  it("refuses what is no picture, whatever its name", async () => {
    const id = await chat();
    const attachment = await attach(id, "a.png", Buffer.from("<!doctype html><script>alert(1)</script>"));
    put(id, "b.png", "just text");
    const { id: site, folder } = await workspace({ "c.png": "%PDF-1.7", "empty.png": "" });
    for (const of of places([{ conversation: id, attachment: attachment.id }, { conversation: id, file: (await listed(id, "b.png"))?.id as string }, { workspace: site, path: "c.png" }, { workspace: site, path: "empty.png" }])) {
      const answer = await get(of);
      expect([answer.status, answer.headers.get("content-type"), answer.headers.get("x-content-type-options")]).toEqual([415, "application/json", "nosniff"]);
    }
    symlinkSync(join(offered, "photos", "a.png"), join(folder, "link.png"));
    symlinkSync(join(offered, "photos"), join(folder, "photos"));
    for (const path of ["link.png", "photos/a.png", "nothing.png", "", ".", "../../a.png", "/etc/passwd", "a\0.png", "x".repeat(300), "x/".repeat(3000)]) expect((await get({ workspace: site, path })).status, path).toBe(404);
    for (const of of places([{}, { conversation: id }, { workspace: site }, { attachment: attachment.id }])) expect((await get(of)).status).toBe(400);
  });

  it("says what is too large to be shown, and sends none of it", async () => {
    const { id, folder } = await workspace({ "wide.png": png(12_000, 9000), "heavy.png": png(30, 20) });
    truncateSync(join(folder, "heavy.png"), 26_000_000);
    const answer = await get({ workspace: id, path: "wide.png" });
    expect([answer.status, await answer.json()]).toEqual([413, { problem: "Too large to show here: 12,000 × 9,000. Download it." }]);
    expect((await get({ workspace: id, path: "heavy.png" })).status).toBe(413);
  });

  it("is asked anew each time, sends the same picture once, and ends with the session", async () => {
    const id = await chat();
    const file = put(id, "a.gif", gif(3, 2));
    const of = { conversation: id, file: (await listed(id, "a.gif"))?.id as string };
    const again = new TestClient(server.port);
    await again.signIn("signin", { username: "ada", password: ada.password });
    const etag = (await get(of, { client: again })).headers.get("etag") as string;
    for (const match of [etag, `W/${etag}`, `"other", ${etag}`]) {
      const answer = await get(of, { client: again, headers: { "if-none-match": match } });
      expect([answer.status, await answer.text(), answer.headers.get("cache-control"), answer.headers.get("etag")]).toEqual([304, "", "private, no-cache", etag]);
    }
    writeFileSync(file, gif(4, 2));
    expect((await get(of, { client: again, headers: { "if-none-match": etag } })).status).toBe(200);
    await again.http("POST", "/api/signout");
    expect((await get(of, { client: again, headers: { "if-none-match": etag } })).status).toBe(401);
    expect((await get(of, { client: null })).status).toBe(401);
    rmSync(file);
    expect((await get(of)).status).toBe(404);
  });

  it("is sent again when it changed while it was looked at", async () => {
    const { id, folder } = await workspace({ "a.png": png(30, 20) });
    const { workspaceManager } = server.core.services;
    const open = workspaceManager.open.bind(workspaceManager);
    const spy = vi.spyOn(workspaceManager, "open").mockImplementationOnce(async (...asked) => {
      const file = await open(...asked);
      if (!file) return undefined;
      const read = file.read.bind(file) as (...how: unknown[]) => Promise<unknown>;
      let changed = false;
      file.read = (async (...how: unknown[]) => {
        const answer = await read(...how);
        if (!changed) { changed = true; writeFileSync(join(folder, "a.png"), Buffer.concat([png(40, 20), Buffer.alloc(10)])); }
        return answer;
      }) as typeof file.read;
      return file;
    });
    try {
      const etag = (await get({ workspace: id, path: "a.png" })).headers.get("etag") as string;
      const again = await get({ workspace: id, path: "a.png" }, { headers: { "if-none-match": etag } });
      expect([again.status, (await bytesOf(again)).readUInt32BE(16)]).toEqual([200, 40]);
    } finally { spy.mockRestore(); }
  });

  it("is of no use to another person", async () => {
    const id = await chat();
    const attachment = await attach(id, "a.png", png(3, 2));
    put(id, "b.png", png(3, 2));
    const file = (await listed(id, "b.png"))?.id as string;
    const { id: site } = await workspace({ "c.png": png(3, 2) });
    const his = (await bob.call("conversations.create", { kind: "chat" })).id;
    for (const of of places([{ conversation: id, attachment: attachment.id }, { conversation: id, file }, { workspace: site, path: "c.png" }])) {
      const own = await get(of);
      expect(own.status).toBe(200);
      expect((await get(of, { client: bob, headers: { "if-none-match": own.headers.get("etag") as string } })).status).toBe(404);
    }
    for (const of of places([{ conversation: his, attachment: attachment.id }, { conversation: his, file }])) expect((await get(of, { client: bob })).status).toBe(404);
    // Not even its owner reaches it through another conversation.
    expect((await get({ conversation: await chat(), attachment: attachment.id })).status).toBe(404);
  });

  it("leads into a folder of the server's machine only for those it is offered to now", async () => {
    const [adaId, bobId] = [await idOf(ada), await idOf(bob)];
    const offer = (people: string[]) => ada.confirmed("folders.save", { name: "photos", writable: false, people });
    const make = (client: TestClient) => client.call("workspaces.create", { name: "Photos", kind: "offered", offered: "photos" });
    await offer([adaId, bobId]);
    const [hers, his] = [{ workspace: (await make(ada)).id, path: "a.png" }, { workspace: (await make(bob)).id, path: "a.png" }];
    const answer = await get(his, { client: bob });
    expect([answer.status, (await get(hers)).status]).toEqual([200, 200]);
    expect((await get(hers, { client: bob })).status).toBe(404);
    await offer([adaId]);
    expect((await get(his, { client: bob, headers: { "if-none-match": answer.headers.get("etag") as string } })).status).toBe(404);
    expect((await get(hers)).status).toBe(200);
  });

  it("works with an API key that only reads, and is described for programs", async () => {
    const id = await chat();
    const of = { conversation: id, attachment: (await attach(id, "a.png", png(3, 2))).id };
    const { key } = await ada.confirmed("apiKeys.create", { name: "Script", access: "read" });
    expect((await get(of, { client: null, headers: { authorization: `Bearer ${key}` } })).status).toBe(200);
    // A wrong key beside a good cookie decides alone.
    expect((await get(of, { headers: { authorization: `Bearer ${key.slice(0, -4)}AAAA` } })).status).toBe(401);
    expect((await ada.http("POST", `/api/picture?${new URLSearchParams(of)}`, "")).status).toBe(404);
    const description = await (await fetch(`http://localhost:${server.port}/api/v1/openapi.json`)).json() as { paths: Record<string, { get?: { description: string; parameters: { name: string }[] } }> };
    const described = description.paths["/api/picture"]?.get;
    expect(described?.description).toContain("Works with every key.");
    expect(described?.parameters.map(({ name }) => name)).toEqual(["conversation", "attachment", "file", "workspace", "path", "view"]);
  });
});

describe("what is known of a picture", () => {
  const photo = { mediaType: "image/jpeg", width: 300, height: 400, moving: false };
  it("comes with an attachment", async () => {
    const id = await chat();
    expect(await attach(id, "photo.jpg", jpeg(400, 300, { orientation: 6 }))).toMatchObject({ picture: photo });
    expect(await attach(id, "notes.md", Buffer.from("hello"))).toMatchObject({ picture: null });
    // The model still reads a drawing as the text it is.
    expect(await attach(id, "logo.svg", svg('width="5" height="6"'))).toMatchObject({ picture: { mediaType: "image/svg+xml", width: 5, height: 6 }, delivery: "text" });
  });

  it("comes with a file that was made, and follows it when it changes", async () => {
    const id = await chat();
    const { made } = server.core.services.spaces;
    put(id, "a.png", jpeg(400, 300, { orientation: 6 }));
    expect(await made.look(space, id)).toMatchObject([{ picture: photo }]);
    put(id, "a.png", "now it is a text");
    expect(await listed(id, "a.png")).toMatchObject({ picture: null });
    expect(await made.keep(space, id, { name: "b.gif", bytes: gif(3, 2, { frames: 2 }), eventId: null, place: "tool" })).toMatchObject({ picture: { mediaType: "image/gif", width: 3, height: 2, moving: true } });
    const { id: site, folder } = await workspace({});
    const agent = (await ada.call("conversations.create", { kind: "agent", workspaceId: site })).id;
    writeFileSync(join(folder, "logo.svg"), svg('width="5" height="6"'));
    expect(made.note(space, agent, "/workspace/logo.svg")).toMatchObject({ picture: { mediaType: "image/svg+xml", width: 5, height: 6 } });
  });

  it("comes with a file of a workspace, also when that is larger than a text that is shown", async () => {
    const { id, folder } = await workspace({ "a.png": png(30, 20), "logo.svg": svg('width="5" height="6"'), "a.txt": "hello" });
    const file = (path: string) => ada.call("workspaces.file", { id, path });
    truncateSync(join(folder, "a.png"), 6_000_000);
    expect(await file("a.png")).toMatchObject({ text: null, bytes: 6_000_000, picture: { mediaType: "image/png", width: 30, height: 20, moving: false } });
    expect(await file("logo.svg")).toMatchObject({ text: expect.stringContaining("<svg"), picture: { width: 5, height: 6 } });
    expect(await file("a.txt")).toMatchObject({ text: "hello", bytes: 5, picture: null });
  });
});
