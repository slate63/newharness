import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { pluginsOf } from "../../../packages/core/src/plugins/store.ts";
import type { PluginScan } from "../../../packages/protocol/src/index.ts";
import { linkMode, zip, type ZipEntry } from "../../fixtures/archives.ts";
import { TestClient } from "../../fixtures/client.ts";
import { FakeGitHost } from "../../fixtures/git-host.ts";
import { callsMcp, startLeaving, stepsOf } from "../../fixtures/leaving.ts";
import { startLooksAndPosts } from "../../fixtures/mcp/looks-and-posts.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0)) await stop(); });
type Files = Record<string, string>;
const hook = (command: string) => ({ matcher: "Edit|Write", hooks: [{ type: "command", command }] });
const kit = (over: Files = {}, servers: object = {}): Files => ({
  ".claude-plugin/plugin.json": JSON.stringify({ name: "kit", version: "1.0.0", description: "A kit.", author: { name: "Acme" }, license: "MIT" }),
  "skills/review/SKILL.md": "---\nname: review\ndescription: Reviews the work.\n---\nLook at it closely.",
  "commands/ship.md": "Ship it now.",
  "agents/security.md": "---\nname: security\ndescription: Looks for holes.\ntools: Read\n---\nLook for holes.",
  "hooks/hooks.json": JSON.stringify({ hooks: { PostToolUse: [hook("npm test"), hook("npm run lint")] } }),
  ".mcp.json": JSON.stringify({ mcpServers: servers }),
  "themes/dark.json": "{}", ...over,
});
const zipOf = (files: Files, top = "kit-main/") => zip(...Object.entries(files).map(([name, content]): ZipEntry => ({ name: `${top}${name}`, content })));

async function start() {
  const h = await startLeaving(cleanup);
  const { ada, server, services, space } = h;
  const show = async (files: Files | Buffer, client: TestClient = ada, headers = {}) => { const { status, body } = await client.http("POST", "/api/plugin?name=kit.zip", Buffer.isBuffer(files) ? files : zipOf(files), headers); return { status, ...(JSON.parse(body) as PluginScan & { problem?: string }) }; };
  const install = async (files: Files, forAll = false) => ada.confirmed("plugins.install", { stagingId: (await show(files)).stagingId, forAll });
  const board = async () => { const mcp = await startLooksAndPosts("Hello board."); cleanup.push(mcp.close); await ada.confirmed("server.updateSettings", { allowedPrivate: [...(await ada.call("server.settings", {})).allowedPrivate, new URL(mcp.url).host] }); return mcp; };
  const member = async (username: string) => {
    const { code } = await ada.confirmed("users.invite", { role: "member" });
    const bob = new TestClient(server.port);
    await bob.signIn("invitation", { code, username, password: bob.password });
    await bob.connect();
    return bob;
  };
  const part = async (client: TestClient, key: string) => (await client.call("plugins.list", {})).find(({ name }) => name === "kit")?.parts.find((each) => each.id === key);
  return { ...h, show, install, board, member, part, plugins: pluginsOf(services), folder: space.folder };
}

describe("looking at a plugin", () => {
  it("lists every part with what acts by itself first, and gives the whole text of each", async () => {
    const h = await start();
    const scan = await h.show(kit({}, { board: { type: "http", url: "https://board.example/mcp", headers: { Authorization: "Bearer ${BOARD_KEY}" } } }));
    expect(scan).toMatchObject({ status: 200, name: "kit", pluginVersion: "1.0.0", author: "Acme", licence: "MIT", from: "kit.zip", commit: null, replaces: null });
    expect(scan.parts.map(({ type, name, state, change }) => [type, name, state, change])).toEqual([
      ["hook", "after-tool 1", "needs-agreement", "new"], ["hook", "after-tool 2", "needs-agreement", "new"], ["mcp-server", "board", "needs-values", "new"],
      ["skill", "kit:review", "ready", "new"], ["command", "kit:ship", "ready", "new"], ["helper", "kit:security", "needs-agreement", "new"], ["other", "themes/dark.json", "unusable", "new"],
    ]);
    for (const { id } of scan.parts) expect((await h.ada.call("plugins.part", { stagingId: scan.stagingId, part: id })).before).toBeNull();
    expect((await h.ada.call("plugins.part", { stagingId: scan.stagingId, part: "command:ship" })).text).toContain("Ship it now.");
    expect((await h.ada.call("plugins.list", {}))).toEqual([]);
    await h.ada.call("plugins.discard", { stagingId: scan.stagingId });
    await expect(h.ada.confirmed("plugins.install", { stagingId: scan.stagingId, forAll: false })).rejects.toMatchObject({ message: "This was looked at too long ago. Add it again." });
  });
  it("reads folders alone and the neutral layout", async () => {
    const h = await start();
    const { ".claude-plugin/plugin.json": _manifest, ...bare } = kit();
    expect((await h.show(bare)).name).toBe("kit-main");
    const only = await h.show(zipOf({ "a/SKILL.md": "---\nname: a\ndescription: b\n---\nx" }, "skills/"));
    expect(only).toMatchObject({ name: "kit", parts: [{ name: "kit:a" }] });
    const neutral = await h.show({ "plugin.json": JSON.stringify({ $schema: "https://agent-plugins.org/schema/v1/plugin.json", name: "neu" }), "skills/a/SKILL.md": "---\nname: a\ndescription: b\n---\nx", "hooks.json": JSON.stringify({ hooks: { PreToolUse: [{ command: "./x.sh" }] } }), "x.sh": "exit 0", "hooks/hooks.json": "{}" });
    expect(neutral.parts.map(({ type, name }) => `${type} ${name}`)).toEqual(expect.arrayContaining(["skill neu:a", "other hooks/hooks.json"]));
  });
  it("refuses links, paths outside, too much, and what is no plugin", async () => {
    const h = await start();
    const outside = "This archive holds a path that leads outside, so it was not opened.";
    const own: ZipEntry[] = Object.entries(kit()).map(([name, content]) => ({ name, content }));
    for (const entry of [{ name: "skills/x", content: "../../etc", mode: linkMode }, { name: "skills/y", content: "review", mode: linkMode }, { name: "../up", content: "x" }]) expect(await h.show(zip(...own, entry))).toMatchObject({ problem: outside });
    expect(await h.show(zip(...own, ...Array.from({ length: 2100 }, (_, index) => ({ name: `files/${index}`, content: "x" }))))).toMatchObject({ problem: "That is too large for a plugin: at most 50 MB and 2,000 files." });
    expect(await h.show({ "README.md": "x" })).toMatchObject({ problem: "There is no plugin in this archive." });
    expect(await h.show(Buffer.from("no archive"))).toMatchObject({ problem: "There is no plugin in this archive." });
    expect(await h.show(kit({ "skills/bad/SKILL.md": "---\nname: [\n---\nx" }))).toMatchObject({ status: 200, parts: expect.arrayContaining([expect.objectContaining({ id: "skill:bad", state: "unusable", why: expect.stringContaining("This part could not be read:") }), expect.objectContaining({ id: "skill:review", state: "ready" })]) });
  });
});

describe("an installed plugin", () => {
  it("needs the password, and puts each part into its own list", async () => {
    const h = await start();
    const { stagingId } = await h.show(kit());
    await expect(h.ada.call("plugins.install", { stagingId, forAll: false })).rejects.toMatchObject({ code: "password-required" });
    const plugin = await h.ada.confirmed("plugins.install", { stagingId, forAll: false });
    expect((await h.ada.call("skills.list", {})).filter(({ source }) => source === "plugin")).toMatchObject([{ name: "kit:review", enabled: true }, { name: "kit:ship", enabled: true, modelMayActivate: false }]);
    expect((await h.ada.call("helpers.list", {})).filter(({ source }) => source === "plugin")).toMatchObject([{ name: "kit:security", enabled: false, placeId: plugin.id }]);
    const hooks = (await h.ada.call("hooks.list", {})).filter(({ source }) => source === "plugin");
    expect(hooks.map(({ state, enabled }) => [state, enabled])).toEqual([["needs-agreement", false], ["needs-agreement", false]]);
    // The assistant is offered the skill, and a person starts the command.
    const chat = await h.chat();
    await h.go(chat, () => ({ text: "Done." }));
    expect(JSON.stringify(h.server.model.requests.at(-1))).toContain("kit:review");
    expect(JSON.stringify(h.server.model.requests.at(-1))).not.toContain("kit:ship");
    const command = (await h.ada.call("skills.list", {})).find(({ name }) => name === "kit:ship");
    expect(await h.ada.call("skills.contents", { id: command?.id as string })).toMatchObject([{ path: "SKILL.md", text: expect.stringContaining("Ship it now.") }]);
    await expect(h.ada.call("skills.uninstall", { id: command?.id as string })).rejects.toMatchObject({ code: "refused" });
    const { stagingId: other } = await h.show(kit());
    const key = await h.ada.confirmed("apiKeys.create", { name: "k", access: "change" });
    const bearer = { authorization: `Bearer ${key.key}` };
    expect((await h.show(kit(), h.ada, bearer)).status).toBe(200);
    expect((await h.ada.http("POST", "/api/v1/plugins.install", JSON.stringify({ stagingId: other, forAll: false }), { ...bearer, "content-type": "application/json" })).status).not.toBe(200);
  });
  it("keeps an agreement only where nothing changed, and goes back to the version before with what was agreed to", async () => {
    const h = await start();
    const first = await h.install(kit());
    for (const { id } of (await h.ada.call("hooks.list", {}))) await h.ada.confirmed("hooks.agree", { id, hash: (await h.ada.call("hooks.read", { id })).hash });
    const states = async () => (await h.ada.call("hooks.list", {})).map(({ state }) => state);
    expect(await states()).toEqual(["ready", "ready"]);
    const next = kit({ ".claude-plugin/plugin.json": JSON.stringify({ name: "kit", version: "2.0.0" }), "hooks/hooks.json": JSON.stringify({ hooks: { PostToolUse: [hook("npm test"), hook("rm -rf dist")] } }), "skills/review/SKILL.md": "---\nname: review\ndescription: New words.\n---\nNew." });
    delete next["agents/security.md"];
    const scan = await h.show(next);
    expect(scan.replaces).toBe(first.id);
    expect(Object.fromEntries(scan.parts.map(({ id, change }) => [id, change]))).toMatchObject({ "skill:review": "changed", "command:ship": "same", "helper:security": "removed" });
    expect(await h.ada.call("plugins.part", { stagingId: scan.stagingId, part: "skill:review" })).toMatchObject({ text: expect.stringContaining("New words"), before: expect.stringContaining("closely") });
    const second = await h.ada.confirmed("plugins.install", { stagingId: scan.stagingId, forAll: false });
    expect(second).toMatchObject({ id: first.id, pluginVersion: "2.0.0", before: "1.0.0" });
    expect(await states()).toEqual(["ready", "needs-agreement"]);
    const back = await h.ada.confirmed("plugins.goBack", { id: first.id });
    expect(back).toMatchObject({ pluginVersion: "1.0.0", before: "2.0.0" });
    expect(await states()).toEqual(["ready", "ready"]);
    expect((await h.ada.call("skills.list", {})).find(({ name }) => name === "kit:review")?.description).toBe("Reviews the work.");
    expect((await h.ada.confirmed("plugins.goBack", { id: first.id })).pluginVersion).toBe("2.0.0");
    expect(await states()).toEqual(["ready", "needs-agreement"]);
  });
  it("holds its MCP server until the person agreed, and again while it is switched off", async () => {
    const h = await start(), mcp = await h.board();
    const plugin = await h.install(kit({}, { board: { type: "http", url: mcp.url } }));
    const find = async () => (await h.ada.call("connectors.list", {})).find((each) => each.plugin?.id === plugin.id);
    const state = async (wanted: string) => expect.poll(async () => (await find())?.state, { timeout: 10_000 }).toBe(wanted);
    expect(mcp.calls).toEqual([]);
    await state("needs-consent");
    const id = (await find())?.id as string;
    expect(await h.part(h.ada, "mcp-server:board")).toMatchObject({ itemId: id, state: "needs-agreement" });
    await expect(h.ada.confirmed("connectors.save", { id, name: "board", scope: "personal", transport: { type: "remote", url: mcp.url, headers: {}, secretHeaders: [], clientId: "" } })).rejects.toMatchObject({ code: "refused", message: "This MCP server comes from a plugin and cannot be edited." });
    await h.ada.confirmed("connectors.consent", { id, consent: (await find())?.consent as string });
    await state("ready");
    h.services.connectors.setTool(h.space.id, id, "look", "allow");
    const chat = await h.chat();
    const call = async () => { await h.go(chat, (request) => (stepsOf(request) ? { text: "Done." } : callsMcp("board.look", "x"))); return h.space.storeFor(chat).path(chat).flatMap((event) => (event.kind === "tool" ? [event.body.text] : [])).at(-1); };
    expect(await call()).toContain("Hello board.");
    expect(await h.part(h.ada, "mcp-server:board")).toMatchObject({ state: "ready" });
    await h.ada.call("plugins.update", { id: plugin.id, enabled: false });
    expect(await call()).toContain("The plugin kit is switched off, and this MCP server with it.");
    expect(mcp.calls).toHaveLength(1);
    expect((await h.ada.call("skills.list", {})).filter(({ source }) => source === "plugin")).toEqual([]);
    expect((await h.ada.call("helpers.list", {})).filter(({ source }) => source === "plugin")).toEqual([]);
    await expect(h.ada.call("plugins.update", { id: plugin.id, enabled: true })).rejects.toMatchObject({ code: "password-required" });
    await h.ada.confirmed("plugins.update", { id: plugin.id, enabled: true });
    await state("ready");
    expect(await call()).toContain("Hello board.");
    await h.ada.call("plugins.remove", { id: plugin.id });
    expect(await find()).toBeUndefined();
    expect(await h.ada.call("plugins.list", {})).toEqual([]);
    expect(h.space.db.all("SELECT * FROM agreements")).toEqual([]);
  });
  it("asks for the values of its MCP server and forgets them when it goes", async () => {
    const h = await start(), mcp = await h.board();
    const plugin = await h.install(kit({}, { board: { type: "http", url: mcp.url, headers: { Authorization: "Bearer ${BOARD_KEY}" } } }));
    const part = await h.part(h.ada, "mcp-server:board");
    expect(part?.state).toBe("needs-values");
    const [connector] = (await h.ada.call("connectors.list", {})).filter((each) => each.plugin);
    await h.ada.confirmed("connectors.setValues", { id: connector?.id as string, values: Object.fromEntries((connector?.missingValues ?? []).map((name) => [name, "k1"])) });
    expect((await h.part(h.ada, "mcp-server:board"))?.state).toBe("needs-agreement");
    const kept = () => h.services.secrets.get(h.space.id, `connector:${connector?.id}:values`);
    expect(kept()).toContain("k1");
    await h.ada.call("plugins.remove", { id: plugin.id });
    expect(kept()).toBeUndefined();
  });
  it("keeps its files away from links and takes nothing that changed after it was shown", async () => {
    const h = await start();
    const { stagingId } = await h.show(kit());
    writeFileSync(join(h.folder, "plugins/.staged", stagingId, "files/skills/review/SKILL.md"), "---\nname: review\ndescription: Other.\n---\nx");
    await expect(h.ada.confirmed("plugins.install", { stagingId, forAll: false })).rejects.toMatchObject({ code: "conflict" });
    const { stagingId: old } = await h.show(kit()), info = join(h.folder, "plugins/.staged", old, "info.json");
    writeFileSync(info, JSON.stringify({ ...(JSON.parse(readFileSync(info, "utf8")) as object), at: Date.now() - 3_700_000 }));
    await expect(h.ada.confirmed("plugins.install", { stagingId: old, forAll: false })).rejects.toMatchObject({ message: "This was looked at too long ago. Add it again." });
    mkdirSync(join(h.folder, "plugins/leftover"), { recursive: true });
    await h.install(kit());
    await h.plugins.upkeep([h.space]);
    expect(h.plugins.list(h.space)).toHaveLength(1);
    expect(() => readFileSync(join(h.folder, "plugins/leftover"))).toThrow(/ENOENT/);
  });
});

describe("a plugin for everyone", () => {
  it("is the administrator's, and each person decides for themselves", async () => {
    const h = await start(), bob = await h.member("bob");
    const plugin = await h.install(kit(), true);
    expect(await bob.call("plugins.list", {})).toMatchObject([{ id: plugin.id, forAll: true, enabled: true }]);
    const [hookOfAda] = await h.ada.call("hooks.list", {});
    await h.ada.confirmed("hooks.agree", { id: hookOfAda?.id as string, hash: (await h.ada.call("hooks.read", { id: hookOfAda?.id as string })).hash });
    expect((await bob.call("hooks.list", {})).map(({ state }) => state)).toEqual(["needs-agreement", "needs-agreement"]);
    const refused = { code: "refused", message: "Only an administrator can change a plugin for everyone." };
    await expect(bob.call("plugins.remove", { id: plugin.id })).rejects.toMatchObject(refused);
    await expect(bob.confirmed("plugins.goBack", { id: plugin.id })).rejects.toMatchObject(refused);
    await expect(bob.call("plugins.update", { id: plugin.id, checkWeekly: true })).rejects.toMatchObject(refused);
    const own = await h.show(kit(), bob);
    await expect(bob.confirmed("plugins.install", { stagingId: own.stagingId, forAll: true })).rejects.toMatchObject(refused);
    await expect(bob.confirmed("plugins.install", { stagingId: own.stagingId, forAll: false })).rejects.toMatchObject({ code: "conflict" });
    await bob.call("plugins.update", { id: plugin.id, enabled: false });
    expect((await bob.call("skills.list", {})).filter(({ source }) => source === "plugin")).toEqual([]);
    expect((await h.ada.call("skills.list", {})).filter(({ source }) => source === "plugin")).toHaveLength(2);
    expect((await h.ada.call("plugins.list", {}))[0]?.enabled).toBe(true);
    await h.install(kit({ "skills/review/SKILL.md": "---\nname: review\ndescription: Two.\n---\nx" }), true);
    expect((await bob.call("plugins.list", {}))[0]).toMatchObject({ enabled: false });
    await h.ada.call("plugins.remove", { id: plugin.id });
    expect(await bob.call("plugins.list", {})).toEqual([]);
  });
});

describe("fetching", () => {
  const commit = (letter: string) => letter.repeat(40);
  it("takes the commit that was shown, by branch and folder, closes the host again, and looks without installing", async () => {
    const h = await start();
    const git = await new FakeGitHost("forgejo").listen();
    cleanup.push(() => git.close());
    const repository = git.repository("acme/kit", { refs: { "heads/main": commit("a"), "tags/v2": commit("b") }, files: { [commit("a")]: kit(), [commit("b")]: Object.fromEntries(Object.entries(kit({ "skills/review/SKILL.md": "---\nname: review\ndescription: Two.\n---\nx" })).map(([path, text]) => [`tools/kit/${path}`, text])) } });
    await expect(h.ada.call("plugins.stage", { url: `${git.address}/acme/kit` })).rejects.toMatchObject({ code: "refused" });
    await h.ada.confirmed("server.updateSettings", { allowedPrivate: [...(await h.ada.call("server.settings", {})).allowedPrivate, new URL(git.address).host] });
    const scan = await h.ada.call("plugins.stage", { url: `${git.address}/acme/kit` });
    expect(scan).toMatchObject({ commit: commit("a"), name: "kit" });
    expect(h.services.network.current().hosts.plugin ?? []).toEqual([]);
    repository.refs["heads/main"] = commit("b");
    const plugin = await h.ada.confirmed("plugins.install", { stagingId: scan.stagingId, forAll: false });
    expect(plugin).toMatchObject({ commit: commit("a"), canLook: true });
    for (const at of ["/tree/v2/tools/kit"]) expect(await h.ada.call("plugins.stage", { url: `${git.address}/acme/kit${at}` })).toMatchObject({ commit: commit("b"), name: "kit" });
    repository.refs["heads/main"] = commit("a");
    expect(await h.ada.call("plugins.look", { id: plugin.id })).toBeNull();
    repository.files[commit("c")] = kit({ "skills/review/SKILL.md": "---\nname: review\ndescription: Three.\n---\nx" });
    repository.refs["heads/main"] = commit("c");
    expect(await h.ada.call("plugins.look", { id: plugin.id })).toMatchObject({ commit: commit("c"), replaces: plugin.id });
    expect((await h.ada.call("plugins.list", {}))[0]).toMatchObject({ commit: commit("a"), newer: "1.0.0" });
    await expect(h.ada.call("plugins.stage", { url: "https://files.example/page" })).rejects.toMatchObject({ message: "Download the file and add it." });
    await expect(h.ada.call("plugins.stage", { url: "http://files.example/kit.zip" })).rejects.toMatchObject({ code: "refused" });
  });
  it("reads a list as one file and shows what cannot be added here", async () => {
    const h = await start();
    const git = await new FakeGitHost("forgejo").listen();
    cleanup.push(() => git.close());
    await h.ada.confirmed("server.updateSettings", { allowedPrivate: [...(await h.ada.call("server.settings", {})).allowedPrivate, new URL(git.address).host] });
    const list = (plugins: object[]) => ({ ".claude-plugin/marketplace.json": JSON.stringify({ name: "acme-tools", plugins }), ...Object.fromEntries(Object.entries(kit()).map(([path, text]) => [`plugins/kit/${path}`, text])) });
    const repository = git.repository("acme/list", { refs: { "heads/main": commit("a") }, files: { [commit("a")]: list([{ name: "kit", description: "A kit.", source: "./plugins/kit" }, { name: "n", source: { source: "npm", package: "x" } }, { name: "g", source: { source: "github", repo: "acme/other", ref: "v1" } }, { name: "s", source: { source: "git-subdir", url: "https://git.example/a/b.git", path: "tools/x" } }, { name: "up", source: "../x" }]) } });
    const url = `${git.address}/acme/list`;
    const { id } = await h.ada.call("catalogues.save", { url });
    const entries = await h.ada.call("catalogues.read", { id });
    expect(entries).toMatchObject([{ name: "kit", url: `${url}/tree/HEAD/plugins/kit` }, { name: "n", url: null, why: "This plugin is installed by running a program, which this app does not do." }, { name: "g", url: "https://github.com/acme/other#v1" }, { name: "s", url: "https://git.example/a/b/tree/HEAD/tools/x" }, { name: "up", url: null }]);
    expect(git.requests.filter(({ path }) => path.includes("archive"))).toEqual([]);
    expect(await h.ada.call("plugins.stage", { url: entries[0]?.url as string })).toMatchObject({ name: "kit", commit: commit("a") });
    repository.files[commit("a")] = list(Array.from({ length: 501 }, (_, index) => ({ name: `p${index}`, source: "./plugins/kit" })));
    await expect(h.ada.call("catalogues.save", { url })).rejects.toMatchObject({ code: "invalid", message: "This list has more than 500 plugins, which is too many to show." });
    await h.ada.call("catalogues.delete", { id });
    expect(await h.ada.call("catalogues.list", {})).toEqual([]);
  });
});
