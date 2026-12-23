import { afterEach, describe, expect, it } from "vitest";
import { services } from "../../../packages/core/src/connectors/services.ts";
import { allow, card, chat, keyWay, member, offerService, results, start } from "../../fixtures/assistant.ts";
import { TestClient } from "../../fixtures/client.ts";
import { FakeWeb } from "../../fixtures/fake-web.ts";
import { startSignInConnector } from "../../fixtures/mcp/oauth-http.ts";

type All = Awaited<ReturnType<typeof start>>;
/** Makes one change through its card, and gives the card and what the assistant was told. */
async function change({ ada, play }: All, tool: string, args: Record<string, unknown>, values?: Record<string, string>) {
  play({ tool, args });
  const id = await chat(ada);
  await ada.call("conversations.send", { id, text: "go" });
  const request = await card(ada, id);
  await allow(ada, id, request, values);
  return { request, said: results(await ada.settled(id))[0]?.text ?? "" };
}
/** For a call that is answered without a card. */
async function refused({ ada, play }: All, tool: string, args: Record<string, unknown>) {
  play({ tool, args });
  return results(await ada.say(await chat(ada), "go"))[0]?.text ?? "";
}

it("settings changed on a card are told to every page of that person, and to nobody else", async () => {
  const all = await start();
  const { ada, server } = all;
  const { code } = await ada.confirmed("users.invite", { role: "member" });
  const bob = new TestClient(server.port);
  await bob.signIn("invitation", { code, username: "bob", password: bob.password });
  await bob.connect();
  const second = new TestClient(server.port);
  await second.signIn("signin", { username: "ada", password: ada.password });
  await second.connect();
  await change(all, "change_settings", { memory: false });
  for (const client of [ada, second]) expect(client.events.filter((event) => event.type === "settings.changed")).toHaveLength(1);
  await bob.call("settings.get", {});
  expect(bob.events.some((event) => event.type === "settings.changed")).toBe(false);
});

it("the user's earlier chats can be closed to the assistant", async () => {
  const all = await start();
  await change(all, "change_settings", { past_chats: false });
  expect(await all.ada.call("settings.get", {})).toMatchObject({ pastChats: false, memory: { enabled: true } });
});

it("a connection that cannot be saved opens no private address, and one that can does", async () => {
  const all = await start();
  const { ada } = all;
  const listed = async () => (await ada.call("server.settings", {})).allowedPrivate;
  const before = await listed();
  const address = "http://10.1.2.3:8080";
  const { said } = await change(all, "save_model_connection", { address, needs_key: true }, { key: "abc\u2013def" });
  expect(said).toMatch(/^[\s\S]*Nothing was changed: The key has a line break/);
  expect(await listed()).toEqual(before);
  // The same request comes from the Settings screen.
  const input = { name: "X", kind: "openai" as const, address, scope: "shared" as const, enabled: false, allowPrivate: true };
  await expect(ada.confirmed("models.saveConnection", { ...input, headers: { Host: "x" } })).rejects.toMatchObject({ code: "invalid" });
  expect(await listed()).toEqual(before);
  expect((await ada.call("server.audit", {})).filter((entry) => entry.action === "allowed a private address")).toEqual([]);
  await ada.confirmed("models.saveConnection", input);
  expect(await listed()).toEqual([...before, "10.1.2.3:8080"]);
});

it("a connection is not saved when its private address no longer fits on the list", async () => {
  const { ada } = await start();
  const [first] = await ada.call("models.connections", {});
  const full = [new URL(first?.address as string).host, ...Array.from({ length: 199 }, (_, index) => `10.0.0.${index}:80`)];
  await ada.confirmed("server.updateSettings", { allowedPrivate: full });
  await expect(ada.confirmed("models.saveConnection", { name: "X", kind: "openai", address: "http://10.1.2.3:8080", scope: "shared", enabled: false, allowPrivate: true })).rejects.toMatchObject({ code: "invalid" });
  expect(await ada.call("models.connections", {})).toHaveLength(1);
});

describe("which model does what", () => {
  it("takes only a model that can do it, and says why another cannot", async () => {
    const all = await start();
    const { ada, server } = all;
    const roles = await ada.call("models.roles", {});
    for (const [args, reason] of [[{ main: "embed" }, "is an embedding model"], [{ main: "fake-embed" }, "is an embedding model"], [{ utility: "fake-embed" }, "is an embedding model"], [{ embedding: "fake-model" }, "is a chat model"]] as const) expect(await refused(all, "set_model_roles", args), JSON.stringify(args)).toContain(reason);
    const off = await ada.confirmed("models.saveConnection", { name: "Off", kind: "openai", address: `http://127.0.0.1:${server.modelPort}`, scope: "shared", enabled: true });
    await ada.confirmed("models.saveConnection", { id: off.id, name: "Off", kind: "openai", address: off.address, scope: "shared", enabled: false });
    expect(await refused(all, "set_model_roles", { main: "Off/fake-model" })).toContain("switched off");
    expect(await refused(all, "test_model", { model: "fake-embed" })).toContain("is an embedding model");
    expect(await ada.call("models.roles", {})).toEqual(roles);
    // With part of a name, only what fits the role counts: of the two that begin with "fake", one can chat.
    const { request } = await change(all, "set_model_roles", { utility: "fake" });
    expect(request.lines).toMatchObject([{ label: "Utility model", to: expect.stringMatching(/^fake-model on /) }]);
  });
  it("the server itself refuses an embedding model where a chat model is needed", async () => {
    const { ada } = await start();
    const [connection] = await ada.call("models.connections", {});
    const ref = (model: string) => ({ connectionId: connection?.id as string, model });
    await expect(ada.call("models.setRoles", { main: ref("fake-embed") })).rejects.toMatchObject({ code: "invalid" });
    await expect(ada.call("models.setRoles", { utility: ref("fake-embed") })).rejects.toMatchObject({ code: "invalid" });
    await ada.call("models.setRoles", { main: ref("fake-model"), utility: null, embedding: ref("fake-embed") });
  });
});

describe("an address or host to stop", () => {
  /** Beside the address of the model, without which nothing would be asked. */
  const list = async ({ ada, server }: All, entries: string[], hostList: string[] = []) => {
    const own = `127.0.0.1:${server.modelPort}`;
    await ada.confirmed("server.updateSettings", { allowedPrivate: [own, ...entries], hostList });
    return own;
  };
  it.each([
    ["192.168.1.20", ["10.0.0.5:80", "Nas.local:1234"]], [" http://192.168.1.20:11434/v1 ", ["192.168.1.20:8080", "10.0.0.5:80", "Nas.local:1234"]], ["NAS.LOCAL", ["192.168.1.20:11434", "192.168.1.20:8080", "10.0.0.5:80"]],
  ])("is found as people write it: %s", async (wanted, left) => {
    const all = await start();
    const own = await list(all, ["192.168.1.20:11434", "192.168.1.20:8080", "10.0.0.5:80", "Nas.local:1234"]);
    const { request } = await change(all, "change_server_settings", { stop_private_addresses: [wanted] });
    expect(request.lines).toMatchObject([{ to: [own, ...left].join("\n") }]);
    expect((await all.ada.call("server.settings", {})).allowedPrivate).toEqual([own, ...left]);
  });
  it("that is not there is named, with what is", async () => {
    const all = await start();
    const own = await list(all, ["192.168.1.20", "[fd00::1]:80"], ["*.github.com"]);
    const wrong = await refused(all, "change_server_settings", { stop_private_addresses: ["192.168.1.20:11434", "192.168.1.2"] });
    expect(wrong).not.toContain("already like that");
    for (const text of ["192.168.1.20:11434", "192.168.1.2", "is not on the list", "[fd00::1]:80"]) expect(wrong).toContain(text);
    expect(await refused(all, "change_server_settings", { stop_hosts: ["github.com"] })).toContain("*.github.com");
    const { request } = await change(all, "change_server_settings", { stop_private_addresses: ["fd00::1"], stop_hosts: ["*.GitHub.com"] });
    expect(request.lines).toMatchObject([{ to: `${own}\n192.168.1.20` }, { to: "None" }]);
  });
});

describe("a ready-made service", () => {
  const cleanup: (() => unknown)[] = [];
  afterEach(async () => { for (const stop of cleanup.splice(0)) await stop(); });
  /** No name leads outside: the pretended web is empty. */
  const alone = async (env: Record<string, string> = {}) => { const web = new FakeWeb(); return { ...(await start({ web, env })), web }; };
  const others = async (client: TestClient) => (await client.call("connectors.list", {})).filter((each) => each.transport.type !== "built-in");
  const noCard = (client: TestClient) => expect(client.events.some((event) => event.type === "conversation.pending" && event.pending.length > 0)).toBe(false);
  /** A service on this computer, which the server may reach. */
  const provide = async ({ ada }: All) => {
    const provider = await startSignInConnector("http://localhost:47813/return");
    cleanup.push(provider.close);
    const hosts = [provider.url, provider.provider].map((url) => new URL(url).host);
    const { allowedPrivate } = await ada.call("server.settings", {});
    await ada.confirmed("server.updateSettings", { allowedPrivate: [...allowedPrivate, ...hosts] });
    return { provider, hosts };
  };

  it("is connected through a card that names all it contacts, and then waits for the person's sign-in", async () => {
    const all = await alone();
    const { ada, play } = all;
    const { provider, hosts } = await provide(all);
    offerService({ address: "https://mcp.heron.example/mcp", hosts, access: [{ id: "read", title: "Read only", address: provider.url, headers: {}, scopes: [] }, { id: "change", title: "Read and change", headers: {}, scopes: [] }] });
    play({ tool: "list_services", args: { query: "my Heron issue tracker" } }, { tool: "add_service", args: { service: "heron-issues" } });
    const id = await chat(ada);
    await ada.call("conversations.send", { id, text: "go, connect my Heron" });
    const request = await card(ada, id);
    expect(request).toMatchObject({ title: "Connect Heron?", needsPassword: true, everyone: false, destructive: false, secrets: [] });
    expect(request.lines).toEqual([
      ["Name", "Heron"], ["Address", provider.url], ["Contacts", hosts.join(", ")], ["How", "You sign in there afterwards"], ["Access", "Read only"], ["Who can use it", "Only you"],
    ].map(([label, to]) => ({ label, from: null, to })));
    expect(request.note).toContain("Heron sees what the assistant asks for.");
    // Before the yes nobody was contacted and nothing was saved.
    expect(provider.received).toEqual([]);
    expect(await others(ada)).toEqual([]);
    await allow(ada, id, request);
    const said = results(await ada.settled(id));
    expect(said.map(({ ok }) => ok), JSON.stringify(said)).toEqual([true, true]);
    expect(said[0]?.text).toContain("heron-issues");
    await expect.poll(async () => (await others(ada))[0]?.state, { timeout: 10_000 }).toBe("needs-sign-in");
    const [added] = await others(ada);
    expect(added).toMatchObject({ name: "Heron", serviceId: "heron-issues", scope: "personal", enabled: true, transport: { url: provider.url } });
    expect(said[1]?.text).toContain(`#/mcp/${added?.id}`);
    expect(said[1]?.text).toContain("sign in");
    // Asking again makes no second one.
    expect(await refused(all, "add_service", { service: "Heron" })).toContain(`#/mcp/${added?.id}`);
    expect(await others(ada)).toHaveLength(1);
  });
  it("may change things only when that was asked for, and the card says so", async () => {
    const all = await alone();
    const { ada, play } = all;
    offerService();
    offerService({ id: "wren", name: "Wren", access: [{ id: "change", title: "Read and change", headers: {}, scopes: [] }] });
    offerService({ id: "finch", name: "Finch", access: [{ id: "read", title: "Read only", headers: {}, scopes: [] }] });
    for (const [args, access, only] of [[{ service: "heron-issues", change: "yes" }, "Read and change", false], [{ service: "heron-issues" }, "Read only", false], [{ service: "wren" }, "Read and change", true], [{ service: "finch", change: true }, "Read only", true]] as const) {
      play({ tool: "add_service", args });
      const id = await chat(ada);
      await ada.call("conversations.send", { id, text: "go" });
      const { lines, note } = await card(ada, id);
      expect(lines, JSON.stringify(args)).toContainEqual({ label: "Access", from: null, to: access });
      expect(note.includes("offers no other access"), JSON.stringify(args)).toBe(only);
      await ada.call("conversations.stop", { id });
    }
    expect(await others(ada)).toEqual([]);
  });
  it("takes its key from the card, and no message to the model holds it", async () => {
    const all = await alone();
    const { ada, server, play } = all;
    const { provider, hosts } = await provide(all);
    offerService({ address: provider.url, hosts, ways: keyWay, key: "bearer" });
    const key = "zq7-very-private-value-2";
    play({ tool: "list_services" }, { tool: "add_service", args: { service: "heron-issues" } }, { tool: "list_mcp_servers" });
    const id = await chat(ada);
    await ada.call("conversations.send", { id, text: "go" });
    const request = await card(ada, id);
    expect(request.secrets).toEqual([{ name: "key", label: "API key", help: expect.stringContaining(`It is sent to ${new URL(provider.url).host}. Do not enter your NewHarness password here.`), required: true }]);
    expect(request.note).toContain("Make a key in the settings there. https://heron.example/keys");
    await allow(ada, id, request, { key });
    const view = await ada.settled(id);
    expect(results(view)[1]?.ok, results(view)[1]?.text).toBe(true);
    // It went to the service, and to nobody else.
    await expect.poll(() => provider.received.some((each) => each.includes(`Bearer ${key}`)), { timeout: 10_000 }).toBe(true);
    const everywhere = JSON.stringify([view, server.model.requests, server.model.utilityRequests, server.log, ada.events, await others(ada), await ada.call("server.audit", {}), await ada.call("privacy.log", {})]);
    expect(everywhere).not.toContain(key);
    expect(everywhere).not.toContain(ada.password);
  });
  it("is not added when the key is left empty, or when the model wrote one itself", async () => {
    const all = await alone();
    const { ada, web } = all;
    offerService({ ways: keyWay, key: "bearer" });
    expect((await change(all, "add_service", { service: "heron-issues" })).said).toContain('left "API key" empty, so nothing was changed');
    expect(await refused(all, "add_service", { service: "heron-issues", key: "hello-there" })).toContain("looks like a password or key");
    expect(await others(ada)).toEqual([]);
    expect(web.lookups()).toEqual([]);
  });
  it("that needs steps on the screen is not added, and the answer says where they are", async () => {
    const all = await alone();
    const { ada } = all;
    const wanted = keyWay[0]?.wanted ?? [];
    offerService({ id: "app", name: "Wren", ways: [{ way: "own-app", steps: [], wanted }] });
    offerService({ id: "home", name: "Finch", address: "http://{host}:8123/api/mcp", asksAddress: true, hosts: ["{host}"], ways: keyWay, key: "bearer" });
    for (const [service, name] of [["app", "Wren"], ["home", "Finch"]] as const) expect(await refused(all, "add_service", { service })).toContain(`This needs steps on the screen. Tell the user: open MCP, choose Add an MCP server, then ${name}.`);
    noCard(ada);
    expect(await others(ada)).toEqual([]);
    const list = await refused(all, "list_services", {});
    expect(list).toMatch(/"Wren"[^\n]*an app of the user's own[^\n]*on the screen/);
    expect(list).toMatch(/"Finch"[^\n]*on the screen/);
  });
  it("at a host that is not listed is not offered to a member", async () => {
    const all = await alone();
    const { ada, server, play, web } = all;
    offerService();
    const bob = await member(server, ada);
    const refusal = "Your administrator has to allow mcp.heron.example first.";
    play({ tool: "list_services" }, { tool: "add_service", args: { service: "heron-issues" } });
    const said = results(await bob.say(await chat(bob), "go"));
    expect(said.map(({ ok, text }) => [ok, text.includes(refusal)])).toEqual([[true, true], [false, true]]);
    noCard(bob);
    expect(await others(bob)).toEqual([]);
    expect(web.lookups()).toEqual([]);
    await ada.confirmed("server.updateSettings", { hostList: ["mcp.heron.example"] });
    play({ tool: "add_service", args: { service: "heron-issues" } });
    const id = await chat(bob);
    await bob.call("conversations.send", { id, text: "go" });
    const request = await card(bob, id);
    expect(request.lines).toContainEqual({ label: "Contacts", from: null, to: "mcp.heron.example" });
    // The administrator took the host away again while the card was open.
    await ada.confirmed("server.updateSettings", { hostList: [] });
    await allow(bob, id, request);
    expect(results(await bob.settled(id))[0]).toMatchObject({ ok: false });
    expect(await others(bob)).toEqual([]);
    expect(web.lookups()).toEqual([]);
  });
  it("gets another name when a different MCP server has it", async () => {
    const all = await alone();
    const { ada, play } = all;
    offerService();
    await ada.confirmed("connectors.save", { name: "heron", scope: "personal", transport: { type: "remote", url: "https://other.example/mcp", headers: {}, secretHeaders: [], clientId: "" } });
    play({ tool: "add_service", args: { service: "heron-issues" } });
    const id = await chat(ada);
    await ada.call("conversations.send", { id, text: "go" });
    expect((await card(ada, id)).lines[0]).toEqual({ label: "Name", from: null, to: "Heron 2" });
  });
  it("that nobody has tried yet is not named, also when the list is empty", async () => {
    const all = await alone();
    const { ada, server, play } = all;
    offerService({ checked: "" });
    const hidden = services.map(({ name }) => name);
    expect(hidden.length).toBeGreaterThan(20);
    play({ calls: [{ name: "find", args: { kind: "tools", query: "connect a service such as mail" } }] }, { tool: "list_services" }, { tool: "list_services", args: { query: "issues" } }, { tool: "add_service", args: { service: "nothing-like-it" } });
    const said = results(await ada.say(await chat(ada), "go")).map(({ text }) => text);
    expect(said[0]).toContain("newharness.list_services");
    for (const text of said.slice(1)) expect(text).toContain("no ready-made service to choose on this server yet");
    for (const text of said.slice(1)) expect(text).toContain("add_mcp_server");
    for (const name of hidden) expect(said.join("\n"), name).not.toContain(name);
    // Asking for one by name does not tell that it is there.
    const byName = await refused(all, "add_service", { service: "heron-issues" });
    expect(byName).toBe((await refused(all, "add_service", { service: "nothing-like-it" })));
    noCard(ada);
    // With another in the list, the hidden one still is not named.
    offerService({ id: "wren", name: "Wren", summary: "Birds", category: "reference", reads: [], changes: [] });
    play({ tool: "list_services" }, { tool: "list_services", args: { query: "issues" } }, { tool: "add_service", args: { service: "her" } });
    const later = results(await ada.say(await chat(ada), "go")).map(({ text }) => text);
    for (const text of later) { expect(text).toContain("Wren"); expect(text).not.toContain("Heron"); }
    expect(server.model.requests.length).toBeGreaterThan(0);
  });
  it("that nobody has tried is marked where the server shows it all the same", async () => {
    const all = await alone({ NH_UNTRIED_SERVICES: "1" });
    const { ada, play } = all;
    offerService({ checked: "" });
    expect(await refused(all, "list_services", { query: "heron" })).toContain("not tried yet");
    play({ tool: "add_service", args: { service: "heron-issues" } });
    const id = await chat(ada);
    await ada.call("conversations.send", { id, text: "go" });
    expect((await card(ada, id)).note).toContain("Nobody has reported yet that this works.");
  });
});

describe("work that starts by itself", () => {
  const plain = { name: "Daily", task: "look", time_zone: "Europe/Amsterdam" };
  it("is made once, as a chat, or as the schedule it always was", async () => {
    const all = await start();
    const { ada } = all;
    const workspace = await ada.call("workspaces.create", { name: "W", kind: "scratch" });
    const once = await change(all, "create_schedule", { ...plain, name: "Once", at: "2036-12-24T09:00", workspace: "W" });
    expect(once.request.lines).toContainEqual({ label: "Once", from: null, to: expect.stringMatching(/24 December 2036 at 09:00/) as string });
    expect(once.request.needsPassword).toBe(false);
    await change(all, "create_schedule", { ...plain, name: "Chat", cron: "0 8 * * 1", as_chat: true });
    await change(all, "create_schedule", { ...plain, name: "Usual", cron: "0 8 * * 1", workspace: "W" });
    const made = Object.fromEntries((await ada.call("starts.list", {})).map((each) => [each.name, each]));
    expect(made.Once).toMatchObject({ enabled: true, when: { kind: "once", at: "2036-12-24T08:00:00.000Z" }, nextRunAt: "2036-12-24T08:00:00.000Z", does: { kind: "agent", workspaceId: workspace.id, mode: "ask" }, tools: [] });
    expect(made.Chat).toMatchObject({ when: { kind: "repeat", cron: "0 8 * * 1" }, does: { kind: "chat", projectId: null, web: false } });
    expect(await ada.call("schedules.list", {})).toMatchObject([{ name: "Usual", workspaceId: workspace.id, mode: "ask", enabled: true, cron: "0 8 * * 1" }]);
    const listed = await refused(all, "list_work", { what: "schedules" });
    for (const name of ["Once", "Chat", "Usual"]) expect(listed).toContain(name);
  });
  it("needs a time, and a place or a chat, and is never on auto-run", async () => {
    const all = await start();
    await all.ada.call("workspaces.create", { name: "W", kind: "scratch" });
    expect(await refused(all, "create_schedule", { ...plain, workspace: "W" })).toContain("Give cron or at.");
    expect(await refused(all, "create_schedule", { ...plain, workspace: "W", cron: "0 8 * * 1", at: "2036-12-24T09:00" })).toContain("Give cron or at.");
    expect(await refused(all, "create_schedule", { ...plain, cron: "0 8 * * 1" })).toContain("Name a workspace, or set as_chat.");
    expect(await refused(all, "create_schedule", { ...plain, as_chat: true, at: "2020-12-24T09:00" })).toContain("That time has passed.");
    expect(await refused(all, "create_schedule", { ...plain, workspace: "W", cron: "0 8 * * 1", mode: "auto-run" })).toContain("Invalid arguments. mode");
    expect(await all.ada.call("starts.list", {})).toEqual([]);
  });
  it("cannot be put on auto-run or given tools by the assistant in any other way", async () => {
    const { ada, server } = await start();
    const workspace = await ada.call("workspaces.create", { name: "W", kind: "scratch" });
    const { services, dispatch } = server.core;
    const user = services.accounts.users()[0] as (typeof services.accounts.users extends () => (infer U)[] ? U : never);
    const caller = { user, sessionId: "", by: { kind: "assistant", confirmed: true }, space: services.spaces.get(user.id), open: new Set<string>(), browser: "", origin: "", panelOrigin: "" } as Parameters<typeof dispatch>[0];
    const does = { kind: "agent", workspaceId: workspace.id, ownCopy: false, mode: "auto-run", limits: { turns: 5, minutes: 5 }, web: false, hosts: true };
    const given = { name: "x", enabled: true, when: { kind: "repeat", cron: "0 8 * * 1", timeZone: "UTC" }, does, prompt: "x", model: null, ifStillGoing: "skip", withLast: false, tellMe: "always", whenAsked: "wait", tools: [] };
    for (const wrong of [given, { ...given, does: { ...does, mode: "ask" }, tools: ["notes.add"] }]) await expect(dispatch(caller, { method: "starts.save", params: { start: wrong } })).rejects.toThrow("The assistant cannot do this.");
    expect(await ada.call("starts.list", {})).toEqual([]);
  });
});
