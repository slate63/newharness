import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { unzipSync } from "../../../packages/core/node_modules/fflate/esm/browser.js";
import { gitHosts } from "../../../packages/core/src/git-hosts/index.ts";
import type { UserSpace } from "../../../packages/core/src/users/space.ts";
import { member } from "../../fixtures/assistant.ts";
import type { TestClient } from "../../fixtures/client.ts";
import { FakeGitHost } from "../../fixtures/git-host.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

const token = "kingfisher-one", second = "kingfisher-two";
const refused = "The git host refused the token. It may have ended. Enter a new one.";
let host: FakeGitHost, other: FakeGitHost, server: TestServer, ada: TestClient, bob: TestClient, space: UserSpace;
const s = () => server.core.services;
const list = () => ada.call("gitHosts.list", {});
const save = (change: { id?: string; address?: string; token?: string } = {}) => ada.confirmed("gitHosts.save", { address: host.address, token, ...change });
const secrets = () => { const { id } = space; return (hostId: string) => s().secrets.get(id, `githost:${hostId}:token`); };
const sent = (to: FakeGitHost) => to.requests.map(({ headers }) => headers.authorization).filter((each) => each !== undefined);
const audit = async () => JSON.stringify(await ada.call("server.audit", {}));

beforeAll(async () => {
  [host, other] = [await new FakeGitHost("github").listen(), await new FakeGitHost("github").listen()];
  server = await startTestServer();
  ada = await server.administrator();
  bob = await member(server, ada);
  await ada.confirmed("server.updateSettings", { allowedPrivate: ["127.0.0.1"] });
  space = s().spaces.get((await ada.call("server.info", {})).user.id);
}, 60_000);
beforeEach(() => { for (const each of [host, other]) Object.assign(each, { tokens: [token, second], account: { login: "ada-at-host", scopes: "repo, workflow" }, headers: {}, instead: undefined }); });
afterEach(async () => {
  for (const { id } of await list()) await ada.confirmed("gitHosts.remove", { id });
  for (const each of [host, other]) each.requests.length = 0;
});
afterAll(async () => { await server.stop(); host.close(); other.close(); });

it("saves a host with the password, and says whose token it is and what it may do", async () => {
  await expect(ada.call("gitHosts.save", { address: host.address, token })).rejects.toMatchObject({ code: "password-required" });
  expect(host.requests).toEqual([]);
  host.headers = { "github-authentication-token-expiration": "2027-03-01 09:30:00 UTC" };
  const saved = await save({ address: ` ${host.address}/ ` });
  expect(saved).toEqual({ id: saved.id, version: 1, kind: "github", address: host.address, userName: "ada-at-host", rights: ["repo", "workflow"], missing: [], expiresAt: "2027-03-01T09:30:00.000Z", problem: "" });
  expect(await list()).toEqual([saved]);
  expect(await bob.call("gitHosts.list", {})).toEqual([]);
  // The kind of the host was found without the token.
  expect(host.requests.find(({ path }) => path.endsWith("/meta"))?.headers.authorization).toBeUndefined();
  await expect(save()).rejects.toMatchObject({ code: "conflict", message: `You have saved ${host.address} already. Change that entry.` });

  Object.assign(host, { account: { login: "ada-at-host", scopes: "read:user" }, headers: {} });
  expect(await ada.call("gitHosts.test", { id: saved.id })).toMatchObject({ rights: ["read:user"], missing: ["repo"], expiresAt: null });
  host.account = { login: "ada-at-host" };
  expect(await ada.call("gitHosts.test", { id: saved.id })).toMatchObject({ rights: [], missing: [] });
});

it("saves nothing that a host refuses or that is no address of one", async () => {
  await expect(save({ token: "unknown" })).rejects.toMatchObject({ code: "refused", message: refused });
  await expect(ada.confirmed("gitHosts.save", { address: host.address })).rejects.toThrow("Enter a token.");
  await expect(save({ token: "king fisher" })).rejects.toThrow("A token has only letters, digits and signs");
  await expect(save({ address: `${host.address}/team/shop` })).rejects.toThrow(`Use only the address of the host itself: ${host.address}`);
  await expect(save({ address: "https://ada:x@git.example" })).rejects.toThrow("Put the token in its own field, not in the address.");
  for (const address of ["", "ssh://git.example", "file:///etc"]) await expect(save({ address }), address).rejects.toThrow("Use the address of the host, like https://github.com.");
  // One that sends the token back would bring it onto the page.
  host.account = { login: `x-${token}` };
  await expect(save()).rejects.toThrow("cannot be used");
  await expect(bob.confirmed("gitHosts.save", { address: "https://git.example", token })).rejects.toThrow("git.example is not on the administrator's list of hosts.");
  expect(await list()).toEqual([]);
});

it("cannot be used with an API key, apart from reading the list", async () => {
  const { id } = await save();
  const { key } = await ada.confirmed("apiKeys.create", { name: "k", access: "change" });
  const ask = async (method: string, params: object) => (await fetch(`${ada.origin}/api/v1/${method}`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ params, confirm: { password: ada.password } }) })).text();
  for (const [method, params] of [["gitHosts.save", { address: host.address, token }], ["gitHosts.remove", { id }], ["gitHosts.test", { id }]] as const) expect(await ask(method, params), method).toContain("An API key cannot do this. Sign in with a browser.");
  expect(await ask("gitHosts.list", {})).toContain("ada-at-host");
});

it("shows the token nowhere: no answer, event, log line, audit entry or export", async () => {
  const saved = await save(), answers: unknown[] = [saved];
  answers.push(await ada.call("gitHosts.test", { id: saved.id }), await list(), await save({ id: saved.id, token: second }));
  host.tokens = [];
  answers.push(await ada.call("gitHosts.test", { id: saved.id }), await save({ id: saved.id }).catch(String));
  host.instead = ({ headers }) => ({ status: 500, body: headers.authorization ?? "" });
  answers.push(await ada.call("gitHosts.test", { id: saved.id }).catch(String));
  const { ticket } = await ada.confirmed("account.export", {});
  const files = unzipSync(new Uint8Array(await (await fetch(`${ada.origin}/api/download/${ticket}`, { headers: { cookie: ada.cookie } })).arrayBuffer()));
  const exported = Object.values(files).map((bytes) => Buffer.from(bytes).toString("utf8")).join("\n");
  // The account itself is the person's own and is in it.
  expect(exported).toContain("ada-at-host");
  await ada.confirmed("gitHosts.remove", { id: saved.id });
  const log = await audit();
  for (const said of ["saved a git host", "changed a git host", "removed a git host", host.address]) expect(log).toContain(said);
  const rows = JSON.stringify([space.db.tables().map((name) => space.db.all(`SELECT * FROM "${name}"`)), s().db.tables().map((name) => s().db.all(`SELECT * FROM "${name}"`))]);
  const all = [JSON.stringify(answers), JSON.stringify(ada.events), JSON.stringify(bob.events), server.log.join("\n"), s().logLines.join("\n"), log, exported, rows].join("\n");
  for (const secret of [token, second]) expect(all).not.toContain(secret);
  expect(ada.events.some(({ type }) => type === "gitHosts.changed")).toBe(true);
  expect(bob.events.some(({ type }) => type === "gitHosts.changed")).toBe(false);
});

it("marks a host whose token is refused, until a good one is entered", async () => {
  const { id } = await save();
  host.repository("team/shop", { refs: { "heads/main": "a".repeat(40) } });
  const commit = () => gitHosts(s()).commitOf(space, { address: host.address, path: "team/shop" }, "main", { purpose: "git", signal: new AbortController().signal });
  await commit();
  expect(sent(host).at(-1)).toBe(`Bearer ${token}`);
  host.tokens = [second];
  await expect(commit()).rejects.toThrow(refused);
  expect((await list())[0]?.problem).toBe(refused);
  // One that is refused as well changes nothing.
  await expect(save({ id, token: "unknown" })).rejects.toThrow(refused);
  expect(secrets()(id)).toBe(token);
  expect(await save({ id, token: second })).toMatchObject({ id, problem: "" });
  await commit();
});

it("wants a new token for another address, and drops the old one before that is asked", async () => {
  const { id } = await save();
  for (const address of [other.address, host.address.replace("http:", "https:")]) await expect(ada.confirmed("gitHosts.save", { id, address })).rejects.toThrow("Enter the token for the new address.");
  expect([other.requests, secrets()(id)]).toEqual([[], token]);
  let kept: string | undefined = "not asked";
  other.instead = () => { kept = secrets()(id); return { status: 502 }; };
  await expect(save({ id, address: other.address, token: second })).rejects.toThrow("answered with an error (502)");
  expect(kept).toBeUndefined();
  expect(await list()).toMatchObject([{ address: host.address, problem: "The token was removed because the address was changed. Enter a token." }]);
  await expect(ada.call("gitHosts.test", { id })).rejects.toThrow("Enter a token.");
  other.instead = undefined;
  expect(await save({ id, address: other.address, token: second })).toMatchObject({ id, address: other.address, problem: "" });
  expect(new Set(sent(other))).toEqual(new Set([`Bearer ${second}`]));
  // The same address without a token keeps the one that is there.
  expect(await ada.confirmed("gitHosts.save", { id, address: other.address })).toMatchObject({ problem: "" });
});

it("never sends the token along when the host leads to another address", async () => {
  const { id } = await save();
  for (const location of [`${other.address}/api/v3/user`, `${host.address.replace("http:", "https:")}/api/v3/user`]) {
    host.instead = () => ({ status: 302, headers: { location } });
    await expect(ada.call("gitHosts.test", { id })).rejects.toThrow("leads on in a way that is not followed");
  }
  expect(other.requests).toEqual([]);
});

it("is the sign-in of git for exactly its address, after one that a workspace has of its own", async () => {
  const { id } = await save(), manager = s().workspaceManager;
  const clone = async (origin: string, own?: object) => {
    const { id: workspace } = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
    const { body } = space.db.get("SELECT body FROM workspaces WHERE id = ?", workspace) as { body: string };
    space.db.run("UPDATE workspaces SET body = ? WHERE id = ?", JSON.stringify({ ...JSON.parse(body), kind: "clone", origin }), workspace);
    if (own) s().secrets.set(space.id, `workspace:${workspace}:git`, JSON.stringify(own));
    return manager.credentialFor(space, workspace, new URL(origin));
  };
  expect(await clone(`${host.address}/team/shop`)).toEqual({ username: "ada-at-host", password: token, ofHost: true });
  const own = { username: "mine", password: "own" };
  expect(await clone(`${host.address}/team/shop.git`, own)).toEqual(own);
  for (const address of [other.address, host.address.replace("http:", "https:"), host.address.replace("127.0.0.1", "localhost")]) expect(await clone(`${address}/team/shop`), address).toBeNull();
  const repository = { address: host.address, path: "team/shop" };
  expect(gitHosts(s()).accountFor(space, repository)).toEqual((await list())[0]);
  expect(gitHosts(s()).accountFor(space, { ...repository, address: other.address })).toBeUndefined();
  expect(gitHosts(s()).accountFor(s().spaces.get((await bob.call("server.info", {})).user.id), repository)).toBeUndefined();
  await ada.confirmed("gitHosts.remove", { id });
  expect(await clone(`${host.address}/team/shop`)).toBeNull();
});

it("takes the token and the pull requests along when it is removed", async () => {
  const { id } = await save();
  const { id: workspace } = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
  space.db.run("INSERT INTO pulls VALUES ('p1', 1, '', '', ?, ?, 42, '{}')", workspace, id);
  await expect(ada.call("gitHosts.remove", { id })).rejects.toMatchObject({ code: "password-required" });
  await ada.confirmed("gitHosts.remove", { id });
  expect([secrets()(id), space.db.all("SELECT id FROM pulls"), await list()]).toEqual([undefined, [], []]);
  await expect(ada.call("gitHosts.test", { id })).rejects.toMatchObject({ code: "not-found" });
});
