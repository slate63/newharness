import { strToU8, zipSync } from "../../../packages/core/node_modules/fflate/esm/browser.js";
import { afterEach, describe, expect, it } from "vitest";
import { TestClient } from "../../fixtures/client.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

const running: TestServer[] = [];
afterEach(async () => { await Promise.all(running.splice(0).map((server) => server.stop())); });
async function three(sharing = true) {
  const server = await startTestServer();
  running.push(server);
  const ada = await server.administrator();
  const join = async (username: string) => {
    const { code } = await ada.confirmed("users.invite", { role: "member" });
    const client = new TestClient(server.port);
    await client.signIn("invitation", { code, username, password: client.password });
    await client.connect();
    return client;
  };
  const [ben, cleo] = [await join("ben"), await join("cleo")];
  if (sharing) await ada.confirmed("server.updateSettings", { sharing: "people" });
  return { server, ada, ben, cleo };
}
const file = (name: string, text: string, more = "") => `---\nname: ${name}\ndescription: Does ${name}\n${more}---\n${text}\n`;
const helperOf = async (client: TestClient, name: string) => (await client.call("helpers.list", {})).find((each) => each.name === name);
const skillOf = async (client: TestClient, name: string) => (await client.call("skills.list", {})).find((each) => each.name === name && each.source === "user");
const install = async (client: TestClient, name: string, files: Record<string, string | Uint8Array>) => {
  const { status, body } = await client.http("POST", `/api/skill?name=${name}.zip`, Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([path, text]) => [`${name}/${path}`, typeof text === "string" ? strToU8(text) : text])))));
  if (status !== 200) throw new Error(body);
  return client.confirmed("skills.install", { stagingId: (JSON.parse(body) as { stagingId: string }).stagingId });
};

describe("offers of helpers", () => {
  it("for everybody work with sharing off, start switched off, and go off again when they change", async () => {
    const { ada, ben, cleo } = await three(false);
    const { id } = await ada.call("helpers.save", { text: file("notes", "First.") });
    await expect(ada.call("offers.save", { kind: "helper", id, forAll: false })).rejects.toThrow("Sharing is switched off");
    const offer = await ada.call("offers.save", { kind: "helper", id, forAll: true });
    expect((await ada.call("helpers.list", {})).length).toBe(1);
    const seen = await helperOf(ben, "notes");
    expect(seen).toMatchObject({ source: "everyone", enabled: false, placeId: offer.id });
    await expect(ben.call("helpers.update", { id: seen!.id, enabled: true })).rejects.toThrow("Look at it again");
    const { hash, text } = await ben.call("helpers.read", { id: seen!.id });
    expect(text).toContain("First.");
    await ben.call("helpers.update", { id: seen!.id, enabled: true, hash });
    await ben.call("helpers.update", { id: seen!.id, notes: "mine" });
    expect(await helperOf(ben, "notes")).toMatchObject({ enabled: true, notes: "mine" });
    expect(await helperOf(cleo, "notes")).toMatchObject({ enabled: false, notes: "" });
    await ada.call("helpers.save", { id, text: file("notes", "Second.") });
    expect(await helperOf(ben, "notes")).toMatchObject({ enabled: true });
    await ada.call("offers.save", { kind: "helper", id, forAll: true });
    expect(await helperOf(ben, "notes")).toMatchObject({ enabled: false, changed: true });
    await ada.call("offers.withdraw", { id: offer.id });
    expect(await helperOf(ben, "notes")).toBeUndefined();
    await ada.call("offers.save", { kind: "helper", id, forAll: true });
    expect(await helperOf(ben, "notes")).toMatchObject({ enabled: false, notes: "" });
  }, 60_000);

  it("are taken as shown, keep notes and place, and never replace another", async () => {
    const { ada, ben, cleo, server } = await three();
    const more = "# a remark\nModel: Office/x\ncolour: red\n";
    const { id } = await ada.call("helpers.save", { text: file("notes", "First.\nSame.", more) });
    const offer = await ada.call("offers.save", { kind: "helper", id, forAll: false });
    expect(await helperOf(ben, "notes")).toBeUndefined();
    const read = await ben.call("offers.read", { id: offer.id });
    expect(read.text).toMatch(/# a remark\nModel: inherit\ncolour: red\n---\nFirst\.\nSame\.\n$/);
    expect(read.warnings.join()).toContain("cannot choose a connection");
    expect(read.diff).toBe("");
    await expect(ada.call("offers.add", { id: offer.id, hash: read.hash })).rejects.toThrow("You offer this yourself.");
    // Somebody has one of that name.
    await cleo.call("helpers.save", { text: file("notes", "Cleo's own.") });
    await expect(cleo.call("offers.add", { id: offer.id, hash: read.hash })).rejects.toThrow("There is a helper named notes already.");
    await ben.call("offers.add", { id: offer.id, hash: read.hash });
    expect((await ben.call("offers.list", {}))[0]).toMatchObject({ added: true, mine: false, by: "ada" });
    const copy = await helperOf(ben, "notes");
    const project = await ben.call("projects.create", { name: "P" });
    await ben.call("helpers.save", { id: copy!.id, projectId: project.id, text: read.text.replace("First.", "Ben's.") });
    await ben.call("helpers.update", { id: copy!.id, notes: "kept" });
    await ada.call("helpers.save", { id, text: file("notes", "Second.\nSame.", more) });
    await ada.call("offers.save", { kind: "helper", id, forAll: false });
    const inProject = async () => (await ben.call("helpers.list", { projectId: project.id })).find((each) => each.name === "notes");
    expect(await inProject()).toMatchObject({ offer: { newer: true }, source: "project" });
    const next = await ben.call("offers.read", { id: offer.id });
    expect(next.diff).toMatch(/-Ben's\.\n\+Second\./);
    await ben.call("offers.add", { id: offer.id, hash: next.hash });
    expect(await inProject()).toMatchObject({ id: copy!.id, offer: { newer: false }, source: "project", notes: "kept" });
    expect((await ben.call("helpers.read", { id: copy!.id })).text).toBe(next.text);
    // Its report and notes stay a stranger's.
    const { helpersOf } = await import("../../../packages/core/src/helpers/own.ts");
    const { services } = server.core;
    const space = services.spaces.get(services.accounts.users().find(({ username }) => username === "ben")!.id);
    expect(helpersOf(services).find(space, { projectId: project.id }, "notes")).toMatchObject({ outside: true });
    // A key adds a helper and offers none.
    const { key } = await ben.confirmed("apiKeys.create", { name: "k", access: "change" });
    const post = (method: string, params: object) => fetch(`http://localhost:${server.port}/api/v1/${method}`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ params }) });
    expect((await post("offers.list", {})).status).toBe(200);
    expect((await post("offers.save", { kind: "helper", id: copy!.id, forAll: false })).status).toBe(403);
    // Sharing off hides it and its news; an account that goes takes its offers along.
    await ada.confirmed("server.updateSettings", { sharing: "off" });
    expect(await ben.call("offers.list", {})).toEqual([]);
    expect(await inProject()).toMatchObject({ offer: null });
    expect(await ada.call("offers.list", {})).toHaveLength(1);
    await ada.confirmed("server.updateSettings", { sharing: "people" });
    const cleos = (await cleo.call("helpers.list", {}))[0]!;
    await cleo.call("offers.save", { kind: "helper", id: cleos.id, forAll: false });
    expect(await ben.call("offers.list", {})).toHaveLength(2);
    await ada.confirmed("users.delete", { id: (await cleo.call("server.info", {})).user.id, username: "cleo" });
    expect(await ben.call("offers.list", {})).toHaveLength(1);
    expect(server.log.filter((line) => /Error/.test(line))).toEqual([]);
  }, 60_000);
});

describe("offers of skills", () => {
  it("carry every file, need the password, show what differs and replace no other", async () => {
    const { ada, ben, cleo, server } = await three();
    const main = (text: string) => file("tidy", text);
    const skill = await install(ada, "tidy", { "SKILL.md": main("One."), "scripts/run.py": "print(1)\n", "old.txt": "old\n", "pic.png": new Uint8Array([0, 1, 2]) });
    const offer = await ada.call("offers.save", { kind: "skill", id: skill.id, forAll: true });
    const read = await ben.call("offers.read", { id: offer.id });
    expect(read.files.map(({ path, text, change }) => [path, text, change])).toEqual([["old.txt", "old\n", "new"], ["pic.png", null, "new"], ["scripts/run.py", "print(1)\n", "new"]]);
    await expect(ben.call("offers.add", { id: offer.id, hash: read.hash })).rejects.toMatchObject({ code: "password-required" });
    await install(cleo, "tidy", { "SKILL.md": main("Cleo's.") });
    await expect(cleo.confirmed("offers.add", { id: offer.id, hash: read.hash })).rejects.toThrow("You already have a skill named tidy. Uninstall it first.");
    await ben.confirmed("offers.add", { id: offer.id, hash: read.hash });
    const copy = await skillOf(ben, "tidy");
    expect(copy).toMatchObject({ enabled: true, offer: { id: offer.id, newer: false } });
    expect((await ben.call("skills.contents", { id: copy!.id })).map(({ path }) => path).sort()).toEqual(["SKILL.md", "old.txt", "pic.png", "scripts/run.py"]);
    await ben.call("skills.update", { id: copy!.id, enabled: false, pinned: true });
    const again = await install(ada, "tidy", { "SKILL.md": main("Two."), "scripts/run.py": "print(2)\n", "pic.png": new Uint8Array([0, 1, 2]), "new.txt": "n" });
    await ada.call("offers.save", { kind: "skill", id: again.id, forAll: false });
    expect(await skillOf(ben, "tidy")).toMatchObject({ enabled: false, pinned: true, offer: { newer: true } });
    const next = await ben.call("offers.read", { id: offer.id });
    expect(next.files.map(({ path, change }) => [path, change])).toEqual([["new.txt", "new"], ["old.txt", "removed"], ["pic.png", "same"], ["scripts/run.py", "changed"]]);
    expect(next.diff).toMatch(/-One\.\n\+Two\./);
    expect(next.files[3]?.diff).toMatch(/-print\(1\)\n\+print\(2\)/);
    await ben.confirmed("offers.add", { id: offer.id, hash: next.hash });
    expect(await skillOf(ben, "tidy")).toMatchObject({ enabled: false, pinned: true, offer: { newer: false } });
    expect((await ben.call("skills.contents", { id: copy!.id })).map(({ path }) => path).sort()).toEqual(["SKILL.md", "new.txt", "pic.png", "scripts/run.py"]);
    // A skill of their own put in its place is no copy any more.
    await install(ben, "tidy", { "SKILL.md": main("Ben's.") });
    expect(await skillOf(ben, "tidy")).toMatchObject({ offer: null });
    const large = await install(ada, "large", { "SKILL.md": file("large", "x"), "a.bin": Uint8Array.from({ length: 6_000_000 }, () => Math.random() * 256) });
    await expect(ada.call("offers.save", { kind: "skill", id: large.id, forAll: false })).rejects.toThrow("at most 5 MB");
    const bundled = (await ada.call("skills.list", {})).find(({ source }) => source === "bundled");
    await expect(ada.call("offers.save", { kind: "skill", id: bundled!.id, forAll: false })).rejects.toThrow("You did not add this skill");
    expect(server.log.filter((line) => /Error/.test(line))).toEqual([]);
  }, 60_000);
});
