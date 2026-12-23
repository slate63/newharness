import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readConfig } from "../../../apps/server/src/config.ts";
import { OfferedFolders } from "../../../packages/core/src/folders/offered.ts";
import { Store } from "../../../packages/core/src/storage/database.ts";
import { member, start } from "../../fixtures/assistant.ts";
import type { TestClient } from "../../fixtures/client.ts";
import { startTestServer } from "../../fixtures/server.ts";

const gone = "The folder is not there. Is it still mounted?";
const own = "This folder holds the server's own data, or lies in it. Mount another one.";
const locked: string[] = [];
afterEach(() => { for (const folder of locked.splice(0)) chmodSync(folder, 0o755); });
/** A user who is root may do everything, so what the rights forbid cannot be seen. */
const asRoot = process.getuid?.() === 0;

let stores = 0;
/** The folders themselves, without a server. `at` is where they are mounted. */
function folders(options: { mountinfo?: (at: string) => string; ownPlaces?: (at: string) => string[] } = {}) {
  const at = realpathSync(mkdtempSync(join(tmpdir(), "nh-off-")));
  const root = join(at, "offered");
  mkdirSync(root);
  mkdirSync(join(at, "data"));
  const db = new Store({ kind: "embedded", folder: null, prefix: `offered${process.pid}x${stores++}_` }).server;
  const offered = new OfferedFolders({ db, root, ownPlaces: options.ownPlaces?.(at) ?? [join(at, "data")], mountinfo: () => options.mountinfo?.(at) });
  const make = (...names: string[]) => { for (const name of names) mkdirSync(join(root, name), { recursive: true }); };
  return { at, root, db, offered, make };
}
const mounts = (...lines: [device: string, root: string, point: string][]) => lines.map(([device, root, point], index) => `${index + 9} 1 ${device} ${root} ${point} rw - ext4 /dev/x rw\n`).join("");

describe("folders below the place where they are mounted", () => {
  it("are listed by name, without links, files and what a NAS keeps for itself", () => {
    const { at, root, offered, make } = folders();
    make("papers", "music", ".hidden", "@eaDir", "#recycle", "x".repeat(101), "line\nend", "turned\u202eround", "Fotos 2026");
    writeFileSync(join(root, "file.txt"), "");
    symlinkSync(join(at, "data"), join(root, "link"));
    const { found, more, folders: listed } = offered.list();
    expect(listed.map(({ name }) => name)).toEqual(["Fotos 2026", "music", "papers"]);
    expect({ found, more }).toEqual({ found: true, more: false });
    expect(listed[2]).toEqual({ name: "papers", state: "ready", problem: "", writable: false, people: [], empty: true, version: 0 });
    for (const name of ["link", "file.txt", ".hidden", "@eaDir", "..", ".", "papers/x", "line\nend"]) expect(() => offered.save({ name, writable: false, people: ["p1"] }), name).toThrow(gone);
  });

  it("are at most fifty, and one that is offered always stands among them", () => {
    const { offered, make } = folders();
    make(...Array.from({ length: 50 }, (_, index) => `f${String(index).padStart(2, "0")}`));
    expect(offered.list()).toMatchObject({ more: false, folders: { length: 50 } });
    make("z");
    expect(offered.list()).toMatchObject({ more: true, folders: { length: 50 } });
    expect(offered.list().folders.at(-1)?.name).toBe("f49");
    offered.save({ name: "z", writable: false, people: ["p1"] });
    expect(offered.list()).toMatchObject({ more: true, folders: { length: 50 } });
    expect(offered.list().folders.at(-1)).toMatchObject({ name: "z", people: ["p1"] });
  });

  it("are none when nothing is mounted, which is no error", () => {
    const { root, offered } = folders();
    expect(offered.list()).toEqual({ found: false, more: false, folders: [] });
    rmSync(root, { recursive: true });
    expect(offered.list()).toEqual({ found: false, more: false, folders: [] });
    expect(offered.mine("p1")).toEqual([]);
    expect(offered.stopOwn()).toEqual([]);
  });
});

describe("one offered folder", () => {
  it("is there for the people on its list alone, with the right they were given", () => {
    const { root, offered, make } = folders();
    make("papers");
    offered.save({ name: "papers", writable: true, people: ["p1", "p2", "p1"] });
    expect(offered.place("p1", "papers")).toEqual({ name: "papers", host: join(root, "papers"), writable: true });
    expect(offered.mine("p2")).toEqual([{ name: "papers", host: join(root, "papers"), writable: true, problem: "" }]);
    for (const name of ["papers", "nothing", "../data"]) expect(() => offered.place("p3", name), name).toThrow(expect.objectContaining({ code: "not-found", message: "That folder no longer exists." }));
    expect(offered.mine("p3")).toEqual([]);
    offered.save({ name: "papers", writable: false, people: ["p2"] });
    expect(() => offered.place("p1", "papers")).toThrow("That folder no longer exists.");
    expect(offered.place("p2", "papers").writable).toBe(false);
    expect(offered.list().folders[0]).toMatchObject({ people: ["p2"], version: 2 });
  });

  it("is not there once it was replaced by a link, renamed or unmounted, and its entry stays", () => {
    const { at, root, offered, make } = folders();
    make("papers");
    offered.save({ name: "papers", writable: true, people: ["p1", "p2"] });
    renameSync(join(root, "papers"), join(at, "elsewhere"));
    expect(() => offered.place("p1", "papers")).toThrow(gone);
    symlinkSync(join(at, "elsewhere"), join(root, "papers"));
    expect(() => offered.place("p1", "papers")).toThrow(gone);
    // Not even a link into the server's own data makes the entry go away: the folder is only not there.
    rmSync(join(root, "papers"));
    symlinkSync(join(at, "data"), join(root, "papers"));
    expect(() => offered.place("p1", "papers")).toThrow(gone);
    expect(offered.stopOwn()).toEqual([]);
    expect(offered.mine("p1")).toEqual([{ name: "papers", host: join(root, "papers"), writable: true, problem: gone }]);
    expect(offered.list().folders).toMatchObject([{ name: "papers", state: "gone", problem: gone, people: ["p1", "p2"] }]);
    // A right can always be taken away, but not given.
    expect(() => offered.save({ name: "papers", writable: true, people: ["p1", "p2", "p3"] })).toThrow(gone);
    expect(offered.save({ name: "papers", writable: true, people: ["p2"] })).toMatchObject({ state: "gone", people: ["p2"] });
    expect(() => offered.save({ name: "papers", writable: true, people: ["p1", "p2"] })).toThrow(gone);
    offered.save({ name: "papers", writable: true, people: [] });
    expect(offered.list().folders).toEqual([]);
  });

  it("leaves everything in the folder as it is, whatever is saved", () => {
    const { root, offered, make } = folders();
    make("papers/sub");
    writeFileSync(join(root, "papers", "a.txt"), "a");
    expect(offered.save({ name: "papers", writable: true, people: ["p1"] }).empty).toBe(false);
    offered.save({ name: "papers", writable: false, people: ["p1"] });
    offered.removePerson("p1");
    expect(readdirSync(join(root, "papers")).sort()).toEqual(["a.txt", "sub"]);
    expect(offered.list().folders).toMatchObject([{ name: "papers", people: [], version: 0 }]);
  });

  it.skipIf(asRoot)("is offered for changing only where the server may write, and at all only where it may read", () => {
    const { root, offered, make } = folders();
    make("papers", "secret");
    const papers = join(root, "papers");
    const secret = join(root, "secret");
    locked.push(papers, secret);
    chmodSync(papers, 0o555);
    chmodSync(secret, 0o000);
    expect(() => offered.save({ name: "papers", writable: true, people: ["p1"] })).toThrow("The server may not write here. Check the folder's rights.");
    expect(offered.list().folders[0]).toMatchObject({ name: "papers", people: [], state: "ready" });
    expect(offered.save({ name: "papers", writable: false, people: ["p1"] })).toMatchObject({ state: "ready" });
    const unread = `The server may not read this folder. Give user ${process.getuid?.()}:${process.getgid?.()} the right to it on the machine.`;
    expect(() => offered.save({ name: "secret", writable: false, people: ["p1"] })).toThrow(unread);
    expect(offered.list().folders[1]).toMatchObject({ name: "secret", state: "no-read", problem: unread });
    // Rights that are lost later are said, and what can be read stays readable.
    chmodSync(papers, 0o755);
    offered.save({ name: "papers", writable: true, people: ["p1"] });
    chmodSync(papers, 0o555);
    expect(offered.list().folders[0]).toMatchObject({ state: "no-write", problem: "The server may not write here. Check the folder's rights.", writable: true });
    expect(offered.place("p1", "papers").writable).toBe(true);
    chmodSync(papers, 0o000);
    expect(() => offered.place("p1", "papers")).toThrow(unread);
  });
});

describe("the server's own data", () => {
  const person = { writable: false, people: ["p1"] };
  it("cannot be offered: not as it is, not from above and not from within", () => {
    const { at, root, offered, make } = folders({ ownPlaces: (place) => [join(place, "offered", "all", "nh", "data"), join(place, "offered", "keys", "server.key"), join(place, "link.key"), join(place, "offered", "run", "not", "yet")] });
    make("all/nh/data", "keys", "certs", "run", "papers");
    symlinkSync(join(root, "certs", "real.key"), join(at, "link.key"));
    writeFileSync(join(root, "certs", "real.key"), "");
    for (const name of ["all", "keys", "certs", "run"]) expect(() => offered.save({ name, ...person }), name).toThrow(expect.objectContaining({ code: "refused", message: own }));
    expect(offered.list().folders.map(({ name, state }) => [name, state])).toEqual([["all", "own"], ["certs", "own"], ["keys", "own"], ["papers", "ready"], ["run", "own"]]);
    expect(offered.save({ name: "papers", ...person })).toMatchObject({ state: "ready" });
    const inside = folders({ ownPlaces: (place) => [place] });
    inside.make("papers");
    expect(() => inside.offered.save({ name: "papers", ...person })).toThrow(own);
  });

  it("is recognised when the same folder of the machine is mounted under another name", () => {
    const { offered, make } = folders({ mountinfo: (at) => mounts(["0:40", "/", "/"], ["8:3", "/volume1/docker", join(at, "offered/docker")], ["8:3", "/volume1/papers", join(at, "offered/papers")], ["8:3", "/volume1/docker/nh/data", join(at, "data")]) });
    make("docker", "papers");
    expect(() => offered.save({ name: "docker", ...person })).toThrow(own);
    expect(offered.save({ name: "papers", ...person })).toMatchObject({ state: "ready" });
  });

  it("is recognised in what is mounted below the folder, and below the server's own", () => {
    const nested = (at: string) => mounts(["0:40", "/", "/"], ["8:3", "/volume1", join(at, "offered/all")], ["0:52", "/nh", join(at, "offered/all/docker")], ["0:52", "/nh", join(at, "data")]);
    const above = folders({ mountinfo: nested });
    above.make("all");
    expect(() => above.offered.save({ name: "all", ...person })).toThrow(own);
    const below = folders({ mountinfo: (at) => mounts(["0:40", "/", "/"], ["8:3", "/nh", join(at, "data")], ["8:4", "/disk/files", join(at, "data/files")], ["8:4", "/disk", join(at, "offered/disk")]) });
    below.make("disk");
    expect(() => below.offered.save({ name: "disk", ...person })).toThrow(own);
  });

  it("includes a key file inside a mounted folder", () => {
    const { offered, make } = folders({
      ownPlaces: (at) => [join(at, "data"), join(at, "certificates/server.key")],
      mountinfo: (at) => mounts(["0:40", "/", "/"], ["8:3", "/volume1", join(at, "offered/all")], ["8:3", "/volume1/keys/server.key", join(at, "certificates/server.key")]),
    });
    make("all");
    expect(() => offered.save({ name: "all", ...person })).toThrow(own);
  });

  it("switches a folder off when it turns out to hold some at a start", () => {
    let same = false;
    const { offered, make } = folders({ mountinfo: (at) => mounts(["0:40", "/", "/"], ["8:3", "/a", join(at, "offered/papers")], ["8:3", same ? "/a/nh" : "/b", join(at, "data")]) });
    make("papers", "music");
    for (const name of ["papers", "music"]) offered.save({ name, ...person });
    expect(offered.stopOwn()).toEqual([]);
    same = true;
    expect(offered.mine("p1")).toContainEqual(expect.objectContaining({ name: "papers", problem: own }));
    expect(() => offered.save({ name: "papers", ...person })).toThrow(own);
    expect(offered.stopOwn()).toEqual(["papers"]);
    expect(offered.mine("p1").map(({ name }) => name)).toEqual(["music"]);
  });
});

describe("the settings of the server", () => {
  const read = (env: Record<string, string>) => { const result = readConfig(env); if (!result.ok) throw new Error(result.reason); return result.config.core; };
  it("name the place of the folders, and everything of the server's own", () => {
    expect(read({})).toMatchObject({ offeredDir: "/offered" });
    expect(read({}).ownPlaces).toEqual(expect.arrayContaining(["/data", "/workspaces", "/database", "/run/newharness", "/tmp/newharness-database"]));
    const files = mkdtempSync(join(tmpdir(), "nh-own-"));
    const named = Object.fromEntries(["NH_KEY_FILE", "NH_CERT_FILE", "NH_DATABASE_PASSWORD_FILE", "NH_DATABASE_CA_FILE"].map((name) => [name, join(files, name)]));
    for (const file of Object.values(named)) writeFileSync(file, "x");
    const config = read({ ...named, NH_PUBLIC_URL: "https://chat.example.org", NH_DATABASE: "external", NH_DATABASE_HOST: "db.lan", NH_OFFERED_DIR: "/mnt/shared", NH_DATA_DIR: "/a", NH_WORKSPACES_DIR: "/b" });
    expect(config.offeredDir).toBe("/mnt/shared");
    // The files themselves, and not the folder they lie in.
    expect([...config.ownPlaces].sort()).toEqual(["/a", "/b", "/run/newharness", ...Object.values(named)].sort());
    expect(read({ NH_DATABASE: "embedded", NH_DATABASE_DIR: "/c" }).ownPlaces).toContain("/c");
  });
});

describe("offering a folder to people", () => {
  const idOf = async (client: TestClient) => (await client.call("server.info", {})).user.id;
  async function server() {
    const root = mkdtempSync(join(tmpdir(), "nh-offered-"));
    for (const name of ["papers", "zanzibar"]) mkdirSync(join(root, name));
    const started = await start({ env: { NH_OFFERED_DIR: root } });
    const bob = await member(started.server, started.ada);
    return { ...started, root, bob, bobId: await idOf(bob), adaId: await idOf(started.ada) };
  }
  const told = (client: TestClient) => client.events.filter((event) => event.type === "folders.changed").length;

  it("takes an administrator and the password, and gives the folder to the people named and nobody else", async () => {
    const { ada, bob, bobId, server: running } = await server();
    const { core } = running;
    const eve = await member(running, ada, "eve");
    const papers = { name: "papers", writable: true, people: [bobId] };
    await expect(bob.call("folders.list", {})).rejects.toMatchObject({ code: "refused" });
    await expect(bob.confirmed("folders.save", papers)).rejects.toMatchObject({ code: "refused" });
    await expect(ada.call("folders.save", papers)).rejects.toMatchObject({ code: "password-required" });
    expect((await ada.call("folders.list", {})).folders.map(({ people }) => people)).toEqual([[], []]);
    expect(await ada.confirmed("folders.save", papers)).toEqual({ name: "papers", state: "ready", problem: "", writable: true, people: [bobId], empty: true, version: 1 });
    expect(await bob.call("folders.mine", {})).toEqual([{ name: "papers", writable: true, problem: "", workspaceId: null }]);
    expect(await ada.call("folders.mine", {})).toEqual([]);
    expect(await eve.call("folders.mine", {})).toEqual([]);
    await expect.poll(() => [told(ada), told(bob)]).toEqual([1, 1]);
    await expect(ada.confirmed("folders.save", { name: "papers", writable: true, people: [bobId, "nobody"] })).rejects.toMatchObject({ code: "not-found", message: "That account no longer exists." });
    // Whoever is taken off the list is told, and has it no more.
    await ada.confirmed("folders.save", { name: "papers", writable: false, people: [await idOf(ada)] });
    expect(await bob.call("folders.mine", {})).toEqual([]);
    await expect.poll(() => told(bob)).toBe(2);
    await ada.confirmed("folders.save", { name: "papers", writable: false, people: [] });
    await ada.confirmed("folders.save", { name: "papers", writable: false, people: [] });
    await expect.poll(() => told(ada)).toBe(3);
    expect(told(bob)).toBe(2);
    expect(told(eve)).toBe(0);
    const audit = (await ada.call("server.audit", {})).filter(({ action }) => /folder/.test(action)).map(({ user, action, detail }) => [user, action, detail]);
    expect(audit).toHaveLength(3);
    expect(audit).toEqual(expect.arrayContaining([["ada", "offered a folder", "papers, may change, 1 people"], ["ada", "offered a folder", "papers, read only, 1 people"], ["ada", "stopped offering a folder", "papers"]]));
    expect(core.services.db.all("SELECT * FROM offered_folders")).toEqual([]);
  });

  it("is refused to an API key, also one of an administrator", async () => {
    const { ada, server: { port }, bobId } = await server();
    const { key } = await ada.confirmed("apiKeys.create", { name: "k", access: "change" });
    const ask = (method: string, params: object) => fetch(`http://localhost:${port}/api/v1/${method}`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ params, confirm: { password: ada.password } }) });
    expect((await ask("folders.list", {})).status).toBe(403);
    expect((await ask("folders.save", { name: "papers", writable: false, people: [bobId] })).status).toBe(403);
    expect((await ask("folders.mine", {})).status).toBe(200);
  });

  it("ends for a person whose account is deleted, and the files stay", async () => {
    const { ada, adaId, bobId, root } = await server();
    writeFileSync(join(root, "papers", "a.txt"), "a");
    await ada.confirmed("folders.save", { name: "papers", writable: true, people: [bobId, adaId] });
    await ada.confirmed("folders.save", { name: "zanzibar", writable: true, people: [bobId] });
    await ada.confirmed("users.delete", { id: bobId, username: "bob" });
    expect((await ada.call("folders.list", {})).folders.map(({ name, people }) => [name, people])).toEqual([["papers", [adaId]], ["zanzibar", []]]);
    expect(existsSync(join(root, "papers", "a.txt"))).toBe(true);
  });

  it("is checked again at a start, which works as before without any folder", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nh-again-"));
    const root = join(dir, "offered");
    for (const name of ["papers", "music"]) mkdirSync(join(root, name), { recursive: true });
    const env = { NH_OFFERED_DIR: root, NH_DATABASE_DIR: join(dir, "database") };
    const first = await startTestServer({ dir, env });
    const { db, accounts } = first.core.services;
    const ada = await first.administrator();
    for (const name of ["papers", "music"]) await ada.confirmed("folders.save", { name, writable: false, people: [accounts.users()[0]?.id as string] });
    const names = () => db.all("SELECT name FROM offered_folders ORDER BY name").map(({ name }) => name);
    expect(names()).toEqual(["music", "papers"]);
    await first.stop();
    // From now on the workspaces lie in one of them, as after a mistake in the command that starts the container.
    mkdirSync(join(root, "papers", "nh"));
    const second = await startTestServer({ dir, env: { ...env, NH_WORKSPACES_DIR: join(root, "papers", "nh") } });
    const left = second.core.services.db.all("SELECT name FROM offered_folders").map(({ name }) => name);
    const lines = second.log.filter((line) => line.includes("Offered folder"));
    await second.stop();
    expect(left).toEqual(["music"]);
    expect(lines).toEqual(["Offered folder papers: switched off, because it overlaps the server's own data"]);
    const third = await startTestServer({ dir, env: { ...env, NH_OFFERED_DIR: join(dir, "nothing") } });
    const problems = third.log.filter((line) => /Feature|Offered folder/.test(line));
    await third.stop();
    expect(problems).toEqual([]);
  }, 60_000);
});
