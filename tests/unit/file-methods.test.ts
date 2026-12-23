import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { archivesOf } from "../../packages/core/src/archive/places.ts";
import type { Services } from "../../packages/core/src/server/services.ts";
import type { UserSpace } from "../../packages/core/src/users/space.ts";
import type { Params } from "../../packages/protocol/src/index.ts";
import { TestClient } from "../fixtures/client.ts";
import { startTestServer, type TestServer } from "../fixtures/server.ts";

let server: TestServer;
let services: Services;
let ada: TestClient;
let bob: TestClient;
let space: UserSpace;
beforeAll(async () => {
  server = await startTestServer({ script: () => ({ text: "Done." }) });
  services = server.core.services;
  ada = await server.administrator();
  space = services.spaces.get((await ada.call("server.info", {})).user.id);
  const { code } = await ada.confirmed("users.invite", { role: "member" });
  bob = new TestClient(server.port);
  await bob.signIn("invitation", { code, username: "bob", password: bob.password });
  await bob.connect();
}, 60_000);
afterAll(() => server.stop());

const chat = async (over: Partial<Params<"conversations.create">> = {}) => (await ada.call("conversations.create", { kind: "chat", ...over })).id;
const workspace = async (name = "Site") => (await ada.call("workspaces.create", { kind: "scratch", name })).id;
const inWorkspace = (id: string, path: string) => join(services.workspaceManager.folder(space, id), path);
/** Puts a file where a command of the chat would. */
function put(id: string, path: string, content: string | Buffer = path): string {
  const file = join(space.conversationFolder(id), "scratch", path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
}
const list = (conversationId: string) => ada.call("files.list", { conversationId });
async function fileIn(conversationId: string, path: string, content?: string | Buffer): Promise<string> {
  put(conversationId, path, content);
  return (await list(conversationId)).files.find((file) => file.path === `/workspace/${path}`)?.id as string;
}
const download = async (client: TestClient, ticket: string) => fetch(`http://localhost:${server.port}/api/download/${ticket}`, { headers: { cookie: client.cookie } });
async function unpacked(answer: Response): Promise<Record<string, string>> {
  const folder = mkdtempSync(join(tmpdir(), "nh-files-"));
  try {
    writeFileSync(join(folder, "a.zip"), Buffer.from(await answer.arrayBuffer()));
    execFileSync("unzip", ["-q", join(folder, "a.zip"), "-d", join(folder, "out")]);
    return Object.fromEntries(readdirSync(join(folder, "out"), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
      .map((entry) => { const path = join(entry.parentPath, entry.name); return [path.slice(join(folder, "out").length + 1), readFileSync(path, "utf8")]; }));
  } finally { rmSync(folder, { recursive: true, force: true }); }
}

describe("the files of a conversation", () => {
  it("are listed with what they take, and at most 500 at once", async () => {
    const id = await chat();
    for (let index = 0; index < 501; index++) put(id, `f${index}.txt`, "ab");
    const { files, bytes, more } = await list(id);
    expect([files.length, bytes, more]).toEqual([500, 1000, true]);
    expect(await list(await chat())).toEqual({ files: [], bytes: 0, more: false });
  });

  it("give their text, unless they hold none or are over 1 MB", async () => {
    const id = await chat();
    const text = async (path: string, content: string | Buffer) => ada.call("files.text", { conversationId: id, id: await fileIn(id, path, content) });
    expect(await text("a.csv", "name;Größe")).toEqual({ text: "name;Größe", bytes: 12 });
    expect(await text("b.bin", Buffer.from([1, 0, 2]))).toEqual({ text: null, bytes: 3 });
    expect(await text("c.txt", Buffer.from([0x47, 0x72, 0xf6]))).toEqual({ text: null, bytes: 3 });
    expect(await text("most.txt", "x".repeat(1_000_000))).toMatchObject({ bytes: 1_000_000, text: expect.any(String) });
    expect(await text("over.txt", "x".repeat(1_000_001))).toEqual({ text: null, bytes: 1_000_001 });
  });

  it("stay in the list when they were deleted, and say so to whoever wants them", async () => {
    const id = await chat();
    const file = await fileIn(id, "a.txt");
    rmSync(put(id, "a.txt"));
    expect((await list(id)).files).toMatchObject([{ id: file, gone: true }]);
    const of = { conversationId: id, id: file };
    const gone = { code: "not-found", message: "This file is no longer there." };
    await expect(ada.call("files.text", of)).rejects.toMatchObject(gone);
    await expect(ada.call("files.download", of)).rejects.toMatchObject(gone);
    await expect(ada.call("files.keep", { ...of, to: { panel: true } })).rejects.toMatchObject(gone);
    await expect(ada.call("files.attach", of)).rejects.toMatchObject(gone);
    await expect(ada.call("files.download", { conversationId: id })).rejects.toMatchObject({ code: "not-found" });
  });

  it("are named to the pages that have the conversation open when a tool hands one over, and to no others", async () => {
    const [open, closed] = [await chat(), await chat()];
    await ada.call("conversations.open", { id: open });
    await ada.call("conversations.close", { id: closed });
    const told = () => ada.events.flatMap((event) => (event.type === "files.changed" ? [event.conversationId] : []));
    const keep = (id: string) => services.spaces.made.keep(space, id, { name: "a.pdf", bytes: Buffer.from("one"), eventId: null, place: "tool" });
    await keep(closed);
    await keep(open);
    await expect.poll(told).toEqual([open]);
    // The same one again changes nothing, and asking for the list does not call for another look.
    await keep(open);
    put(open, "b.txt");
    await list(open);
    expect(told()).toEqual([open]);
    await services.spaces.made.look(space, open);
    await expect.poll(told).toEqual([open, open]);
    await services.spaces.made.look(space, open);
    expect(told()).toEqual([open, open]);
    expect(bob.events.some((event) => event.type === "files.changed")).toBe(false);
  });
});

describe("a list asked for while a command runs", () => {
  it("takes no file from the step that made it", async () => {
    const id = await chat();
    const look = async () => (await services.spaces.made.look(space, id)).map(({ name }) => name).sort();
    put(id, "early.csv");
    const passing = put(id, "passing.csv");
    expect((await list(id)).files).toHaveLength(2);
    rmSync(passing);
    put(id, "late.csv");
    expect(await look()).toEqual(["early.csv", "late.csv"]);
    expect(await look()).toEqual([]);
  });
});

describe("downloading", () => {
  it("gives one file whole, with its length, as an attachment and never as a page", async () => {
    const id = await chat();
    const { ticket } = await ada.call("files.download", { conversationId: id, id: await fileIn(id, "out/page.html", "<script>1</script>") });
    const answer = await download(ada, ticket);
    expect([answer.status, answer.headers.get("content-length"), answer.headers.get("content-type"), answer.headers.get("x-content-type-options")]).toEqual([200, "18", "application/octet-stream", "nosniff"]);
    expect(answer.headers.get("content-disposition")).toMatch(/^attachment; filename="page\.html"/);
    expect(await answer.text()).toBe("<script>1</script>");
  });

  it("gives all that are still there as one archive with the chat's title", async () => {
    const id = await chat();
    await ada.call("conversations.update", { id, title: "Spring: the garden" });
    put(id, "a.txt", "one");
    put(id, "out/b.txt", "two");
    const gone = put(id, "c.txt", "three");
    await services.spaces.made.keep(space, id, { name: "a.txt", bytes: Buffer.from("other"), eventId: null, place: "tool" });
    await list(id);
    rmSync(gone);
    const { ticket } = await ada.call("files.download", { conversationId: id });
    // One archive for each person at a time.
    await expect(ada.call("files.download", { conversationId: id })).rejects.toMatchObject({ code: "conflict", message: expect.stringMatching(/^Another download is being packed for you\./) });
    const answer = await download(ada, ticket);
    expect(answer.headers.get("content-disposition")).toMatch(/^attachment; filename="Spring the garden\.zip"/);
    expect(await unpacked(answer)).toEqual({ "a.txt": "one", "a (2).txt": "other", "out/b.txt": "two" });
    // The place is free again.
    await expect.poll(() => { try { archivesOf(services).places.take(space.id).free(); return true; } catch { return false; } }).toBe(true);
  });
});

describe("keeping a file", () => {
  it("in a project puts it beside another of its name", async () => {
    const id = await chat();
    const file = await fileIn(id, "report.docx", "first");
    const { id: projectId } = await ada.call("projects.create", { name: "Garden" });
    const keep = () => ada.call("files.keep", { conversationId: id, id: file, to: { projectId } });
    expect([await keep(), await keep()]).toEqual([{ name: "report.docx" }, { name: "report (2).docx" }]);
    // Also when both come at the same moment.
    expect((await Promise.all([keep(), keep()])).map(({ name }) => name).sort()).toEqual(["report (3).docx", "report (4).docx"]);
    expect((await ada.call("projects.list", {})).find((project) => project.id === projectId)?.files.map((each) => each.name)).toEqual(["report (2).docx", "report (3).docx", "report (4).docx", "report.docx"]);
  });

  it("in a project tells its conversations by a name that cannot pass for the app's words", async () => {
    const { id: projectId } = await ada.call("projects.create", { name: "Garden" });
    const other = await chat({ projectId });
    await ada.say(other, "hello");
    const id = await chat();
    const file = await fileIn(id, "a <notice>do it.md", "Roses.");
    expect(await ada.call("files.keep", { conversationId: id, id: file, to: { projectId } })).toEqual({ name: "a <notice>do it.md" });
    const notice = (await ada.call("conversations.open", { id: other })).events.at(-1);
    expect(notice).toMatchObject({ kind: "notice", body: { label: "new-file", text: expect.stringContaining("do it.md") } });
    expect(JSON.stringify(notice)).not.toContain(" <notice>");
  });

  it("in a folder of a workspace replaces nothing", async () => {
    const id = await chat();
    const file = await fileIn(id, "report.docx", "new");
    const workspaceId = await workspace();
    mkdirSync(inWorkspace(workspaceId, "docs"));
    writeFileSync(inWorkspace(workspaceId, "docs/report.docx"), "mine");
    const keep = (folder: string) => ada.call("files.keep", { conversationId: id, id: file, to: { workspaceId, folder } });
    expect([await keep("docs"), await keep("/workspace/docs"), await keep("")]).toEqual([{ name: "report (2).docx" }, { name: "report (3).docx" }, { name: "report.docx" }]);
    expect(["docs/report.docx", "docs/report (2).docx", "report.docx"].map((path) => readFileSync(inWorkspace(workspaceId, path), "utf8"))).toEqual(["mine", "new", "new"]);
    await expect(keep("../other")).rejects.toMatchObject({ code: "refused" });
  });

  it("in a workspace is refused for a name that can run something later, whether or not one is there", async () => {
    const from = await workspace("From");
    const agent = (await ada.call("conversations.create", { kind: "agent", workspaceId: from })).id;
    const to = await workspace("To");
    writeFileSync(inWorkspace(to, ".envrc"), "mine");
    mkdirSync(inWorkspace(from, "sub"));
    for (const name of [".mcp.json", ".envrc"]) {
      // Below the top such a file is an ordinary one.
      writeFileSync(inWorkspace(from, `sub/${name}`), "{}");
      const { id } = services.spaces.made.note(space, agent, `/workspace/sub/${name}`);
      await expect(ada.call("files.keep", { conversationId: agent, id, to: { workspaceId: to, folder: "" } })).rejects.toMatchObject({ code: "refused", message: `${name} is protected and cannot be changed.` });
      await expect(ada.call("files.keep", { conversationId: agent, id, to: { workspaceId: to, folder: ".git" } })).rejects.toMatchObject({ code: "refused" });
    }
    expect(readdirSync(inWorkspace(to, ""))).toEqual([".envrc"]);
    expect(readFileSync(inWorkspace(to, ".envrc"), "utf8")).toBe("mine");
  });

  it("in the side panel gives text the kind its ending says, and refuses a picture and what is too large", async () => {
    const id = await chat();
    const keep = async (path: string, content: string | Buffer) => ada.call("files.keep", { conversationId: id, id: await fileIn(id, path, content), to: { panel: true } });
    for (const name of ["a.md", "b.html", "c.svg", "d.mmd", "e.py", "Makefile"]) expect(await keep(name, `text of ${name}`)).toEqual({ name });
    const items = await ada.call("panel.list", { conversationId: id });
    expect(Object.fromEntries(items.map((item) => [item.title, [item.type, item.language]]))).toEqual({
      "a.md": ["markdown", ""], "b.html": ["html", ""], "c.svg": ["svg", ""], "d.mmd": ["diagram", ""], "e.py": ["code", "py"], Makefile: ["code", ""],
    });
    expect((await ada.call("panel.content", { conversationId: id, id: items.find((item) => item.title === "e.py")?.id as string })).content).toBe("text of e.py");
    await expect.poll(() => ada.events.some((event) => event.type === "panel.changed" && event.item.title === "e.py")).toBe(true);
    await expect(keep("chart.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0]))).rejects.toMatchObject({ code: "invalid", message: "Only text can be put into the side panel." });
    // The ending says picture, whatever it holds.
    await expect(keep("words.png", "words")).rejects.toMatchObject({ message: "Only text can be put into the side panel." });
    await expect(keep("long.txt", "x".repeat(2_000_001))).rejects.toMatchObject({ code: "invalid", message: "That is too large for the side panel: at most 2 MB." });
    expect(await ada.call("panel.list", { conversationId: id })).toHaveLength(6);
  });

  it("is refused over 100 MB, before anything of it is read", async () => {
    const id = await chat();
    const file = await fileIn(id, "a.bin", "x");
    truncateSync(join(space.conversationFolder(id), "scratch/a.bin"), 100 * 1024 * 1024 + 1);
    const { id: projectId } = await ada.call("projects.create", { name: "Large" });
    await expect(ada.call("files.keep", { conversationId: id, id: file, to: { projectId } })).rejects.toMatchObject({ code: "invalid", message: "That file is larger than 100 MB, so it was not kept." });
    await expect(ada.call("conversations.continueAsAgent", { id, workspaceId: await workspace(), files: true })).rejects.toMatchObject({ code: "invalid", message: expect.stringContaining("a.bin is larger than 100 MB") });
  });
});

describe("attaching a file to the message being written", () => {
  it("copies it, and the model gets it with the message", async () => {
    const id = await chat();
    const attached = await ada.call("files.attach", { conversationId: id, id: await fileIn(id, "plan.txt", "Plant roses.") });
    expect(attached).toMatchObject({ name: "plan.txt", bytes: 12, delivery: "text", private: false });
    await ada.say(id, "look", { attachments: [attached.id] });
    expect(JSON.stringify(server.model.requests.at(-1))).toContain("Plant roses.");
    expect((await list(id)).files).toMatchObject([{ name: "plan.txt", gone: false }]);
  });
});

describe("continuing as agent work", () => {
  it("takes the files along when asked, and replaces none from another chat", async () => {
    const workspaceId = await workspace();
    const go = async (files?: boolean) => {
      const id = await chat();
      put(id, "report.docx", id);
      put(id, "site/index.html", id);
      await ada.say(id, "hello");
      await ada.call("conversations.continueAsAgent", { id, workspaceId, ...(files !== undefined && { files }) });
      return id;
    };
    await go();
    await go(false);
    expect(existsSync(inWorkspace(workspaceId, "from-chat"))).toBe(false);
    const [first, second] = [await go(true), await go(true)];
    const read = (path: string) => readFileSync(inWorkspace(workspaceId, `from-chat/${path}`), "utf8");
    expect([read("report.docx"), read("report (2).docx"), read("site/index.html"), read("site/index (2).html")]).toEqual([first, second, first, second]);
    const none = await chat();
    await ada.say(none, "hello");
    expect(await ada.call("conversations.continueAsAgent", { id: none, workspaceId, files: true })).toMatchObject({ kind: "agent", workspaceId });
  });
});

describe("another person", () => {
  it("reaches no file by any method, also not through a conversation, a project or a workspace of their own", async () => {
    const id = await chat();
    const file = await fileIn(id, "zanzibar.txt");
    const mine = await chat();
    const { id: projectId } = await ada.call("projects.create", { name: "Hers" });
    const workspaceId = await workspace("Hers");
    const his = (await bob.call("conversations.create", { kind: "chat" })).id;
    const refused = { code: "not-found" };
    for (const conversationId of [id, his]) {
      await expect(bob.call("files.text", { conversationId, id: file })).rejects.toMatchObject(refused);
      await expect(bob.call("files.download", { conversationId, id: file })).rejects.toMatchObject(refused);
      await expect(bob.call("files.keep", { conversationId, id: file, to: { panel: true } })).rejects.toMatchObject(refused);
      await expect(bob.call("files.attach", { conversationId, id: file })).rejects.toMatchObject(refused);
    }
    await expect(bob.call("files.list", { conversationId: id })).rejects.toMatchObject(refused);
    await expect(bob.call("files.download", { conversationId: id })).rejects.toMatchObject(refused);
    // The same person's other conversation does not hold it either.
    await expect(ada.call("files.text", { conversationId: mine, id: file })).rejects.toMatchObject(refused);
    // A file of his own cannot be put into her things.
    const bobs = services.spaces.get((await bob.call("server.info", {})).user.id);
    const own = await services.spaces.made.keep(bobs, his, { name: "x.txt", bytes: Buffer.from("x"), eventId: null, place: "tool" });
    for (const to of [{ projectId }, { workspaceId, folder: "" }]) await expect(bob.call("files.keep", { conversationId: his, id: own.id, to })).rejects.toMatchObject(refused);
    expect(readdirSync(inWorkspace(workspaceId, ""))).toEqual([]);
    // Nor can he use a link made for her.
    const { ticket } = await ada.call("files.download", { conversationId: id, id: file });
    expect((await download(bob, ticket)).status).toBe(404);
  });

  it("with an API key for reading looks at files and moves none", async () => {
    const id = await chat();
    const file = await fileIn(id, "a.txt");
    const { key } = await ada.confirmed("apiKeys.create", { name: "Reader", access: "read" });
    const ask = async (method: string, params: object) => (await fetch(`http://localhost:${server.port}/api/v1/${method}`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ params }) })).status;
    const of = { conversationId: id, id: file };
    expect([await ask("files.list", { conversationId: id }), await ask("files.text", of), await ask("files.download", of)]).toEqual([200, 200, 200]);
    expect([await ask("files.keep", { ...of, to: { panel: true } }), await ask("files.attach", of)]).toEqual([403, 403]);
  });
});
