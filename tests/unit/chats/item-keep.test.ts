import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Services } from "../../../packages/core/src/server/services.ts";
import type { UserSpace } from "../../../packages/core/src/users/space.ts";
import { exportsOf, type Params } from "../../../packages/protocol/src/index.ts";
import { member } from "../../fixtures/assistant.ts";
import type { TestClient } from "../../fixtures/client.ts";
import { png } from "../../fixtures/pictures.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

const offered = mkdtempSync(join(tmpdir(), "nh-keep-"));
let server: TestServer;
let services: Services;
let ada: TestClient;
let bob: TestClient;
let space: UserSpace;
beforeAll(async () => {
  for (const name of ["papers", "locked"]) mkdirSync(join(offered, name));
  server = await startTestServer({ env: { NH_OFFERED_DIR: offered } });
  services = server.core.services;
  ada = await server.administrator();
  bob = await member(server, ada);
  space = services.spaces.get((await ada.call("server.info", {})).user.id);
}, 60_000);
afterAll(() => server.stop());

type To = Params<"panel.keep">["to"];
type Item = { conversationId: string; id: string };
const chat = async (more: Partial<Params<"conversations.create">> = {}) => (await ada.call("conversations.create", { kind: "chat", ...more })).id;
const make = async (more: Partial<Params<"panel.create">> = {}, conversationId?: string): Promise<Item> => {
  const item = await ada.call("panel.create", { conversationId: conversationId ?? (await chat()), type: "markdown", title: "Plan", content: "# Roses\n\nPlant them in March.", ...more });
  return { conversationId: item.conversationId, id: item.id };
};
const keep = (item: Item, to: To, more: Partial<Params<"panel.keep">> = {}) => ada.call("panel.keep", { ...item, format: "md", to, ...more });
const project = async (name = "Garden") => (await ada.call("projects.create", { name })).id;
const workspace = async () => (await ada.call("workspaces.create", { kind: "scratch", name: "Site" })).id;
const inside = (id: string, path = "") => join(services.workspaceManager.folder(space, id), path);
const filesOf = (id: string) => services.projects.get(space, id).files;
const original = (projectId: string, name: string) => readFileSync(services.projects.original(space, projectId, filesOf(projectId).find((file) => file.name === name)?.id as string).path, "utf8");

describe("keeping an item in a project", () => {
  it("replaces nothing, also when it is kept twice at the same moment", async () => {
    const [item, projectId] = [await make(), await project()];
    expect(await keep(item, { projectId })).toEqual({ name: "Plan.md", lost: [] });
    await ada.call("panel.save", { ...item, baseHash: services.panel.stored(space, item.conversationId, item.id).hash, content: "Tulips." });
    expect((await Promise.all([keep(item, { projectId }), keep(item, { projectId })])).map(({ name }) => name).sort()).toEqual(["Plan (2).md", "Plan (3).md"]);
    expect(["Plan.md", "Plan (2).md", "Plan (3).md"].map((name) => original(projectId, name))).toEqual(["# Roses\n\nPlant them in March.", "Tulips.", "Tulips."]);
  });

  it("lets the assistant find its text there", async () => {
    const projectId = await project();
    await keep(await make(), { projectId });
    let found = "";
    server.model.script = ({ messages }) => {
      const last = messages.at(-1);
      if (last?.role !== "tool") return { calls: [{ name: "find", args: { kind: "knowledge", query: "when to plant roses" } }] };
      found = String(last.content);
      return { text: "In March." };
    };
    await ada.say(await chat({ projectId }), "when do I plant them?");
    expect(found).toContain("Plan.md");
    expect(found).toContain("Plant them in March.");
  });
});

describe("keeping an item in a workspace", () => {
  it("replaces nothing, makes the folder, and tells the person's open pages", async () => {
    const [item, workspaceId] = [await make(), await workspace()];
    const into = (folder: string) => keep(item, { workspaceId, folder });
    expect(await into("docs")).toEqual({ name: "Plan.md", lost: [] });
    writeFileSync(inside(workspaceId, "docs/Plan.md"), "mine");
    expect((await Promise.all([into("docs"), into("/workspace/docs/")])).map(({ name }) => name).sort()).toEqual(["Plan (2).md", "Plan (3).md"]);
    expect((await into("")).name).toBe("Plan.md");
    expect(readdirSync(inside(workspaceId)).sort()).toEqual(["Plan.md", "docs"]);
    expect(["docs/Plan.md", "docs/Plan (2).md"].map((path) => readFileSync(inside(workspaceId, path), "utf8"))).toEqual(["mine", "# Roses\n\nPlant them in March."]);
    const told = () => ada.events.flatMap((event) => (event.type === "workspace.files" && event.id === workspaceId ? event.paths : []));
    await expect.poll(() => told().toSorted()).toEqual(["Plan.md", "docs/Plan (2).md", "docs/Plan (3).md", "docs/Plan.md"]);
    expect(bob.events.some((event) => event.type === "workspace.files")).toBe(false);
  });

  it("is refused outside it and for a name that can run something later, and writes nothing", async () => {
    const [item, workspaceId] = [await make(), await workspace()];
    for (const folder of ["../x", "a/../../x", ".git", ".agents", "/workspace/.claude"]) await expect(keep(item, { workspaceId, folder }), folder).rejects.toMatchObject({ code: "refused" });
    const settings = await make({ type: "code", title: ".mcp.json", language: "json", content: "{}" });
    await expect(keep(settings, { workspaceId, folder: "" }, { format: "source" })).rejects.toMatchObject({ code: "refused", message: ".mcp.json is protected and cannot be changed." });
    expect(readdirSync(inside(workspaceId))).toEqual([]);
  });

  it("of the server's machine works only when it may be changed there, and only while the person may use it", async () => {
    const adaId = space.id;
    const open = async (name: string, writable: boolean) => {
      await ada.confirmed("folders.save", { name, writable, people: [adaId] });
      return (await ada.call("workspaces.create", { name, kind: "offered", offered: name })).id;
    };
    const item = await make();
    writeFileSync(join(offered, "papers/Plan.md"), "mine");
    const papers = await open("papers", true);
    expect((await keep(item, { workspaceId: papers, folder: "" })).name).toBe("Plan (2).md");
    expect(readFileSync(join(offered, "papers/Plan.md"), "utf8")).toBe("mine");
    await expect(keep(item, { workspaceId: await open("locked", false), folder: "" })).rejects.toMatchObject({ code: "refused" });
    await ada.confirmed("folders.save", { name: "papers", writable: true, people: [] });
    await expect(keep(item, { workspaceId: papers, folder: "" })).rejects.toMatchObject({ code: "not-found" });
    expect([readdirSync(join(offered, "papers")).sort(), readdirSync(join(offered, "locked"))]).toEqual([["Plan (2).md", "Plan.md"], []]);
  });
});

describe("the file that is kept", () => {
  it("can have every kind that this server makes of such an item, or be its text as it is", async () => {
    const { exports = [] } = await ada.call("server.info", {});
    const contents = { markdown: "# Roses", slides: "# Roses\n\n---\n\n# Tulips" };
    for (const type of ["markdown", "slides"] as const) {
      const [item, projectId] = [await make({ type, content: contents[type] }), await project()];
      const formats = [...exportsOf[type].filter((format) => exports.includes(format)), "source" as const];
      expect(formats).toContain("md");
      for (const format of formats) await keep(item, { projectId }, { format });
      expect(filesOf(projectId)).toHaveLength(formats.length);
      expect(original(projectId, "Plan (2).md")).toBe(contents[type]);
    }
    const code = await make({ type: "code", title: "Größe", language: "python", content: "print(1)" });
    const workspaceId = await workspace();
    expect(await keep(code, { workspaceId, folder: "" }, { format: "source" })).toEqual({ name: "Größe.py", lost: [] });
    expect(readFileSync(inside(workspaceId, "Größe.py"), "utf8")).toBe("print(1)");
    await expect(keep(code, { workspaceId, folder: "" })).rejects.toMatchObject({ code: "invalid", message: expect.stringContaining("cannot be made") });
    const [plan, picture] = [await make(), png(2, 2).toString("base64")];
    await keep(plan, { workspaceId, folder: "" }, { pictures: [picture], paper: "letter" });
    await expect(keep(plan, { workspaceId, folder: "" }, { pictures: ["%%%"] })).rejects.toMatchObject({ code: "invalid", message: expect.stringContaining("PNG") });
  });

  it("stays when the incognito chat it came from is closed", async () => {
    const conversationId = await chat({ incognito: true });
    const [item, projectId, workspaceId] = [await make({ title: "Secret" }, conversationId), await project(), await workspace()];
    await keep(item, { projectId });
    await keep(item, { workspaceId, folder: "" });
    await ada.call("conversations.delete", { id: conversationId });
    await expect(keep(item, { projectId })).rejects.toMatchObject({ code: "not-found" });
    expect(original(projectId, "Secret.md")).toContain("March");
    expect(readFileSync(inside(workspaceId, "Secret.md"), "utf8")).toContain("March");
  });

  it("is not written when the person has no room left", async () => {
    const [item, projectId, workspaceId] = [await make({ content: "x".repeat(900_000) }), await project(), await workspace()];
    await make({ content: "y".repeat(900_000) });
    const { limits } = await ada.call("server.settings", {});
    await ada.confirmed("server.updateSettings", { limits: { ...limits, personBytes: 1_000_000 } });
    try { for (const to of [{ projectId }, { workspaceId, folder: "" }]) for (const format of ["md", "source"] as const) await expect(keep(item, to, { format })).rejects.toThrow(/may use/); }
    finally { await ada.confirmed("server.updateSettings", { limits }); }
    expect([filesOf(projectId), readdirSync(inside(workspaceId))]).toEqual([[], []]);
    expect((await keep(item, { workspaceId, folder: "" })).name).toBe("Plan.md");
  });

  it("neither comes from nor goes into another person's things", async () => {
    const [item, projectId, workspaceId] = [await make(), await project(), await workspace()];
    const own = await bob.call("panel.create", { type: "markdown", title: "His", content: "x" });
    const his = await bob.call("projects.create", { name: "His" });
    const missing = { code: "not-found" };
    await expect(bob.call("panel.keep", { ...item, format: "md", to: { projectId: his.id } })).rejects.toMatchObject(missing);
    for (const to of [{ projectId }, { workspaceId, folder: "" }]) for (const format of ["md", "source"] as const) await expect(bob.call("panel.keep", { conversationId: own.conversationId, id: own.id, format, to })).rejects.toMatchObject(missing);
    expect([filesOf(projectId), readdirSync(inside(workspaceId))]).toEqual([[], []]);
  });
});
