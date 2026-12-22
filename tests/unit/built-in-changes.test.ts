import { describe, expect, it } from "vitest";
import { allow, card, chat, results, start } from "../fixtures/assistant.ts";
import { TestClient } from "../fixtures/client.ts";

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
