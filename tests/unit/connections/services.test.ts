import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { readConfig } from "../../../apps/server/src/config.ts";
import { type ServiceEntry, services } from "../../../packages/core/src/connectors/services.ts";
import { ConnectorName, methodAccess, Service } from "../../../packages/protocol/src/index.ts";
import { TestClient } from "../../fixtures/client.ts";
import { FakeWeb } from "../../fixtures/fake-web.ts";
import { startLooksAndPosts } from "../../fixtures/mcp/looks-and-posts.ts";
import { startSignInConnector } from "../../fixtures/mcp/oauth-http.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0).reverse()) await stop(); });

const origin = "http://192.168.1.9:8080";
const pasteReturn = "http://localhost:47813/return";
const key = "key-heron-4711";
const onlyAdministrators = "Only an administrator can do this.";

const enter = async (server: TestServer, how: "signin" | "invitation", body: { username: string; code?: string }) => {
  const client = new TestClient(server.port, origin, new URL(origin).host);
  expect((await client.signIn(how, { ...body, password: client.password })).state).toBe("signed-in");
  await client.connect();
  return client;
};
/** An administrator and a member at a home address. No request leaves this computer: every name leads to the pretended web, which is empty. */
const home = async (env: Record<string, string> = {}) => {
  const web = new FakeWeb();
  const server = await startTestServer({ env, web });
  cleanup.push(() => server.stop());
  await server.administrator();
  const ada = await enter(server, "signin", { username: "ada" });
  const { code } = await ada.confirmed("users.invite", { role: "member" });
  return { server, web, ada, bob: await enter(server, "invitation", { username: "bob", code }) };
};
/** Puts an entry into the list for one test. */
const offer = (change: Partial<ServiceEntry> = {}): ServiceEntry => {
  const entry: ServiceEntry = {
    id: "test-notes", name: "Test notes", category: "notes", summary: "Notes for a test", kind: "remote", address: "https://mcp.example.com/mcp", asksAddress: false, hosts: ["mcp.example.com"], shareable: true,
    ways: [{ way: "none", steps: [], wanted: [] }], access: [{ id: "read", title: "Read only", headers: {}, scopes: [] }, { id: "change", title: "Read and change", headers: {}, scopes: [] }],
    reads: ["notes"], changes: ["notes"], sees: "It sees what the assistant asks for.", manageUrl: "", checked: "2026-12-22", quietTools: [], ...change,
  };
  services.push(entry);
  cleanup.push(() => { services.splice(services.indexOf(entry), 1); });
  return entry;
};
const keyWay: ServiceEntry["ways"] = [{ way: "key", steps: [], wanted: [{ name: "key", title: "Key", help: "", secret: true, required: true, initial: "" }] }];
const input = (change: object = {}) => ({ serviceId: "test-notes", name: "Notes", scope: "personal" as const, way: "none", access: "read" as const, values: {}, readWithoutAsking: false, ...change });
const provide = async (options?: Parameters<typeof startSignInConnector>[1]) => { const provider = await startSignInConnector(pasteReturn, options); cleanup.push(provider.close); return provider; };
const board = async () => { const made = await startLooksAndPosts(); cleanup.push(made.close); return made; };
const list = async (client: TestClient) => (await client.call("connectors.list", {})).filter((each) => each.transport.type !== "built-in");
const settle = async (client: TestClient, id: string) => {
  const find = async () => (await list(client)).find((each) => each.id === id);
  await expect.poll(async () => (await find())?.state, { timeout: 10_000 }).not.toMatch(/starting|installing/);
  return find();
};
const allowPrivate = async (ada: TestClient, ...urls: string[]) => { const { allowedPrivate } = await ada.call("server.settings", {}); await ada.confirmed("server.updateSettings", { allowedPrivate: [...allowedPrivate, ...urls.map((url) => new URL(url).host)] }); };
const lists = async (ada: TestClient) => { const { allowedPrivate, hostList } = await ada.call("server.settings", {}); return { allowedPrivate, hostList }; };
/** Signs in on the service's page and brings the address back. */
const signIn = async (client: TestClient, id: string) => {
  const { url } = await client.call("connectors.signIn", { id });
  const answer = await fetch(url, { redirect: "manual" });
  expect(answer.status).toBe(302);
  await client.call("connectors.finishSignIn", { id, address: answer.headers.get("location") as string });
  return { url: new URL(url), connector: await settle(client, id) };
};

describe("the list of services", () => {
  it("holds only sound entries", () => {
    expect(services.length).toBeGreaterThan(20);
    expect(new Set(services.map(({ id }) => id)).size).toBe(services.length);
    for (const entry of services) {
      const { id, address, asksAddress, hosts, ways, access } = entry;
      expect(Service.safeParse({ ...entry, blocked: "" }).error, id).toBeUndefined();
      // The name is what the MCP server is called at first.
      expect(ConnectorName.safeParse(entry.name).success, id).toBe(true);
      expect(asksAddress, id).toBe(address.includes("{host}"));
      if (entry.kind === "account") {
        const { account } = entry;
        expect([entry.shareable, ways.map(({ way }) => way), entry.checked, entry.quietTools, address], id).toEqual([false, ["app-password"], "", [], asksAddress ? "https://{host}/" : ""]);
        for (const host of hosts) expect(host, id).toMatch(/^(\{host\}|(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+:\d+)$/);
        for (const url of [account?.calendar, account?.contacts, account?.files]) if (url !== undefined) expect(url, id).toMatch(/^https:\/\/[^/]+\/(.*\/)?$/);
        continue;
      }
      for (const each of [address, ...access.flatMap((one) => one.address ?? [])]) {
        if (!asksAddress) expect(new URL(each).protocol, id).toBe("https:");
        expect(hosts, id).toContain(asksAddress ? "{host}" : new URL(each).host);
      }
      expect(hosts.filter((host) => host !== "{host}" && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)), id).toEqual([]);
      for (const { way, steps, wanted } of ways) {
        expect(wanted.filter(({ required }) => required).map(({ name }) => name).toSorted(), `${id} ${way}`).toEqual({ register: [], none: [], "own-address": [], "app-password": [], "own-app": ["client_id", ...(entry.clientSecret ? ["client_secret"] : [])], key: entry.key === "basic" ? ["email", "key"] : ["key"] }[way]);
        for (const { url, copy } of steps) { if (url !== undefined) expect(url, id).toMatch(/^https:\/\//); if (copy !== undefined) expect(copy.replaceAll(/\{(return|origin)\}/g, ""), id).not.toMatch(/[{}]/); }
      }
      expect(ways.some(({ way }) => way === "own-address"), id).toBe(entry.clientId === "{origin}");
      expect(ways.some(({ way }) => way === "key"), id).toBe(entry.key !== undefined);
      if (entry.manageUrl) expect(new URL(entry.manageUrl).protocol, id).toBe("https:");
      // Nobody has signed in to any of them yet, so none may be shown as tried.
      expect([entry.checked, entry.quietTools], id).toEqual(["", []]);
    }
  });
  it("does not show people what nobody has tried, unless the server is told to", async () => {
    expect(readConfig({}).ok && readConfig({})).toMatchObject({ config: { core: { untriedServices: false } } });
    offer();
    offer({ id: "untried", checked: "" });
    const { ada, bob } = await home();
    for (const person of [ada, bob]) expect((await person.call("connectors.services", {})).map(({ id }) => id)).toEqual(["test-notes"]);
    await expect(ada.confirmed("connectors.addService", input({ serviceId: "untried" }))).rejects.toMatchObject({ code: "not-found" });
    const other = await home({ NH_UNTRIED_SERVICES: "1" });
    expect((await other.ada.call("connectors.services", {})).find(({ id }) => id === "untried")).toMatchObject({ checked: "" });
  });
  it("fills in what has to be copied, and sends nothing that is only for the server", async () => {
    offer({ ways: [{ way: "own-app", steps: [{ text: "Return address", copy: "{return}" }, { text: "Address", copy: "{origin}" }], wanted: [] }], access: [{ id: "read", title: "Read only", headers: { "X-Look": "true" }, scopes: ["notes.read"] }], quietTools: ["look"] });
    const { ada, web } = await home();
    const [service] = await ada.call("connectors.services", {});
    expect(service).toMatchObject({ blocked: "", ways: [{ steps: [{ copy: pasteReturn }, { copy: origin }] }], access: [{ id: "read", title: "Read only" }] });
    expect(JSON.stringify(service)).not.toMatch(/X-Look|notes\.read|quietTools/);
    // Nothing was looked up or contacted for it.
    expect(web.lookups()).toEqual([]);
  });
});

describe("adding a service", () => {
  it("connects with one password", async () => {
    const provider = await provide({ scopes: ["notes.read", "notes.write"] });
    offer({ address: provider.url, hosts: [new URL(provider.url).host, new URL(provider.provider).host], ways: [{ way: "register", steps: [], wanted: [] }], access: [{ id: "read", title: "Read only", headers: {}, scopes: ["notes.read"] }], authorizeExtras: { prompt: "consent" } });
    const { ada } = await home();
    await allowPrivate(ada, provider.url, provider.provider);
    await expect(ada.call("connectors.addService", input({ way: "register" }))).rejects.toMatchObject({ code: "password-required" });
    expect(provider.received).toEqual([]);
    const { connector, parts, certificate } = await ada.confirmed("connectors.addService", input({ way: "register" }));
    expect([parts, certificate]).toEqual([[], null]);
    expect(await settle(ada, connector?.id as string)).toMatchObject({ state: "needs-sign-in", serviceId: "test-notes", enabled: true, consent: new URL(provider.url).host, hosts: [new URL(provider.provider).host] });
    const signedIn = await signIn(ada, connector?.id as string);
    expect(signedIn.connector).toMatchObject({ state: "ready", signedIn: true });
    expect(signedIn.url.searchParams.get("prompt")).toBe("consent");
    expect(provider.asked).toEqual(["notes.read"]);
  });
  it("signs in with an app of the person's own, also where the service answers strangers", async () => {
    const provider = await provide({ secret: "app-secret-heron", asksLate: true });
    offer({
      address: provider.url, hosts: [new URL(provider.url).host, new URL(provider.provider).host], clientSecret: true, authorizeExtras: { access_type: "offline", scope: "" },
      ways: [{ way: "own-app", steps: [], wanted: ["client_id", "client_secret"].map((name) => ({ name, title: name === "client_id" ? "Client ID" : "Client secret", help: "", secret: name === "client_secret", required: true, initial: "" })) }],
    });
    const { ada } = await home();
    await allowPrivate(ada, provider.url, provider.provider);
    await expect(ada.confirmed("connectors.addService", input({ way: "own-app", values: { client_id: "app-1" } }))).rejects.toMatchObject({ message: "Client secret is missing." });
    const added = await ada.confirmed("connectors.addService", input({ way: "own-app", values: { client_id: " app-1 ", client_secret: "app-secret-heron" } }));
    const id = added.connector?.id as string;
    expect(await settle(ada, id)).toMatchObject({ state: "needs-sign-in" });
    const { url, connector } = await signIn(ada, id);
    expect(connector).toMatchObject({ state: "ready", signedIn: true, transport: { clientId: "app-1", clientSecret: true } });
    // An extra without a text takes away what the library would ask for.
    expect([url.searchParams.get("client_id"), url.searchParams.get("access_type"), url.searchParams.has("scope")]).toEqual(["app-1", "offline", false]);
    expect(provider.registered).toEqual([]);
    expect(JSON.stringify([added, connector])).not.toContain("app-secret-heron");
  });
  it("is not offered to a member whose administrator has not listed the host", async () => {
    offer();
    const { ada, bob, web } = await home();
    const refusal = "Your administrator has to allow mcp.example.com first.";
    expect(await bob.call("connectors.services", {})).toMatchObject([{ blocked: refusal }]);
    expect(await ada.call("connectors.services", {})).toMatchObject([{ blocked: "" }]);
    const before = await list(bob);
    await expect(bob.confirmed("connectors.addService", input())).rejects.toMatchObject({ code: "refused", message: refusal });
    expect(await list(bob)).toEqual(before);
    expect(web.lookups()).toEqual([]);
    await ada.confirmed("server.updateSettings", { hostList: ["mcp.example.com:443"] });
    expect(await bob.call("connectors.services", {})).toMatchObject([{ blocked: "" }]);
    await ada.confirmed("server.updateSettings", { offline: true });
    for (const person of [ada, bob]) {
      const [service] = await person.call("connectors.services", {});
      expect(service?.blocked).toBe("The server's offline switch is on, so nothing can be reached. An administrator can switch it off in the server settings.");
      await expect(person.confirmed("connectors.addService", input())).rejects.toMatchObject({ message: service?.blocked });
    }
    expect(web.lookups()).toEqual([]);
  });
  it("lets only an administrator decide for others", async () => {
    offer();
    offer({ id: "home", address: "http://{host}:8123/mcp", asksAddress: true, hosts: ["{host}"] });
    const { ada, bob, web } = await home();
    await ada.confirmed("server.updateSettings", { hostList: ["mcp.example.com"] });
    const before = [await list(ada), await list(bob), await lists(ada)];
    for (const change of [{ scope: "shared" as const }, { offerToMembers: true }, { allowPrivate: true }, { serviceId: "home", address: "192.168.1.7", allowPrivate: true }]) {
      await expect(bob.confirmed("connectors.addService", input(change))).rejects.toMatchObject({ code: "refused", message: onlyAdministrators });
    }
    expect([await list(ada), await list(bob), await lists(ada)]).toEqual(before);
    expect(web.lookups()).toEqual([]);
  });
  it("has everyone sign in for themselves", async () => {
    const provider = await provide();
    const hosts = [new URL(provider.url).host, new URL(provider.provider).host];
    offer({ address: provider.url, hosts, ways: [{ way: "register", steps: [], wanted: [] }] });
    const { ada, bob } = await home();
    await allowPrivate(ada, provider.url, provider.provider);
    const { connector } = await ada.confirmed("connectors.addService", input({ way: "register", scope: "shared", offerToMembers: true }));
    const id = connector?.id as string;
    expect(connector).toMatchObject({ scope: "shared", sharedCredential: false });
    expect((await lists(ada)).hostList).toEqual(hosts);
    expect((await signIn(ada, id)).connector).toMatchObject({ state: "ready" });
    await bob.confirmed("connectors.enable", { id, enabled: true });
    await bob.confirmed("connectors.consent", { id, consent: hosts[0] as string, hosts: [hosts[1] as string] });
    expect(await settle(bob, id)).toMatchObject({ state: "needs-sign-in", signedIn: false });
    expect((await signIn(bob, id)).connector).toMatchObject({ state: "ready" });
    const tokens = [];
    for (const person of [ada, bob]) {
      const from = provider.received.length;
      await person.call("connectors.restart", { id });
      expect(await settle(person, id)).toMatchObject({ state: "ready" });
      tokens.push([...new Set(provider.received.slice(from).flatMap((line) => /"authorization":"Bearer ([^"]+)"/.exec(line)?.[1] ?? []))]);
    }
    expect(tokens.map((each) => each.length)).toEqual([1, 1]);
    expect(tokens[0]).not.toEqual(tokens[1]);
  });
  it("counts a port on the list of hosts", async () => {
    const { ada, bob } = await home();
    const agree = async (name: string, address: string) => {
      const { id, consent } = await bob.confirmed("connectors.save", { name, scope: "personal", transport: { type: "remote", url: address, headers: {}, secretHeaders: [], clientId: "" } });
      return bob.confirmed("connectors.consent", { id, consent });
    };
    await ada.confirmed("server.updateSettings", { hostList: ["nas.example:8123"] });
    expect(await agree("One", "http://nas.example:8123/mcp")).toMatchObject({ consent: "nas.example:8123" });
    await expect(agree("Two", "http://nas.example:8124/mcp")).rejects.toMatchObject({ code: "refused" });
    offer({ address: "http://{host}:8123/mcp", asksAddress: true, hosts: ["{host}"] });
    expect(await bob.call("connectors.services", {})).toMatchObject([{ blocked: "" }]);
    expect((await bob.confirmed("connectors.addService", input({ name: "Three", address: "nas.example" }))).connector).toMatchObject({ consent: "nas.example:8123" });
    await expect(bob.confirmed("connectors.addService", input({ name: "Four", address: "nas.example:8124" }))).rejects.toMatchObject({ message: "Your administrator has to allow nas.example:8124 first." });
    await ada.confirmed("server.updateSettings", { hostList: ["nas.example"] });
    for (const port of [8123, 8124]) expect(await agree(`Any ${port}`, `http://nas.example:${port}/mcp`)).toMatchObject({ consent: `nas.example:${port}` });
  });
  it("does not follow a member's service to a port that is not listed", async () => {
    const asked: string[] = [];
    const listen = async (leadsTo: () => string) => {
      const http = createServer((request, response) => { asked.push(`${request.headers.host} ${request.url}`); response.writeHead(401, { "www-authenticate": `Bearer resource_metadata="${leadsTo()}/about"` }).end(); });
      await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
      cleanup.push(() => { http.closeAllConnections(); http.close(); });
      return `127.0.0.1:${(http.address() as AddressInfo).port}`;
    };
    const other = await listen(() => "http://127.0.0.1");
    const listed = await listen(() => `http://${other}`);
    const { ada, bob } = await home();
    await allowPrivate(ada, `http://${listed}`, `http://${other}`);
    offer({ address: `http://${listed}/mcp`, hosts: [listed] });
    const connects = async (name: string) => { const { connector } = await bob.confirmed("connectors.addService", input({ name })); await settle(bob, connector?.id as string); return asked.splice(0).join(); };
    await ada.confirmed("server.updateSettings", { hostList: [listed] });
    const first = await connects("One");
    expect(first).toContain(listed);
    expect(first).not.toContain(other);
    await ada.confirmed("server.updateSettings", { hostList: ["127.0.0.1"] });
    expect(await connects("Two")).toContain(`${other} /about`);
  });
  it("takes no address where the list has one", async () => {
    offer();
    const { ada, web } = await home();
    for (const address of ["https://elsewhere.example/mcp", "https://mcp.example.com/mcp", ""]) await expect(ada.confirmed("connectors.addService", input({ address }))).rejects.toMatchObject({ code: "invalid", message: "The address of Test notes cannot be changed." });
    expect(await list(ada)).toEqual([]);
    expect(web.lookups()).toEqual([]);
  });
  it("reads the address of a service at home as people write it", async () => {
    offer({ address: "http://{host}:8123/api/mcp", asksAddress: true, hosts: ["{host}"] });
    const { ada } = await home();
    const written: [string, string][] = [["home.example", "http://home.example:8123/api/mcp"], ["http://home.example/", "http://home.example:8123/api/mcp"], ["home.example:9000", "http://home.example:9000/api/mcp"], ["https://home.example", "https://home.example/api/mcp"], ["http://home.example:80", "http://home.example/api/mcp"], ["https://home.example/house/api/mcp", "https://home.example/house/api/mcp"], ["home.example/house", "http://home.example:8123/house/api/mcp"]];
    for (const [address, url] of written) {
      const { connector } = await ada.confirmed("connectors.addService", input({ address }));
      expect(connector?.transport, address).toMatchObject({ url });
      await ada.confirmed("connectors.delete", { id: connector?.id as string });
    }
    for (const address of [undefined, "", "two words", "ftp://home.example", "http://ada:secret@home.example", "home.example?x=1", "${key}.example", "{host}"]) await expect(ada.confirmed("connectors.addService", input({ address })), String(address)).rejects.toMatchObject({ code: "invalid" });
    expect(await list(ada)).toEqual([]);
  });
  it("reaches a private address only with the administrator's tick, and leaves nothing behind without it", async () => {
    const { url } = await board();
    offer({ address: "http://{host}:1/mcp", asksAddress: true, hosts: ["{host}"], key: "bearer", ways: keyWay });
    const { ada, bob } = await home();
    const { host } = new URL(url);
    const before = [await list(ada), await lists(ada)];
    const request = input({ address: host, way: "key", values: { key } });
    await expect(ada.confirmed("connectors.addService", request)).rejects.toMatchObject({ code: "refused", message: "127.0.0.1 is a private address. Tick \"Let the server reach this private address\" to go on." });
    await expect(bob.confirmed("connectors.addService", request)).rejects.toMatchObject({ code: "refused", message: "127.0.0.1 is on this server's private network. Ask the administrator to list it as allowed." });
    expect([await list(ada), await lists(ada)]).toEqual(before);
    const { connector } = await ada.confirmed("connectors.addService", { ...request, allowPrivate: true });
    expect(await settle(ada, connector?.id as string)).toMatchObject({ state: "ready" });
    expect((await lists(ada)).allowedPrivate).toEqual([...(before[1] as { allowedPrivate: string[] }).allowedPrivate, host]);
    expect(await ada.call("server.audit", {})).toContainEqual(expect.objectContaining({ user: "ada", action: "allowed a private address", detail: host }));
  });
  it("knows a private address that is on the list in another form, and adds only what the settings page can save again", async () => {
    offer({ address: "http://{host}:8123/mcp", asksAddress: true, hosts: ["{host}"] });
    const { ada } = await home();
    await ada.confirmed("server.updateSettings", { allowedPrivate: ["*.lan"] });
    await ada.confirmed("connectors.addService", input({ address: "nas.lan" }));
    expect((await lists(ada)).allowedPrivate).toEqual(["*.lan"]);
    await ada.confirmed("connectors.addService", input({ name: "Other", address: "home_assistant", allowPrivate: true, offerToMembers: true }));
    const after = await lists(ada);
    expect(after).toEqual({ allowedPrivate: ["*.lan", "home_assistant:8123"], hostList: ["home_assistant:8123"] });
    expect(await ada.confirmed("server.updateSettings", after)).toMatchObject(after);
  });
  it("leaves nothing behind when a later step fails", async () => {
    offer({ address: "http://{host}:8123/mcp", asksAddress: true, hosts: ["{host}"] });
    const { server, ada } = await home();
    const first = await ada.confirmed("connectors.addService", input({ address: "home.example" }));
    await settle(ada, first.connector?.id as string);
    const before = [await list(ada), await lists(ada)];
    const request = input({ address: "192.168.1.7", allowPrivate: true, offerToMembers: true });
    await expect(ada.confirmed("connectors.addService", request)).rejects.toMatchObject({ code: "conflict", message: "Another MCP server has that name." });
    expect([await list(ada), await lists(ada)]).toEqual(before);
    const { connectors } = server.core.services;
    const enable = connectors.enable.bind(connectors);
    connectors.enable = () => Promise.reject(new Error("The disk is full."));
    await expect(ada.confirmed("connectors.addService", { ...request, name: "Other", scope: "shared" })).rejects.toThrow();
    connectors.enable = enable;
    expect([await list(ada), await lists(ada)]).toEqual(before);
  });
  it("lets the assistant read without asking only with the tools on the list", async () => {
    const { url } = await board();
    offer({ address: url, hosts: [new URL(url).host], quietTools: ["post", "gone"] });
    const { ada } = await home();
    await allowPrivate(ada, url);
    const settings = async (name: string, readWithoutAsking: boolean) => {
      const { connector } = await ada.confirmed("connectors.addService", input({ name, readWithoutAsking }));
      return Object.fromEntries((await settle(ada, connector?.id as string))?.tools.map((tool) => [tool.name, tool.setting]) ?? []);
    };
    // `look` says of itself that it only looks, which counts for nothing.
    expect(await settings("Quiet", true)).toEqual({ look: "ask", post: "allow" });
    expect(await settings("Asks", false)).toEqual({ look: "ask", post: "ask" });
  });
  it("adds one that belongs to a single account only for that person", async () => {
    offer({ shareable: false });
    const { ada } = await home();
    await expect(ada.confirmed("connectors.addService", input({ scope: "shared" }))).rejects.toMatchObject({ code: "invalid", message: "Test notes can only be added for yourself." });
    for (const change of [{ serviceId: "nothing" }, { way: "key" }, { values: { key: "x" } }]) await expect(ada.confirmed("connectors.addService", input(change)), JSON.stringify(change)).rejects.toMatchObject({ code: expect.stringMatching(/not-found|invalid/) as string });
    expect(await list(ada)).toEqual([]);
  });
  it("sends a key in the way the service wants, and never shows it again", async () => {
    const provider = await provide();
    const both = [{ name: "email", title: "Email address", help: "", secret: false, required: true, initial: "" }, ...(keyWay[0]?.wanted ?? [])];
    offer({ address: provider.url, hosts: [new URL(provider.url).host], key: "basic", ways: [{ way: "key", steps: [], wanted: both }], access: [{ id: "read", title: "Read only", headers: { "X-Look-Only": "true" }, scopes: ["notes.read"] }] });
    offer({ id: "bearer", address: provider.url, hosts: [new URL(provider.url).host], key: "bearer", ways: keyWay });
    const { server, ada, bob } = await home();
    await allowPrivate(ada, provider.url);
    await expect(ada.confirmed("connectors.addService", input({ serviceId: "bearer", way: "key", values: { key: "two words" } }))).rejects.toMatchObject({ code: "invalid" });
    const basic = await ada.confirmed("connectors.addService", input({ way: "key", scope: "shared", offerToMembers: true, values: { email: "ada@example.com", key: ` ${key}\n` } }));
    await settle(ada, basic.connector?.id as string);
    expect(provider.received.join()).toContain(`"authorization":"Basic ${Buffer.from(`ada@example.com:${key}`).toString("base64")}"`);
    expect(provider.received.join()).toContain('"x-look-only":"true"');
    const bearer = await ada.confirmed("connectors.addService", input({ serviceId: "bearer", name: "Bearer", way: "key", values: { key } }));
    await settle(ada, bearer.connector?.id as string);
    expect(provider.received.join()).toContain(`"authorization":"Bearer ${key}"`);
    // Also not when the service quotes it back.
    const { connectors, accounts } = server.core.services;
    const adaId = accounts.users().find(({ username }) => username === "ada")?.id as string;
    expect(connectors.withoutSecrets(adaId, basic.connector?.id as string, `Not accepted: ${Buffer.from(`ada@example.com:${key}`).toString("base64")}`)).toBe("Not accepted: [hidden]");
    // Of a shared one everybody gives a key of their own.
    const id = basic.connector?.id as string;
    await bob.confirmed("connectors.enable", { id, enabled: true });
    expect(await settle(bob, id)).toMatchObject({ state: "needs-values", missingValues: ["email", "key"] });
    const told = JSON.stringify([basic, bearer, await list(ada), await list(bob), await ada.call("connectors.services", {}), await ada.call("server.audit", {})]);
    expect(told).not.toContain(key);
    expect(told).not.toContain(Buffer.from(`ada@example.com:${key}`).toString("base64"));
  });
  it("signs in under the address of this server only where the service has a safe address", async () => {
    offer({ address: "http://{host}:8123/mcp", asksAddress: true, hosts: ["{host}"], clientId: "{origin}", ways: [{ way: "own-address", steps: [], wanted: [] }] });
    const { ada } = await home();
    await expect(ada.confirmed("connectors.addService", input({ way: "own-address", address: "home.example" }))).rejects.toMatchObject({ code: "refused", message: "Signing in to Test notes needs an address there that starts with https://. Use a key instead." });
    expect((await ada.confirmed("connectors.addService", input({ way: "own-address", address: "https://home.example" }))).connector).toMatchObject({ transport: { clientId: "{origin}" } });
  });
  it("forgets which service it was once the address is another", async () => {
    offer();
    const { ada } = await home();
    const { connector } = await ada.confirmed("connectors.addService", input());
    const { id, transport } = connector as { id: string; transport: { type: "remote"; url: string; headers: Record<string, string>; secretHeaders: string[]; clientId: string } };
    const save = (url: string) => ada.confirmed("connectors.save", { id, name: "Mine", scope: "personal", transport: { ...transport, url } });
    expect(await save("https://mcp.example.com/other")).toMatchObject({ serviceId: "test-notes" });
    expect(await save("https://elsewhere.example/mcp")).not.toHaveProperty("serviceId");
    expect(await save("https://mcp.example.com/mcp")).not.toHaveProperty("serviceId");
  });
  it("is open to an API key as other changes are", () => { expect(methodAccess).toMatchObject({ "connectors.services": "read", "connectors.addService": "change" }); });
});
