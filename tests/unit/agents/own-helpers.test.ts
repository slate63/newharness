import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { helpersOf } from "../../../packages/core/src/helpers/own.ts";
import { sha256 } from "../../../packages/core/src/storage/ids.ts";
import { TestClient } from "../../fixtures/client.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

let server: TestServer;
let ada: TestClient;
let bob: TestClient;
let workspaceId: string;
let projectId: string;
beforeAll(async () => {
  server = await startTestServer();
  ada = await server.administrator();
  const { code } = await ada.confirmed("users.invite", { role: "member" });
  bob = new TestClient(server.port);
  await bob.signIn("invitation", { code, username: "bob", password: bob.password });
  await bob.connect();
}, 60_000);
afterAll(() => server.stop());

const spaceOf = (on: TestServer, name = "ada") => on.core.services.spaces.get(on.core.services.accounts.users().find(({ username }) => username === name)?.id as string);
const space = () => spaceOf(server);
const folderOf = (id: string) => join(server.core.services.workspaceManager.folder(space(), id), ".agents", "agents");
const text = (name: string, body = "Do it well.", more = "") => `---\nname: ${name}\ndescription: Does ${name}\n${more}---\n${body}\n`;
const put = (file: string, content: string | Buffer) => { mkdirSync(folderOf(workspaceId), { recursive: true }); writeFileSync(join(folderOf(workspaceId), file), content); };
const list = () => ada.call("helpers.list", { projectId, workspaceId });
const one = async (name: string, source = "workspace") => { const found = (await list()).find((each) => each.name === name && each.source === source); if (!found) throw new Error(`No ${name}`); return found; };
const find = (name: string) => helpersOf(server.core.services).find(space(), { projectId, workspaceId }, name);
const rows = () => space().db.all("SELECT source, place_id, name, enabled, text, notes FROM helpers");
const agreements = () => space().db.all("SELECT subject FROM agreements WHERE kind = 'helper'").map((row) => String(row.subject));

beforeEach(async () => {
  space().db.run("DELETE FROM helpers");
  ({ id: workspaceId } = await ada.call("workspaces.create", { name: "Site", kind: "scratch" }));
  ({ id: projectId } = await ada.call("projects.create", { name: "Site" }));
});

describe("a helper in a workspace", () => {
  it("is not there before the workspace is trusted, and then only the files directly in the folder, switched off", async () => {
    put("docs.md", text("docs"));
    put("notes.txt", text("other"));
    mkdirSync(join(folderOf(workspaceId), "below"));
    put("below/deep.md", text("deep"));
    writeFileSync(join(folderOf(workspaceId), "..", "outside.md"), text("outside"));
    symlinkSync(join(folderOf(workspaceId), "..", "outside.md"), join(folderOf(workspaceId), "link.md"));
    mkdirSync(join(folderOf(workspaceId), "folder.md"));
    await ada.call("workspaces.update", { id: workspaceId, trusted: false });
    expect(await list()).toEqual([]);
    await ada.call("workspaces.update", { id: workspaceId, trusted: true });
    expect(await list()).toEqual([expect.objectContaining({ name: "docs", description: "Does docs", source: "workspace", placeId: workspaceId, enabled: false, changed: false, problem: "", hash: sha256(text("docs")) })]);
    expect(find("docs")).toBeUndefined();
    expect(rows()).toEqual([]);
  });

  it("is none behind a link in place of the folder", async () => {
    const other = await ada.call("workspaces.create", { name: "Other", kind: "scratch" });
    mkdirSync(folderOf(other.id), { recursive: true });
    writeFileSync(join(folderOf(other.id), "docs.md"), text("docs"));
    mkdirSync(join(folderOf(workspaceId), ".."), { recursive: true });
    symlinkSync(folderOf(other.id), folderOf(workspaceId));
    expect(await list()).toEqual([]);
  });

  it("is used once the person agreed to exactly this file, and off again when one byte changes", async () => {
    put("docs.md", text("docs"));
    const { id, hash } = await one("docs");
    expect(await ada.call("helpers.read", { id })).toEqual({ text: text("docs"), hash });
    expect(await ada.call("helpers.update", { id, enabled: true, hash })).toMatchObject({ enabled: true, changed: false });
    expect(find("docs")).toMatchObject({ id, hash, brief: "Do it well.", outside: true });
    put("docs.md", text("docs", "Do it well!"));
    expect(find("docs")).toBeUndefined();
    expect(await one("docs")).toMatchObject({ id, enabled: false, changed: true });
    // Something else about it can be changed without agreeing.
    expect(await ada.call("helpers.update", { id, pinned: true })).toMatchObject({ enabled: false, changed: true, pinned: true });
    await expect(ada.call("helpers.update", { id, enabled: true, hash })).rejects.toMatchObject({ message: "This helper changed. Look at it again." });
    await expect(ada.call("helpers.update", { id, enabled: true })).rejects.toMatchObject({ message: "This helper changed. Look at it again." });
    expect(find("docs")).toBeUndefined();
    expect(await ada.call("helpers.update", { id, enabled: true, hash: (await one("docs")).hash })).toMatchObject({ enabled: true, changed: false });
    expect(find("docs")?.brief).toBe("Do it well!");
  });

  it("is off when another file takes its name, and that one is not the agreed one", async () => {
    put("docs.md", text("docs"));
    const { id, hash } = await one("docs");
    await ada.call("helpers.update", { id, enabled: true, hash });
    put("a.md", text("docs", "Something else."));
    expect(find("docs")).toBeUndefined();
    expect((await list()).map(({ name, enabled, changed, problem }) => ({ name, enabled, changed, problem }))).toEqual([
      { name: "docs", enabled: false, changed: true, problem: "" }, { name: "docs", enabled: false, changed: false, problem: "a.md has this name already." },
    ]);
  });

  it("is off while the workspace is not trusted, also when it was switched on", async () => {
    put("docs.md", text("docs"));
    const { id, hash } = await one("docs");
    await ada.call("helpers.update", { id, enabled: true, hash });
    await ada.call("workspaces.update", { id: workspaceId, trusted: false });
    expect(find("docs")).toBeUndefined();
    await expect(ada.call("helpers.read", { id })).rejects.toMatchObject({ code: "not-found" });
    await expect(ada.call("helpers.update", { id, enabled: true, hash })).rejects.toMatchObject({ code: "not-found" });
  });

  it("that cannot be read is listed with the reason and cannot be switched on", async () => {
    put("broken.md", "---\nname: [\n---\nx");
    put("large.md", text("large", "x".repeat(32_768)));
    put("bytes.md", Buffer.concat([Buffer.from(text("bytes")), Buffer.from([0xff])]));
    put("scout.md", text("scout"));
    const found = await list();
    expect(found.map(({ name, problem }) => [name, problem])).toEqual([
      ["broken", expect.stringMatching(/^The top of the file could not be read: line \d+\.$/)], ["bytes", "This file is not plain text."],
      ["large", "This file is too large for a helper: at most 32 KB."], ["scout", "scout is one of the app's own helpers. Choose another name."],
    ]);
    for (const { id, hash } of found) await expect(ada.call("helpers.update", { id, enabled: true, hash })).rejects.toMatchObject({ code: "refused" });
    expect(new Set(found.map(({ id }) => id)).size).toBe(4);
  });

  it("says when its file holds characters that nobody sees", async () => {
    put("quiet.md", text("quiet", "Do it.\u{e0041}\u{e0042}"));
    put("smile.md", text("smile", "Do it ❤️ 👩‍🚀."));
    expect((await one("quiet")).warnings).toContain("This file holds characters that cannot be seen. Look at it closely before you switch it on.");
    expect((await one("smile")).warnings).toEqual([]);
  });

  it("is read only up to 50 files", async () => {
    for (let index = 10; index < 62; index++) put(`h${index}.md`, text(`h${index}`));
    const found = await list();
    expect(found).toHaveLength(51);
    expect(found.filter(({ problem }) => problem)).toEqual([expect.objectContaining({ name: "h60", problem: "Only the first 50 helpers of a folder are read. This one and 1 more are left out." })]);
  });

  it("cannot be deleted or rewritten here", async () => {
    put("docs.md", text("docs"));
    const { id } = await one("docs");
    await expect(ada.call("helpers.delete", { id })).rejects.toMatchObject({ code: "refused" });
    await expect(ada.call("helpers.save", { id, text: text("docs") })).rejects.toMatchObject({ code: "refused" });
  });

  it("stays switched off or on after a restart, with its notes", async () => {
    const first = await startTestServer();
    let id = "";
    let on = "";
    try {
      const eve = await first.administrator("eve");
      const place = (await eve.call("workspaces.create", { name: "Site", kind: "scratch" })).id;
      const folder = join(first.core.services.workspaceManager.folder(spaceOf(first, "eve"), place), ".agents", "agents");
      mkdirSync(folder, { recursive: true });
      for (const name of ["docs", "tests"]) writeFileSync(join(folder, `${name}.md`), text(name));
      for (const helper of await eve.call("helpers.list", { workspaceId: place })) {
        await eve.call("helpers.update", { id: helper.id, enabled: true, hash: helper.hash, notes: `About ${helper.name}` });
        if (helper.name === "docs") { id = helper.id; await eve.call("helpers.update", { id, enabled: false }); } else on = helper.id;
      }
    } finally { await first.stop(); }
    const second = await startTestServer({ dir: first.dir });
    try {
      const own = helpersOf(second.core.services);
      const eve = spaceOf(second, "eve");
      const place = id.split(":")[0] as string;
      expect(own.list(eve, { workspaceId: place }).map((each) => [each.id, each.enabled, each.changed, each.notes])).toEqual([[id, false, false, "About docs"], [on, true, false, "About tests"]]);
      expect(own.find(eve, { projectId: null, workspaceId: place }, "docs")).toBeUndefined();
    } finally { await second.stop(); }
  }, 60_000);
});

describe("a helper that the person wrote", () => {
  it("is kept as it was written, and used at once", async () => {
    const written = text("release-notes", "Write them.", "tools: Read\nhooks: x\nmodel: other/x\neffort: high\nmaxTurns: 7\n");
    const saved = await ada.call("helpers.save", { text: written });
    expect(saved).toMatchObject({ name: "release-notes", source: "user", placeId: null, enabled: true, tools: ["read"], writes: false, model: "other/x", steps: 7, unused: ["hooks"], hash: sha256(written), version: 1 });
    expect(await ada.call("helpers.read", { id: saved.id })).toEqual({ text: written, hash: saved.hash });
    expect(find("release-notes")).toMatchObject({ id: saved.id, brief: "Write them.", tools: ["read"], maxTurns: 7, outside: false, model: "other/x", effort: "high" });
    const changed = await ada.call("helpers.save", { id: saved.id, text: text("notes") });
    expect(changed).toMatchObject({ id: saved.id, name: "notes", version: 2 });
    expect(find("release-notes")).toBeUndefined();
    expect(await ada.call("helpers.update", { id: saved.id, enabled: false, notes: "Be short." })).toMatchObject({ enabled: false, notes: "Be short." });
    expect(find("notes")).toBeUndefined();
    await ada.call("helpers.delete", { id: saved.id });
    expect(rows()).toEqual([]);
  });

  it("is not saved when its file cannot be used or its name is taken in the same place", async () => {
    await expect(ada.call("helpers.save", { text: "---\nname: x\n---\n" })).rejects.toMatchObject({ message: "Say when it should be used. The assistant chooses by that." });
    const first = await ada.call("helpers.save", { text: text("one") });
    const second = await ada.call("helpers.save", { text: text("two") });
    await expect(ada.call("helpers.save", { text: text("one") })).rejects.toMatchObject({ code: "conflict", message: "There is a helper named one already." });
    await expect(ada.call("helpers.save", { id: second.id, text: text("one") })).rejects.toMatchObject({ code: "conflict" });
    expect(await ada.call("helpers.save", { id: first.id, text: text("one", "Better.") })).toMatchObject({ version: 2 });
    expect(await ada.call("helpers.save", { text: text("one"), projectId })).toMatchObject({ source: "project", placeId: projectId });
  });

  it("is refused as the 51st, for each place by itself", async () => {
    for (let index = 0; index < 50; index++) await ada.call("helpers.save", { text: text(`h${index}`) });
    await expect(ada.call("helpers.save", { text: text("more") })).rejects.toMatchObject({ message: "There are 50 helpers already. Delete one first." });
    const inProject = await ada.call("helpers.save", { text: text("more"), projectId });
    await expect(ada.call("helpers.save", { id: inProject.id, projectId: null, text: text("more") })).rejects.toMatchObject({ message: "There are 50 helpers already. Delete one first." });
    expect(await ada.call("helpers.save", { id: inProject.id, text: text("more", "Better.") })).toMatchObject({ source: "project" });
  });
});

describe("helpers from several places", () => {
  it("with one name: that of the project goes before the person's, and that before the workspace's", async () => {
    put("docs.md", text("docs", "Workspace."));
    const strange = await one("docs");
    await ada.call("helpers.update", { id: strange.id, enabled: true, hash: strange.hash });
    expect(find("docs")?.brief).toBe("Workspace.");
    const own = await ada.call("helpers.save", { text: text("docs", "Person.") });
    const ofProject = await ada.call("helpers.save", { text: text("docs", "Project."), projectId });
    expect((await list()).map(({ source, shadowedBy }) => [source, shadowedBy])).toEqual([["project", null], ["user", "project"], ["workspace", "project"]]);
    expect(find("docs")?.brief).toBe("Project.");
    // One that is switched off hides nobody.
    await ada.call("helpers.update", { id: ofProject.id, enabled: false });
    expect((await list()).map(({ source, shadowedBy }) => [source, shadowedBy])).toEqual([["project", null], ["user", null], ["workspace", "user"]]);
    expect(find("docs")?.brief).toBe("Person.");
    await ada.call("helpers.delete", { id: own.id });
    expect(find("docs")?.brief).toBe("Workspace.");
    expect((await ada.call("helpers.list", {})).map(({ source }) => source)).toEqual([]);
  });

  it("are at most 20 in one conversation, those that are pinned first", async () => {
    const saved = [];
    for (let index = 10; index < 32; index++) saved.push(await ada.call("helpers.save", { text: text(`h${index}`) }));
    await ada.call("helpers.update", { id: saved.at(-1)?.id as string, pinned: true });
    const names = helpersOf(server.core.services).usable(space(), { projectId, workspaceId }).map(({ name }) => name);
    expect(names).toEqual(["h31", ...Array.from({ length: 19 }, (_, index) => `h${index + 10}`)]);
    expect(find("h31")).toBeDefined();
    expect(find("h29")).toBeUndefined();
  });

  it("leave nothing behind when their project or workspace is deleted", async () => {
    put("docs.md", text("docs"));
    const { id, hash } = await one("docs");
    await ada.call("helpers.update", { id, enabled: true, hash, notes: "Something." });
    await ada.call("helpers.save", { text: text("mine") });
    await ada.call("helpers.save", { text: text("ours"), projectId });
    expect(agreements()).toContain(`${workspaceId}/docs`);
    await ada.call("workspaces.delete", { id: workspaceId });
    await ada.call("projects.delete", { id: projectId, conversations: false });
    expect(rows().map(({ name }) => name)).toEqual(["mine"]);
    expect(agreements()).not.toContain(`${workspaceId}/docs`);
  });

  it("are never another person's", async () => {
    put("docs.md", text("docs"));
    const strange = await one("docs");
    const own = await ada.call("helpers.save", { text: text("mine") });
    const seen = bob.events.length;
    expect(await bob.call("helpers.list", {})).toEqual([]);
    for (const place of [{ projectId }, { workspaceId }]) await expect(bob.call("helpers.list", place)).rejects.toMatchObject({ code: "not-found" });
    await expect(bob.call("helpers.save", { text: text("x"), projectId })).rejects.toMatchObject({ code: "not-found" });
    for (const id of [own.id, strange.id]) {
      await expect(bob.call("helpers.read", { id })).rejects.toMatchObject({ code: "not-found" });
      await expect(bob.call("helpers.update", { id, enabled: true, hash: strange.hash })).rejects.toMatchObject({ code: "not-found" });
      await expect(bob.call("helpers.delete", { id })).rejects.toMatchObject({ code: "not-found" });
    }
    expect(helpersOf(server.core.services).find(spaceOf(server, "bob"), { projectId, workspaceId }, "mine")).toBeUndefined();
    await ada.call("helpers.save", { id: own.id, text: text("mine", "New.") });
    await expect.poll(() => ada.events.some(({ type }) => type === "helpers.changed")).toBe(true);
    expect(bob.events.slice(seen).filter(({ type }) => type === "helpers.changed")).toEqual([]);
  });
});

it("a memory that the assistant proposes still waits for the person", async () => {
  const { memories } = server.core.services;
  const { id: conversationId } = await ada.call("conversations.create", { kind: "chat" });
  expect(memories.propose(space(), { scope: "everywhere", projectId: null, text: "The user likes tea.", conversationId, untrusted: true, reason: "model" })).toBe("waiting");
  expect(await ada.call("memory.proposals", {})).toEqual([expect.objectContaining({ text: "The user likes tea.", conversationId })]);
});
