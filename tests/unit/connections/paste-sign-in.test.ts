import { afterEach, describe, expect, it, vi } from "vitest";
import { reach } from "../../../packages/core/src/address/reach.ts";
import { ConnectorSignIn, sendsCodeInTheClear } from "../../../packages/core/src/connectors/sign-in.ts";
import { methodAccess } from "../../../packages/protocol/src/index.ts";
import { Agreements } from "../../../packages/core/src/agreements/agreements.ts";
import { TestClient } from "../../fixtures/client.ts";
import { startSignInConnector } from "../../fixtures/mcp/oauth-http.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { vi.useRealTimers(); vi.restoreAllMocks(); for (const stop of cleanup.splice(0)) await stop(); });

const pasteReturn = "http://localhost:47813/return";
const notStarted = "This sign-in was not started here, or took too long. Start it again from the MCP server's page.";
type Provider = Awaited<ReturnType<typeof startSignInConnector>>;
type Transport = { scopes?: string[]; clientId?: string; clientSecret?: boolean };

/** A person who opens the server at this address and not at `localhost`. */
const at = async (server: TestServer, origin: string, username = "ada") => {
  const client = new TestClient(server.port, origin, new URL(origin).host);
  expect((await client.signIn("signin", { username, password: client.password })).state).toBe("signed-in");
  await client.connect();
  return client;
};
const home = async () => {
  const server = await startTestServer();
  cleanup.push(() => server.stop());
  await server.administrator();
  return { server, client: await at(server, "http://192.168.1.9:8080") };
};
/** A server with an address of its own, behind a proxy that brings the certificate. */
const proxied = async (origin: string) => {
  const server = await startTestServer({ env: { NH_PUBLIC_URL: origin, NH_TRUSTED_PROXY: "127.0.0.1" } });
  cleanup.push(() => server.stop());
  const client = new TestClient(server.port, origin, new URL(origin).host);
  expect((await client.signIn("setup", { code: server.setupCode(), username: "ada", password: client.password })).state).toBe("signed-in");
  await client.connect();
  return { server, client };
};
const provide = async (redirect = pasteReturn, options?: Parameters<typeof startSignInConnector>[1]) => { const provider = await startSignInConnector(redirect, options); cleanup.push(provider.close); return provider; };
const join = async (server: TestServer, ada: TestClient, username: string, origin = "http://192.168.1.9:8080") => {
  const { code } = await ada.confirmed("users.invite", { role: "member" });
  const client = new TestClient(server.port, origin, new URL(origin).host);
  await client.signIn("invitation", { code, username, password: client.password });
  await client.connect();
  return client;
};
const settle = async (client: TestClient, id: string) => {
  const find = async () => (await client.call("connectors.list", {})).find((each) => each.id === id);
  await expect.poll(async () => (await find())?.state, { timeout: 10_000 }).not.toMatch(/starting|installing/);
  return find();
};
const allow = async (client: TestClient, ...providers: Provider[]) => {
  const { allowedPrivate, hostList } = await client.call("server.settings", {});
  const urls = providers.flatMap((each) => [each.url, each.provider]).map((url) => new URL(url));
  await client.confirmed("server.updateSettings", { allowedPrivate: [...allowedPrivate, ...urls.map((url) => url.host)], hostList: [...new Set([...hostList, ...urls.map((url) => url.hostname)])] });
};
const save = async (client: TestClient, provider: Provider, { name = "Notes", shared = false, credential = false, values, ...transport }: Transport & { name?: string; shared?: boolean; credential?: boolean; values?: Record<string, string> } = {}) => {
  await allow(client, provider);
  return (await client.confirmed("connectors.save", { name, scope: shared ? "shared" : "personal", sharedCredential: credential, transport: { type: "remote", url: provider.url, headers: {}, secretHeaders: [], clientId: "", ...transport }, ...(values && { values }) })).id;
};
/** Switches it on and agrees to its two hosts. */
const use = async (client: TestClient, id: string, provider: Provider) => {
  await client.confirmed("connectors.enable", { id, enabled: true });
  await client.confirmed("connectors.consent", { id, consent: new URL(provider.url).host, hosts: ["localhost"] });
  return settle(client, id);
};
/** Agrees on the service's page. Returns the address the browser is sent to, which the person copies. */
const agree = async (url: string) => { const answer = await fetch(url, { redirect: "manual" }); expect(answer.status, await answer.text()).toBe(302); return answer.headers.get("location") as string; };
const open = async (client: TestClient, id: string, back?: "itself" | "paste") => agree((await client.call("connectors.signIn", { id, ...(back && { return: back }) })).url);
const paste = async (client: TestClient, id: string, address: string) => { await client.call("connectors.finishSignIn", { id, address }); return settle(client, id); };
const visit = async (client: TestClient, address: string) => { const { pathname, search } = new URL(address); return client.http("GET", pathname + search); };

describe("a person at a home address", () => {
  it("pastes the address the browser could not open", async () => {
    const { client } = await home();
    const provider = await provide();
    const id = await save(client, provider);
    expect((await use(client, id, provider))?.state).toBe("needs-sign-in");
    const started = Date.now();
    const answer = await client.call("connectors.signIn", { id });
    expect(answer.return).toBe("paste");
    const minutes = (Date.parse(answer.expiresAt) - started) / 60_000;
    expect(minutes).toBeGreaterThan(14.9);
    expect(minutes).toBeLessThan(15.5);
    expect(provider.registered).toEqual([expect.objectContaining({ application_type: "native", redirect_uris: [pasteReturn] })]);
    const address = await agree(answer.url);
    expect(address).toMatch(/^http:\/\/localhost:47813\/return\?code=/);
    expect(await paste(client, id, `  ${address}\n`)).toMatchObject({ state: "ready", signedIn: true });
    // Signed in again, the app keeps the name it registered under.
    expect(await paste(client, id, new URL(await open(client, id)).search.slice(1))).toMatchObject({ state: "ready" });
    expect(await paste(client, id, new URL(await open(client, id)).search)).toMatchObject({ state: "ready" });
    expect(provider.seen).toEqual({ registrations: 1, badVerifiers: 0 });
  });
  it("chooses permissions first and is registered only once for it", async () => {
    const { client } = await home();
    const provider = await provide(pasteReturn, { scopes: ["read", "write"] });
    const id = await save(client, provider);
    await use(client, id, provider);
    expect((await client.call("connectors.signIn", { id })).choose?.offered).toEqual(["read", "write"]);
    const { url } = await client.call("connectors.signIn", { id, scopes: ["read"] });
    expect(await paste(client, id, await agree(url))).toMatchObject({ state: "ready" });
    expect([provider.asked, provider.seen.registrations]).toEqual([["read"], 1]);
  });
  it("reads what is wrong with what was pasted", async () => {
    const { client } = await home();
    const provider = await provide();
    const id = await save(client, provider);
    await use(client, id, provider);
    const { url } = await client.call("connectors.signIn", { id });
    const wrong = "That is not the address from the sign-in. It starts with http://localhost:47813/return.";
    // The page of the service has a state too, and must not use it up.
    for (const address of ["", "hello", "https://example.com/", `${pasteReturn}?code=x`, url]) await expect(client.call("connectors.finishSignIn", { id, address }), address).rejects.toThrow(wrong);
    const state = new URL(url).searchParams.get("state") as string;
    await expect(client.call("connectors.finishSignIn", { id, address: `${pasteReturn}?error=access_denied&error_description=You+said+no&state=${state}` })).rejects.toThrow("The sign-in was not completed: You said no");
  });
  it("can do it once, alone and within 15 minutes", async () => {
    const { server, client } = await home();
    const provider = await provide();
    const id = await save(client, provider, { shared: true });
    await use(client, id, provider);
    const bob = await join(server, client, "bob");
    await use(bob, id, provider);
    const address = await open(client, id);
    await expect(bob.call("connectors.finishSignIn", { id, address })).rejects.toThrow(notStarted);
    expect((await paste(client, id, address))?.state).toBe("ready");
    await expect(client.call("connectors.finishSignIn", { id, address })).rejects.toThrow(notStarted);
    const late = await open(client, id);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 16 * 60_000 });
    await expect(client.call("connectors.finishSignIn", { id, address: late })).rejects.toThrow(notStarted);
  });
  it("cannot use an address for another MCP server, and it still works for its own", async () => {
    const { client } = await home();
    const [first, second] = [await provide(), await provide()];
    const ids = [await save(client, first), await save(client, second, { name: "Other" })] as const;
    await use(client, ids[0], first);
    await use(client, ids[1], second);
    const address = await open(client, ids[0]);
    await expect(client.call("connectors.finishSignIn", { id: ids[1], address })).rejects.toThrow(notStarted);
    expect((await paste(client, ids[0], address))?.state).toBe("ready");
  });
  it("is told when the service refuses the code, and the sign-in before stays", async () => {
    const { client } = await home();
    const provider = await provide();
    const id = await save(client, provider);
    await use(client, id, provider);
    expect((await paste(client, id, await open(client, id)))?.state).toBe("ready");
    const address = await open(client, id);
    provider.forgetCodes();
    await expect(client.call("connectors.finishSignIn", { id, address })).rejects.toThrow("The service no longer accepts this address. Start the sign-in again and paste the address sooner.");
    await client.call("connectors.restart", { id });
    expect((await settle(client, id))?.state).toBe("ready");
  });
  it("is registered anew when the service no longer knows the app", async () => {
    const { client } = await home();
    const provider = await provide();
    const id = await save(client, provider);
    await use(client, id, provider);
    // As when the person is asked for permissions first: two are under way with one registration.
    const [, address] = [await open(client, id), await open(client, id)];
    expect(provider.seen.registrations).toBe(1);
    provider.refuseTokens("invalid_client");
    await expect(client.call("connectors.finishSignIn", { id, address })).rejects.toThrow("The sign-in could not be completed");
    provider.refuseTokens("");
    expect((await paste(client, id, await open(client, id)))?.state).toBe("ready");
    expect(provider.clients.at(-1)).toBe("client-2");
  });
  it("has to sign in again whatever reason the service gives for not renewing", async () => {
    const { client } = await home();
    const provider = await provide();
    const id = await save(client, provider);
    await use(client, id, provider);
    for (const error of ["invalid_grant", "invalid_request", "bad_refresh_token"]) {
      provider.refuseTokens("");
      expect((await paste(client, id, await open(client, id)))?.state, error).toBe("ready");
      provider.forgetTokens();
      provider.refuseTokens(error);
      await client.call("connectors.restart", { id });
      expect(await settle(client, id), error).toMatchObject({ state: "needs-sign-in", signedIn: false });
    }
  });
  it("can choose the other way back", async () => {
    const { client } = await home();
    const provider = await provide();
    const id = await save(client, provider);
    await use(client, id, provider);
    // This service lets nobody come back over plain http but to the person's own computer.
    await expect(client.call("connectors.signIn", { id, return: "itself" })).rejects.toThrow("The sign-in could not start");
    expect(provider.registered.at(-1)).toMatchObject({ application_type: "web", redirect_uris: ["http://192.168.1.9:8080/api/connector-return"] });
    expect(await client.call("connectors.signIn", { id })).toMatchObject({ return: "paste" });
  });
  it("finishes it in a browser only: neither a key nor the log gets the code", async () => {
    const said: string[] = [];
    for (const way of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, way).mockImplementation((...parts: unknown[]) => { said.push(parts.map(String).join(" ")); });
    const { server, client } = await home();
    const provider = await provide();
    const id = await save(client, provider);
    await use(client, id, provider);
    expect(methodAccess["connectors.finishSignIn"]).toBe("browser");
    const { key } = await client.confirmed("apiKeys.create", { name: "k", access: "change" });
    const [refused, good] = [await open(client, id), await open(client, id)];
    provider.forgetCodes();
    const answer = await fetch(`http://localhost:${server.port}/api/v1/connectors.finishSignIn`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ params: { id, address: good } }) });
    expect(answer.status).toBe(403);
    const problems = await Promise.all([refused, good].map((address) => client.call("connectors.finishSignIn", { id, address }).then(() => "", (error: Error) => error.message)));
    expect((await paste(client, id, await open(client, id)))?.state).toBe("ready");
    const written = [...server.log, ...said, ...problems, JSON.stringify(client.events), JSON.stringify(await client.call("connectors.list", {}))].join("\n");
    for (const address of [refused, good]) for (const name of ["code", "state"]) expect(written).not.toContain(new URL(address).searchParams.get(name));
    expect(said.filter((line) => line.includes("[mcp-sdk]"))).toEqual([]);
  });
});

describe("what a sign-in begins with", () => {
  it("switching on registers nothing, also where registering would be refused", async () => {
    const { client } = await home();
    const provider = await provide();
    const id = await save(client, provider);
    expect((await use(client, id, provider))?.state).toBe("needs-sign-in");
    await client.call("connectors.restart", { id });
    expect((await settle(client, id))?.state).toBe("needs-sign-in");
    expect(provider.registered).toEqual([]);
  });
  it("another connection does not disturb a sign-in, nor does a second tab", async () => {
    const { server, client } = await home();
    const provider = await provide();
    const id = await save(client, provider, { shared: true, credential: true });
    await use(client, id, provider);
    const bob = await join(server, client, "bob");
    const address = await open(client, id);
    expect((await use(bob, id, provider))?.state).toBe("needs-sign-in");
    await bob.call("connectors.restart", { id });
    await settle(bob, id);
    const tab = await at(server, `http://localhost:${server.port}`);
    expect(await tab.call("connectors.signIn", { id })).toMatchObject({ return: "itself" });
    expect((await paste(client, id, address))?.state).toBe("ready");
    expect(provider.seen).toEqual({ registrations: 2, badVerifiers: 0 });
    await bob.call("connectors.restart", { id });
    expect((await settle(bob, id))?.state).toBe("ready");
  });
  it("a connection that used the sign-in before cannot undo a newer one", () => {
    const stored = new Map<string, string>();
    const secrets = { get: (_owner: string, name: string) => stored.get(name), set: (_owner: string, name: string, value: string) => void stored.set(name, value), delete: (_owner: string, name: string) => void stored.delete(name), deleteAll: () => stored.clear() };
    const make = (start?: ConstructorParameters<typeof ConnectorSignIn>[0]["start"]) => new ConnectorSignIn({ secrets, owner: "ada", connectorId: "c", clientId: "", ...(start && { start }) });
    const signIn = (token: string) => {
      const under = make({ redirectUrl: pasteReturn, origin: "http://192.168.1.9:8080" });
      under.saveClientInformation({ client_id: `app-${token}`, redirect_uris: [pasteReturn] });
      return () => under.saveTokens({ access_token: token, token_type: "Bearer" });
    };
    signIn("one")();
    const [older, second] = [make(), signIn("two")];
    expect(older.tokens()?.access_token).toBe("one");
    // Nothing of a sign-in under way is in use before it succeeds.
    expect(make().clientInformation()).toMatchObject({ client_id: "app-one" });
    second();
    older.saveTokens({ access_token: "renewed", token_type: "Bearer" });
    for (const what of ["client", "tokens", "all"] as const) older.invalidateCredentials(what);
    expect(older.tokens()?.access_token).toBe("two");
    expect(older.clientInformation()).toMatchObject({ client_id: "app-two" });
    // Now it works with the newer one, and can renew that.
    older.saveTokens({ access_token: "three", token_type: "Bearer" });
    expect(make().tokens()?.access_token).toBe("three");
    expect([...stored.values()].join()).not.toContain("verifier");
  });
  it("a sign-in server on plain http is refused before any page opens", async () => {
    const { client } = await home();
    const metadata: Record<string, unknown> = { token_endpoint: "http://192.168.1.20/token", registration_endpoint: "http://192.168.1.20/register" };
    const provider = await provide(pasteReturn, { metadata });
    const id = await save(client, provider);
    await use(client, id, provider);
    await expect(client.call("connectors.signIn", { id })).rejects.toThrow("The sign-in of Notes runs over plain http, so no code is sent there. Use a key instead, or give the service an https address.");
    expect(provider.registered).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect((await client.call("privacy.log", {})).map((entry) => entry.host)).not.toContain("192.168.1.20");
    expect((await settle(client, id))?.state).toBe("needs-sign-in");
    // Repaired at the service, it works without anything to do here.
    for (const name of Object.keys(metadata)) metadata[name] = `${provider.provider}/${name.split("_")[0]?.replace("registration", "register")}`;
    expect((await paste(client, id, await open(client, id)))?.state).toBe("ready");
  });
  it("knows which token addresses are plain http", () => {
    const at = (token_endpoint: string) => sendsCodeInTheClear({ authorizationServerUrl: "https://a.example", authorizationServerMetadata: { token_endpoint } } as never);
    expect(["https://a.example/t", "http://localhost:1/t", "http://127.0.0.1/t", "http://[::1]/t", "http://x.localhost/t"].filter(at)).toEqual([]);
    expect(["http://a.example/t", "http://nas.lan/t", "http://192.168.1.20/t", "http://localhost.example/t"].every(at)).toBe(true);
    expect(sendsCodeInTheClear({ authorizationServerUrl: "http://192.168.1.20" })).toBe(true);
  });
});

describe("how the app names itself", () => {
  it("counts as public only with an https address that is no home address", () => {
    const at = (origin: string, homeNetwork = false) => reach({ origin, homeNetwork });
    for (const origin of ["https://nas.home.arpa", "https://nas.lan", "https://nas.lan.", "https://nas", "https://192.168.1.9", "https://[fd00::1]", "https://localhost", "http://app.example.org"]) expect(at(origin), origin).toBe("home");
    expect(at("https://app.example.org")).toBe("public");
    expect(at("https://app.example.org", true)).toBe("home");
  });
  it("registers at a private https address, which no service could read", async () => {
    const { client } = await proxied("https://nas.home.arpa");
    const back = "https://nas.home.arpa/api/connector-return";
    const provider = await provide(back, { metadata: { client_id_metadata_document_supported: true } });
    const id = await save(client, provider);
    await use(client, id, provider);
    const { url, return: way } = await client.call("connectors.signIn", { id });
    expect(way).toBe("itself");
    expect(provider.registered).toEqual([expect.objectContaining({ application_type: "web", redirect_uris: [back] })]);
    expect((await visit(client, await agree(url))).body).toContain("Signed in");
    expect((await settle(client, id))?.state).toBe("ready");
    expect(provider.clients).toEqual(["client-1"]);
    expect((await client.http("GET", "/oauth-client.json")).status).toBe(404);
    // A service that only reads documents is not sent to one it cannot reach.
    const reads = await provide(back, { readsDocuments: true });
    const other = await save(client, reads, { name: "Other" });
    await use(client, other, reads);
    await expect(client.call("connectors.signIn", { id: other })).rejects.toThrow("The sign-in could not start");
    expect(reads.clients).toEqual([]);
  });
  it("uses the document at a public address only where registering is not possible", async () => {
    const { client } = await proxied("https://app.example.org");
    const back = "https://app.example.org/api/connector-return";
    const both = await provide(back, { metadata: { client_id_metadata_document_supported: true } });
    const reads = await provide(back, { readsDocuments: true });
    const ids = [await save(client, both), await save(client, reads, { name: "Other" })] as const;
    await use(client, ids[0], both);
    await use(client, ids[1], reads);
    await visit(client, await open(client, ids[0]));
    await visit(client, await open(client, ids[1]));
    expect([(await settle(client, ids[0]))?.state, (await settle(client, ids[1]))?.state]).toEqual(["ready", "ready"]);
    expect(both.clients).toEqual(["client-1"]);
    expect(reads.clients).toEqual(["https://app.example.org/oauth-client.json"]);
    expect(reads.registered).toEqual([]);
    expect((await client.http("GET", "/oauth-client.json")).status).toBe(200);
  });
  it("can stand for the address of the browser, and keeps what was used", async () => {
    const { server, client } = await home();
    const provider = await provide();
    const id = await save(client, provider, { clientId: "{origin}" });
    expect((await use(client, id, provider))?.state).toBe("needs-sign-in");
    expect((await paste(client, id, await open(client, id)))?.state).toBe("ready");
    expect(provider.clients).toEqual(["http://192.168.1.9:8080"]);
    expect(provider.registered).toEqual([]);
    expect(server.core.services.secrets.get(server.core.services.accounts.users()[0]?.id as string, `connector:${id}:sign-in`)).toContain('"client_id":"http://192.168.1.9:8080"');
  });
});

describe("the secret of an app of one's own", () => {
  const app = { clientId: "my-app", clientSecret: true };
  it("is asked for, used and never comes back", async () => {
    const { client } = await home();
    const provider = await provide(pasteReturn, { secret: "swordfish-1" });
    const id = await save(client, provider, app);
    expect(await use(client, id, provider)).toMatchObject({ state: "needs-values", missingValues: ["client_secret"] });
    await expect(client.call("connectors.signIn", { id })).rejects.toThrow("client secret");
    await client.confirmed("connectors.setValues", { id, values: { client_secret: "swordfish-1" } });
    expect((await settle(client, id))?.state).toBe("needs-sign-in");
    expect((await paste(client, id, await open(client, id)))?.state).toBe("ready");
    expect(provider.clients).toEqual(["my-app"]);
    expect(JSON.stringify(await client.call("connectors.list", {}))).not.toContain("swordfish");
    // A wrong one is no reason to paste sooner.
    await client.confirmed("connectors.setValues", { id, values: { client_secret: "swordfish-2" } });
    await settle(client, id);
    const problem = await client.call("connectors.finishSignIn", { id, address: await open(client, id) }).then(() => "", (error: Error) => error.message);
    expect(problem).toMatch(/^The sign-in could not be completed: /);
    expect(problem).not.toContain("swordfish");
  });
  it("is the administrator's for a shared MCP server, and members are not asked for it", async () => {
    const { server, client } = await home();
    const provider = await provide(pasteReturn, { secret: "swordfish-1" });
    const id = await save(client, provider, { ...app, shared: true });
    const bob = await join(server, client, "bob");
    expect(await use(client, id, provider)).toMatchObject({ state: "needs-values", missingValues: ["client_secret"] });
    expect(await use(bob, id, provider)).toMatchObject({ state: "needs-sign-in", missingValues: [] });
    await expect(bob.confirmed("connectors.setValues", { id, values: { client_secret: "mine" } })).rejects.toThrow("Only an administrator can set the client secret of a shared MCP server.");
    await client.confirmed("connectors.setValues", { id, values: { client_secret: "swordfish-1" } });
    expect(await settle(client, id)).toMatchObject({ state: "needs-sign-in" });
    expect((await paste(bob, id, await open(bob, id)))?.state).toBe("ready");
    expect(JSON.stringify([await bob.call("connectors.list", {}), await client.call("connectors.list", {})])).not.toContain("swordfish");
    // One of the administrator's own signs in with the same app.
    expect((await paste(client, id, await open(client, id)))?.state).toBe("ready");
    await client.confirmed("connectors.delete", { id });
    expect(server.core.services.secrets.get("server", `connector:${id}:values`)).toBeUndefined();
  });
  it("can be given while adding a shared MCP server, with or without one credential for everyone", async () => {
    const { server, client } = await home();
    const provider = await provide(pasteReturn, { secret: "swordfish-1" });
    for (const credential of [false, true]) {
      const id = await save(client, provider, { ...app, name: `Notes ${credential}`, shared: true, credential, values: { client_secret: "swordfish-1" } });
      expect(await use(client, id, provider)).toMatchObject({ state: "needs-sign-in" });
      expect(server.core.services.secrets.get("server", `connector:${id}:values`)).toContain("swordfish-1");
    }
  });
});

const signInName = (id: string) => `connector:${id}:sign-in`;
const signedInAt = async (client: TestClient, provider: Provider, options: Parameters<typeof save>[2] = {}) => {
  const id = await save(client, provider, options);
  await use(client, id, provider);
  expect(await paste(client, id, await open(client, id))).toMatchObject({ state: "ready", signedIn: true });
  return id;
};
const userOf = (server: TestServer, username = "ada") => server.core.services.accounts.users().find((user) => user.username === username)?.id as string;
const secretsOf = (server: TestServer, owner: string, id: string) => ["values", "sign-in"].filter((name) => server.core.services.secrets.get(owner, `connector:${id}:${name}`) !== undefined);
/** Has the assistant call the tool, and returns what came of it. The card is agreed to. */
const callNote = async (server: TestServer, username = "ada", tool = "notes.secret_note") => {
  const { services } = server.core;
  const space = services.spaces.get(userOf(server, username));
  const conversation = space.createConversation({ kind: "chat", model: null, projectId: null } as never);
  const { callTool } = await import("../../../packages/core/src/tools/call-tool.ts");
  const context = { userId: space.id, conversation, outputCap: 5000, signal: new AbortController().signal, ask: async () => ({ kind: "permission", allow: true, always: false }) };
  return callTool(services.spaces, services.connectors, services).run({ name: tool } as never, context as never) as Promise<{ ok: boolean; text: string; detail: Record<string, unknown> }>;
};
const pushes = (client: TestClient) => client.events.filter(({ type }) => type === "connectors.changed").length;
/** Ten seconds pass at once. */
const hurry = () => { const real = AbortSignal.timeout.bind(AbortSignal); return vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => real(ms === 10_000 ? 100 : ms)); };

describe("a sign-in that ends during a call", () => {
  const lapsed = "The user has to sign in to Notes again. Tell them; do not try again.";
  it("is said at once, to the person and to the assistant", async () => {
    const { server, client } = await home();
    const provider = await provide();
    const id = await signedInAt(client, provider);
    expect(await callNote(server)).toMatchObject({ ok: true });
    provider.forgetTokens();
    expect(await callNote(server)).toMatchObject({ ok: false, text: lapsed, detail: { connectorId: id, needsSignIn: id } });
    expect(server.core.services.connectors.describe(userOf(server), id)).toMatchObject({ state: "needs-sign-in", signedIn: false, tools: [] });
    // Asked for once more, it is not passed off as a tool that does not exist.
    expect(await callNote(server)).toMatchObject({ ok: false, text: lapsed, detail: { needsSignIn: id } });
    expect((await paste(client, id, await open(client, id)))?.state).toBe("ready");
    expect(await callNote(server)).toMatchObject({ ok: true });
  });
  it("gives one push for three calls at once", async () => {
    const { server, client } = await home();
    const provider = await provide();
    const id = await signedInAt(client, provider);
    const { connectors, spaces } = server.core.services;
    const space = spaces.get(userOf(server));
    const [found] = (await connectors.tools(space.id)).filter((tool) => tool.connectorId === id);
    const conversation = space.createConversation({ kind: "chat", model: null, projectId: null } as never);
    await client.call("connectors.list", {});
    const before = pushes(client);
    provider.forgetTokens();
    const call = () => connectors.call(space.id, found as never, {}, async () => ({ kind: "cancelled" }) as never, new AbortController().signal, conversation).catch((error: { forModel?: string }) => error.forModel);
    expect(await Promise.all([call(), call(), call()])).toEqual([lapsed, lapsed, lapsed]);
    await client.call("connectors.list", {});
    expect(pushes(client) - before).toBe(1);
  });
  it("needs nobody when the service renews it", async () => {
    const { server, client } = await home();
    const provider = await provide();
    const id = await signedInAt(client, provider);
    provider.expireTokens();
    expect(await callNote(server)).toMatchObject({ ok: true });
    expect(server.core.services.connectors.describe(userOf(server), id)).toMatchObject({ state: "ready", signedIn: true });
  });
  it("sends a member to the administrator where everyone uses one sign-in, and goes on once that was renewed", async () => {
    const { server, client } = await home();
    const provider = await provide();
    const id = await signedInAt(client, provider, { shared: true, credential: true });
    const bob = await join(server, client, "bob");
    expect((await use(bob, id, provider))?.state).toBe("ready");
    provider.forgetTokens();
    const answer = await callNote(server, "bob");
    expect(answer.text).toBe("The administrator has to sign in to Notes again. Tell the user; do not try again.");
    expect(answer.detail).not.toHaveProperty("needsSignIn");
    await paste(client, id, await open(client, id));
    expect((await settle(bob, id))?.state).toBe("ready");
  });
});

describe("signing out", () => {
  it("asks the service before the sign-in is forgotten, for both of its tokens", async () => {
    const { server, client } = await home();
    const kept: boolean[] = [];
    let id = "";
    const provider = await provide(pasteReturn, { scopes: ["read", "write"], onRevoke: () => { kept.push(server.core.services.secrets.get(userOf(server), signInName(id)) !== undefined); } });
    id = await save(client, provider);
    await use(client, id, provider);
    const started = Date.now();
    await paste(client, id, await agree((await client.call("connectors.signIn", { id, scopes: ["read"] })).url));
    const before = (await client.call("connectors.list", {})).find((each) => each.id === id);
    expect(before?.grantedScopes).toEqual(["read"]);
    expect(Date.parse(before?.signedInAt as string)).toBeGreaterThanOrEqual(started - 1);
    const out = await client.call("connectors.signOut", { id });
    expect(out).toMatchObject({ endedAtService: true, signedIn: false });
    expect(out).not.toHaveProperty("signedInAt");
    expect(out).not.toHaveProperty("grantedScopes");
    expect(kept).toEqual([true, true]);
    expect(provider.revoked.map(({ token_type_hint: hint, client_id: app }) => [hint, app]).toSorted()).toEqual([["access_token", "client-1"], ["refresh_token", "client-1"]]);
    expect(provider.good()).toBe(0);
    expect(secretsOf(server, userOf(server), id)).toEqual([]);
    // Nothing is left to end.
    expect(await client.call("connectors.signOut", { id })).not.toHaveProperty("endedAtService");
  });
  it("proves itself with the secret of the app", async () => {
    const { client } = await home();
    const provider = await provide(pasteReturn, { secret: "swordfish-1", onRevoke: () => {} });
    const id = await signedInAt(client, provider, { clientId: "my-app", clientSecret: true, values: { client_secret: "swordfish-1" } });
    expect(await client.call("connectors.signOut", { id })).toMatchObject({ endedAtService: true });
    expect(provider.good()).toBe(0);
  });
  it("happens here also when the service does not answer for 10 seconds", async () => {
    const { server, client } = await home();
    const { promise, resolve } = Promise.withResolvers<void>();
    cleanup.push(resolve);
    const provider = await provide(pasteReturn, { onRevoke: () => promise });
    const id = await signedInAt(client, provider);
    const timers = hurry();
    const out = client.call("connectors.signOut", { id });
    // Nothing uses the sign-in while it is ending.
    await expect.poll(() => provider.revoked.length).toBe(2);
    await client.call("connectors.list", {});
    expect(server.core.services.connectors.readyNow(userOf(server)).some((tool) => tool.connectorId === id)).toBe(false);
    expect(await out).toMatchObject({ endedAtService: false, signedIn: false });
    expect(timers).toHaveBeenCalledWith(10_000);
    expect(secretsOf(server, userOf(server), id)).toEqual([]);
    const log = JSON.stringify(server.core.services.logLines);
    expect(log).toContain("was not told that an access ended");
    for (const { token } of provider.revoked) expect(log).not.toContain(token);
  });
  it("reaches the service also when the MCP server is switched off, and only for that", async () => {
    const { server, client } = await home();
    const provider = await provide(pasteReturn, { onRevoke: () => {} });
    const id = await signedInAt(client, provider);
    await client.call("connectors.enable", { id, enabled: false });
    const hosts = () => server.core.services.network.current().hosts.connector;
    expect(hosts()).toEqual([]);
    expect(await client.call("connectors.signOut", { id })).toMatchObject({ endedAtService: true, state: "off" });
    expect([provider.good(), hosts()]).toEqual([0, []]);
  });
  it("sends the tokens to no host that the person did not agree to, nor over plain http, and says so", async () => {
    const { server, client } = await home();
    for (const [index, address] of ["https://elsewhere.example/revoke", "http://192.168.1.77/revoke", "nonsense", undefined].entries()) {
      const provider = await provide(pasteReturn, address === undefined ? {} : { metadata: { revocation_endpoint: address } });
      const id = await signedInAt(client, provider, { name: `Notes ${index}` }).catch((error: unknown) => { if (address !== "nonsense") throw error; return undefined; });
      // The library takes no such address to begin with.
      if (id === undefined) continue;
      expect(await client.call("connectors.signOut", { id }), address).toMatchObject({ endedAtService: false, signedIn: false });
      expect(secretsOf(server, userOf(server), id)).toEqual([]);
    }
    expect(server.core.services.db.all("SELECT host FROM connection_log WHERE host IN ('elsewhere.example', '192.168.1.77')")).toEqual([]);
  });
});

describe("removing", () => {
  it("removes a shared server for all, and the service is asked to end the access of each", async () => {
    const { server, client } = await home();
    const provider = await provide(pasteReturn, { onRevoke: () => {} });
    const id = await signedInAt(client, provider, { shared: true });
    const [bob, eve] = [await join(server, client, "bob"), await join(server, client, "eve")];
    for (const each of [bob, eve]) { await use(each, id, provider); await paste(each, id, await open(each, id)); }
    const names = ["ada", "bob", "eve"];
    const { spaces, connectors } = server.core.services;
    for (const name of names) {
      expect(await callNote(server, name)).toMatchObject({ ok: true });
      connectors.setTool(userOf(server, name), id, "secret_note", "allow");
    }
    // One is switched off by its owner, and one account is disabled. Both have a sign-in all the same.
    await bob.call("connectors.enable", { id, enabled: false });
    await client.confirmed("users.update", { id: userOf(server, "eve"), disabled: true });
    const left = (name: string) => {
      const space = spaces.get(userOf(server, name));
      const count = (table: string) => space.db.all(`SELECT 1 AS one FROM ${table} WHERE connector_id = ?`, id).length;
      return { secrets: secretsOf(server, space.id, id), choices: count("connector_choices"), calls: count("connector_calls"), agreed: new Agreements(space.db).anyBelow("mcp-tool", `${id}/`) };
    };
    for (const name of names) expect(left(name), name).toEqual({ secrets: ["sign-in"], choices: 1, calls: 1, agreed: true });
    expect(provider.good()).toBe(6);
    await client.confirmed("connectors.delete", { id });
    for (const name of names) expect(left(name), name).toEqual({ secrets: [], choices: 0, calls: 0, agreed: false });
    expect(provider.good()).toBe(0);
    expect((await bob.call("connectors.list", {})).some((each) => each.id === id)).toBe(false);
  });
  it("waits for everyone's service at the same time, and removes in every case", async () => {
    const { server, client } = await home();
    const { promise, resolve } = Promise.withResolvers<void>();
    cleanup.push(resolve);
    const provider = await provide(pasteReturn, { onRevoke: () => promise });
    const id = await signedInAt(client, provider, { shared: true });
    const bob = await join(server, client, "bob");
    await use(bob, id, provider);
    await paste(bob, id, await open(bob, id));
    const timers = hurry();
    await client.confirmed("connectors.delete", { id });
    expect(provider.revoked).toHaveLength(4);
    expect(timers.mock.calls.filter(([ms]) => ms === 10_000)).toHaveLength(2);
    for (const name of ["ada", "bob"]) expect(secretsOf(server, userOf(server, name), id)).toEqual([]);
  });
  it("ends one sign-in for everyone once", async () => {
    const { server, client } = await home();
    const provider = await provide(pasteReturn, { onRevoke: () => {} });
    const id = await signedInAt(client, provider, { shared: true, credential: true });
    const bob = await join(server, client, "bob");
    await use(bob, id, provider);
    await client.confirmed("connectors.delete", { id });
    expect(provider.revoked).toHaveLength(2);
    expect(secretsOf(server, "server", id)).toEqual([]);
  });
});
