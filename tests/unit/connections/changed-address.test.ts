import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { ConnectorSignIn } from "../../../packages/core/src/connectors/sign-in.ts";
import type { ConnectorTransport } from "../../../packages/protocol/src/index.ts";
import { TestClient } from "../../fixtures/client.ts";
import { startSignInConnector } from "../../fixtures/mcp/oauth-http.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0)) await stop(); });

const pasteReturn = "http://localhost:47813/return";
const key = "heron-key-of-the-first";
type Service = Awaited<ReturnType<typeof startSignInConnector>>;
type Person = { client: TestClient; id: string };
type Remote = Extract<ConnectorTransport, { type: "remote" }>;

const service = async (options?: Parameters<typeof startSignInConnector>[1]) => { const made = await startSignInConnector(pasteReturn, options); cleanup.push(made.close); return made; };
const remote = (url: string, change: Partial<Remote> = {}): Remote => ({ type: "remote", url, headers: {}, secretHeaders: ["X-Key"], clientId: "", ...change });
/** A server and its administrator, who allows both services. */
const start = async (...services: Service[]) => {
  const server = await startTestServer();
  cleanup.push(() => server.stop());
  const client = await server.administrator();
  await client.confirmed("server.updateSettings", { allowedPrivate: services.flatMap((each) => [each.url, each.provider]).map((url) => new URL(url).host), hostList: ["127.0.0.1", "localhost"] });
  return { server, client };
};
const join = async (server: TestServer, ada: TestClient, username: string, role: "member" | "administrator" = "member") => {
  const { code } = await ada.confirmed("users.invite", { role });
  const client = new TestClient(server.port);
  await client.signIn("invitation", { code, username, password: client.password });
  await client.connect();
  return client;
};
const settle = async ({ client, id }: Person) => {
  const find = async () => (await client.call("connectors.list", {})).find((each) => each.id === id);
  await expect.poll(async () => (await find())?.state, { timeout: 10_000 }).not.toMatch(/off|starting|installing/);
  return find();
};
const enable = ({ client, id }: Person) => client.confirmed("connectors.enable", { id, enabled: true });
const agree = async (person: Person) => { await person.client.confirmed("connectors.consent", { id: person.id, consent: (await settle(person))?.consent as string, hosts: ["127.0.0.1", "localhost"] }); return settle(person); };
const give = async (person: Person, values: Record<string, string>) => { await person.client.confirmed("connectors.setValues", { id: person.id, values }); return settle(person); };
/** Agrees on the service's page. Returns the address the person copies. */
const visit = async ({ client, id }: Person) => (await fetch((await client.call("connectors.signIn", { id, return: "paste" })).url, { redirect: "manual" })).headers.get("location") as string;
const signIn = async (person: Person) => { await person.client.call("connectors.finishSignIn", { id: person.id, address: await visit(person) }); return settle(person); };

type Kept = { tokens?: { access_token: string; refresh_token: string } };
const stored = (server: TestServer, owner: string, id: string) => ["values", "sign-in"].map((name) => server.core.services.secrets.get(owner, `connector:${id}:${name}`));
/** The tokens that were given to somebody, and the key. */
const secretsOf = (server: TestServer, owner: string, id: string) => {
  const { tokens } = JSON.parse(stored(server, owner, id)[1] ?? "{}") as Kept;
  expect(tokens).toBeDefined();
  return [tokens?.access_token as string, tokens?.refresh_token as string, key];
};
const expectNone = (service: Service, secrets: string[]) => { const all = service.received.join("\n"); for (const secret of secrets) expect(all).not.toContain(secret); };
const idOf = async (client: TestClient, username: string) => (await client.call("users.list", {})).find((user) => user.username === username)?.id as string;

describe("another address", () => {
  it("gets nothing that was given for the one before, and needs a sign-in of its own", async () => {
    const [first, second] = [await service(), await service()];
    const { server, client } = await start(first, second);
    const { id } = await client.confirmed("connectors.save", { name: "Notes", scope: "personal", transport: remote(first.url), values: { "X-Key": key } });
    const ada = { client, id };
    const owner = await idOf(client, "ada");
    await enable(ada);
    expect((await agree(ada))?.state).toBe("needs-sign-in");
    expect((await signIn(ada))?.state).toBe("ready");
    expect(first.received.join()).toContain(key);
    const secrets = secretsOf(server, owner, id);

    expect(await client.confirmed("connectors.save", { id, name: "Notes", scope: "personal", transport: remote(second.url) })).toMatchObject({ state: "needs-values", missingValues: ["X-Key"], signedIn: false });
    expect(stored(server, owner, id)).toEqual([undefined, undefined]);
    expect((await give(ada, { "X-Key": "for the second" }))?.state).toBe("needs-consent");
    expect((await agree(ada))?.state).toBe("needs-sign-in");
    expect((await signIn(ada))?.state).toBe("ready");
    expect(second.received.join()).toContain("for the second");
    expect(second.seen.registrations).toBe(1);
    expectNone(second, secrets);

    // Back at the first, it is a stranger again.
    const before = first.received.length;
    const later = secretsOf(server, owner, id);
    expect(await client.confirmed("connectors.save", { id, name: "Notes", scope: "personal", transport: remote(first.url), values: { "X-Key": "a newer one" } })).toMatchObject({ state: "needs-consent", signedIn: false });
    expect((await agree(ada))?.state).toBe("needs-sign-in");
    const since = first.received.slice(before).join();
    for (const secret of [...secrets, later[0] as string, "for the second"]) expect(since).not.toContain(secret);
  });
  it("counts for everybody who has a shared MCP server", async () => {
    const [first, second] = [await service(), await service()];
    const { server, client } = await start(first, second);
    const { id } = await client.confirmed("connectors.save", { name: "Notes", scope: "shared", transport: remote(first.url) });
    const [ada, bob] = [{ client, id }, { client: await join(server, client, "bob"), id }];
    const owner = await idOf(client, "bob");
    for (const person of [ada, bob]) { await enable(person); await give(person, { "X-Key": key }); await agree(person); expect((await signIn(person))?.state).toBe("ready"); }
    const secrets = [...secretsOf(server, owner, id), ...secretsOf(server, await idOf(client, "ada"), id)];

    await client.confirmed("connectors.save", { id, name: "Notes", scope: "shared", transport: remote(second.url) });
    expect(await settle(bob)).toMatchObject({ state: "needs-values", signedIn: false });
    expect(stored(server, owner, id)).toEqual([undefined, undefined]);
    for (const person of [ada, bob]) { await give(person, { "X-Key": "for the second" }); expect((await agree(person))?.state).toBe("needs-sign-in"); }
    expectNone(second, secrets);

    await client.confirmed("connectors.save", { id, name: "Notes", scope: "shared", transport: remote(first.url) });
    expect((await settle(bob))?.state).toBe("needs-values");
    await give(bob, { "X-Key": "a newer one" });
    expect((await agree(bob))?.state).toBe("needs-sign-in");
  });
  it("counts for one credential for everyone, and for the secret of the app", async () => {
    const [first, second] = [await service({ secret: "swordfish" }), await service()];
    const { server, client } = await start(first, second);
    const app = { clientId: "my-app", clientSecret: true };
    const input = { name: "Notes", scope: "shared" as const, sharedCredential: true };
    const { id } = await client.confirmed("connectors.save", { ...input, transport: remote(first.url, app), values: { "X-Key": key, client_secret: "swordfish" } });
    const [ada, bob] = [{ client, id }, { client: await join(server, client, "bob"), id }];
    await enable(ada);
    await agree(ada);
    expect((await signIn(ada))?.state).toBe("ready");
    await enable(bob);
    expect((await agree(bob))?.state).toBe("ready");
    const secrets = [...secretsOf(server, "server", id), "swordfish"];

    expect(await client.confirmed("connectors.save", { ...input, id, transport: remote(second.url, app) })).toMatchObject({ state: "needs-values", missingValues: ["X-Key", "client_secret"], signedIn: false });
    expect(stored(server, "server", id)).toEqual([undefined, undefined]);
    await client.confirmed("connectors.save", { ...input, id, transport: remote(second.url), values: { "X-Key": "for the second" } });
    for (const person of [ada, bob]) expect((await agree(person))?.state).toBe("needs-sign-in");
    expectNone(second, secrets);
  });
  it("counts when only a value in the address changes, for the person whose value it is", async () => {
    const [first, second] = [await service(), await service()];
    const { server, client } = await start(first, second);
    const { id } = await client.confirmed("connectors.save", { name: "Notes", scope: "shared", transport: remote("http://${PLACE}/mcp") });
    // The list of hosts for members has no entry for such an address.
    const [ada, bob] = [{ client, id }, { client: await join(server, client, "bob", "administrator"), id }];
    for (const person of [ada, bob]) { await enable(person); await give(person, { PLACE: new URL(first.url).host, "X-Key": key }); await agree(person); expect((await signIn(person))?.state).toBe("ready"); }
    const secrets = secretsOf(server, await idOf(client, "bob"), id);

    expect(await give(bob, { PLACE: new URL(second.url).host })).toMatchObject({ state: "needs-values", missingValues: ["X-Key"], signedIn: false });
    expect((await give(bob, { "X-Key": "for the second" }))?.state).toBe("needs-sign-in");
    expectNone(second, secrets);
    expect(await settle(ada)).toMatchObject({ state: "ready", signedIn: true });
    // Emptied in between, it is a change all the same.
    await give(ada, { PLACE: "" });
    expect(await give(ada, { PLACE: new URL(second.url).host })).toMatchObject({ state: "needs-values", missingValues: ["X-Key"], signedIn: false });
    expectNone(second, [key]);
  });
  it("gets nothing by way of a program either", async () => {
    const [first, second] = [await service(), await service()];
    const { server, client } = await start(first, second);
    const { id } = await client.confirmed("connectors.save", { name: "Notes", scope: "personal", transport: remote(first.url), values: { "X-Key": key } });
    await client.confirmed("connectors.save", { id, name: "Notes", scope: "personal", transport: { type: "program", command: "notes", args: [], environment: {}, secretEnvironment: ["X-Key"] } });
    expect(stored(server, await idOf(client, "ada"), id)).toEqual([undefined, undefined]);
  });
  it("ends a sign-in under way, also for the address before", async () => {
    const [first, second] = [await service(), await service()];
    const { client } = await start(first, second);
    const save = (url: string, id?: string) => client.confirmed("connectors.save", { ...(id && { id }), name: "Notes", scope: "personal", transport: remote(url, { secretHeaders: [] }) });
    const ada = { client, id: (await save(first.url)).id };
    await enable(ada);
    await agree(ada);
    const address = await visit(ada);
    await save(second.url, ada.id);
    await agree(ada);
    await expect(client.call("connectors.finishSignIn", { id: ada.id, address })).rejects.toThrow("This sign-in was not started here");
    await save(first.url, ada.id);
    await expect(client.call("connectors.finishSignIn", { id: ada.id, address })).rejects.toThrow("This sign-in was not started here");
    expectNone(second, [new URL(address).searchParams.get("code") as string]);
  });
  it("is not reached by a sign-in that was being finished when it changed", async () => {
    let answer = () => {};
    const [first, second] = [await service({ beforeToken: () => new Promise<void>((resolve) => { answer = resolve; }) }), await service()];
    const { server, client } = await start(first, second);
    const save = (url: string, id?: string) => client.confirmed("connectors.save", { ...(id && { id }), name: "Notes", scope: "personal", transport: remote(url, { secretHeaders: [] }) });
    const ada = { client, id: (await save(first.url)).id };
    await enable(ada);
    await agree(ada);
    const finished = client.call("connectors.finishSignIn", { id: ada.id, address: await visit(ada) }).then(() => "finished", (error: Error) => error.message);
    await expect.poll(() => first.received.some((text) => text.includes("code_verifier"))).toBe(true);
    await save(second.url, ada.id);
    answer();
    expect(await finished).toContain("This sign-in was not started here");
    expect(stored(server, await idOf(client, "ada"), ada.id)[1]).toBeUndefined();
    expect(await agree(ada)).toMatchObject({ state: "needs-sign-in", signedIn: false });
  });
  it("keeps what is given for it from the one before, when a sign-in was being started there", async () => {
    const received: string[] = [];
    let held: (() => void) | undefined;
    // Out of order at first, so nothing is known about its sign-in when a person starts one.
    let works = false;
    const old = createServer((request, response) => {
      received.push(JSON.stringify(request.headers));
      const answer = () => { response.writeHead(request.method !== "POST" ? 404 : works ? 401 : 500).end(); };
      if (works && request.method === "POST" && !held) held = answer; else answer();
    });
    await new Promise<void>((resolve) => { old.listen(0, "127.0.0.1", resolve); });
    cleanup.push(() => { old.close(); old.closeAllConnections(); });
    const url = `http://127.0.0.1:${(old.address() as AddressInfo).port}`;
    const second = await service();
    const { client } = await start({ ...second, url, provider: url }, second);
    const { id } = await client.confirmed("connectors.save", { name: "Notes", scope: "personal", transport: remote(`${url}/mcp`), values: { "X-Key": key } });
    const ada = { client, id };
    await enable(ada);
    await agree(ada);
    works = true;
    const started = client.call("connectors.signIn", { id, return: "paste" }).then(() => "started", (error: Error) => error.message);
    await expect.poll(() => held !== undefined).toBe(true);
    await client.confirmed("connectors.save", { id, name: "Notes", scope: "personal", transport: remote(second.url), values: { "X-Key": "for the second" } });
    held?.();
    expect(await started).toContain("This sign-in was not started here");
    expect(received.join()).toContain(key);
    expect(received.join()).not.toContain("for the second");
  });
});

describe("the same service", () => {
  it("keeps the sign-in under another name, and at another path when it counts for the whole host", async () => {
    const first = await service({ wholeHost: true });
    const { client } = await start(first);
    const { id } = await client.confirmed("connectors.save", { name: "Notes", scope: "personal", transport: remote(first.url), values: { "X-Key": key } });
    const ada = { client, id };
    await enable(ada);
    await agree(ada);
    await signIn(ada);
    for (const [name, url] of [["Diary", first.url], ["Diary", first.url.replace("/mcp", "/other")]] as const) {
      await client.confirmed("connectors.save", { id, name, scope: "personal", transport: remote(url) });
      expect(await settle(ada)).toMatchObject({ name, state: "ready", signedIn: true });
    }
  });
  it("needs a new sign-in at another path when the old one was for that path only, and keeps the values", async () => {
    const first = await service();
    const { server, client } = await start(first);
    const { id } = await client.confirmed("connectors.save", { name: "Notes", scope: "personal", transport: remote(first.url), values: { "X-Key": key } });
    const ada = { client, id };
    await enable(ada);
    await agree(ada);
    await signIn(ada);
    const [token] = secretsOf(server, await idOf(client, "ada"), id);
    const before = first.received.length;
    expect(await client.confirmed("connectors.save", { id, name: "Notes", scope: "personal", transport: remote(first.url.replace("/mcp", "/other")) })).toMatchObject({ missingValues: [], signedIn: false });
    expect((await settle(ada))?.state).toBe("needs-sign-in");
    expect(first.received.slice(before).join()).not.toContain(token);
  });
});

it("a connection to the address before can neither read nor change what is stored now", () => {
  const kept = new Map<string, string>();
  const secrets = { get: (_owner: string, name: string) => kept.get(name), set: (_owner: string, name: string, value: string) => { kept.set(name, value); }, delete: (_owner: string, name: string) => { kept.delete(name); }, deleteAll: () => { kept.clear(); } };
  let same = true;
  const make = (isSame: () => boolean, begin = false) => new ConnectorSignIn({ secrets, owner: "ada", connectorId: "notes", clientId: "", isSame, ...(begin && { start: { redirectUrl: pasteReturn, origin: "http://localhost" } }) });
  const [old, started] = [make(() => same), make(() => same, true)];
  expect(old.tokens()).toBeUndefined();
  same = false;
  const now = JSON.stringify({ client: { client_id: "new" }, tokens: { access_token: "new", token_type: "Bearer" } });
  kept.set("connector:notes:sign-in", now);
  expect(old.tokens()).toBeUndefined();
  expect(() => old.clientInformation()).toThrow();
  for (const one of [old, started]) {
    one.saveTokens({ access_token: "old", token_type: "Bearer" });
    one.saveClientInformation({ client_id: "old" });
    one.saveDiscoveryState({ authorizationServerUrl: "http://localhost:1" });
    for (const scope of ["all", "client", "tokens", "discovery"] as const) one.invalidateCredentials(scope);
  }
  expect(kept.get("connector:notes:sign-in")).toBe(now);
});
