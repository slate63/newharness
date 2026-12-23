import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MethodName } from "@newharness/protocol";
import { createHarness } from "../../../../tests/fixtures/harness.ts";
import type { Caller, Services } from "../server/services.ts";
import { FileSecretStore, SERVER_OWNER } from "../storage/secrets.ts";
import { Address } from "./address.ts";
import { Checks } from "./check.ts";
import { addressAt, addressHandlers, frontWay, homeAddress, type WayWork } from "./handlers.ts";
import { readAddress, type SavedAddress, writeAddress } from "./store.ts";

const nas: SavedAddress = { url: "https://nas.example.ts.net", way: "front" };
const ada: SavedAddress = { url: "https://ada.duckdns.org:8080", way: "name" };
const entered = { way: "name", service: "duckdns", name: "ada.duckdns.org", token: "secret-token", home: "192.168.1.20", acceptTerms: true };

it("gives a new name the port the browser uses, also the usual one of http", () => {
  const at = (origin: string) => addressAt("ada.duckdns.org", { origin }, [nas.url]);
  expect(["http://192.168.1.20:8080", "http://192.168.1.20", "https://old.duckdns.org:9000", "https://old.duckdns.org"].map(at)).toEqual(["https://ada.duckdns.org:8080", "https://ada.duckdns.org:80", "https://ada.duckdns.org:9000", "https://ada.duckdns.org"]);
  expect(() => at(nas.url)).toThrow(/came through a proxy/);
});
it("takes only a private address of a home network as the place a name leads to", () => {
  expect([" 192.168.1.20 ", "10.0.0.5", "fd00::5"].map(homeAddress)).toEqual(["192.168.1.20", "10.0.0.5", "fd00::5"]);
  for (const wrong of ["8.8.8.8", "127.0.0.1", "169.254.1.1", "0.0.0.0", "::", "::1", "fe80::1", "::ffff:127.0.0.1", "2002:c0a8:114::1", "nas.lan", ""]) expect(() => homeAddress(wrong), wrong).toThrow("Enter the private address");
});

describe("an address of a way that works by itself", () => {
  let h: Awaited<ReturnType<typeof createHarness>>, done: string[], told: number, call: (method: MethodName, params: object, origin?: string) => Promise<unknown>, address: Address, secrets: FileSecretStore;
  beforeEach(async () => {
    h = await createHarness();
    [done, told] = [[], 0];
    secrets = new FileSecretStore(h.dir);
    const services = {
      config: { homeNetwork: true, log: (line: string) => h.log.push(line) }, db: h.server, spaces: h.spaces, secrets, bus: { toUser: () => undefined },
      accounts: { users: () => [], sessions: () => [], audit: (_user: string, ...rest: string[]) => { done.push(rest.join(": ")); } }, network: { useAddress: async () => { told++; }, apply: async () => undefined },
    } as unknown as Services;
    address = new Address(services);
    const name: WayWork<"name"> = {
      propose: async ({ token, home }) => ({ proposed: { ...ada, home, terms: "https://terms.example", step: "name", checks: [] }, secrets: { "address-token": token } }),
      look: async () => { done.push("looked"); }, remove: async () => { done.push("removed"); },
    };
    const handlers = addressHandlers(address, new Checks(), { name, front: frontWay(address) });
    call = async (method, params, origin = "http://192.168.1.20:8080") => handlers[method]?.run(params as never, { origin, user: { id: "a", username: "ada" }, sessionId: "s" } as unknown as Caller, services) as unknown;
  });
  afterEach(() => { address.close(); h.spaces.close(); h.tables.close(); });

  it("keeps the secrets of what is tried apart from those in use, and begins to work", async () => {
    secrets.set(SERVER_OWNER, "address-token", "in use");
    expect(await call("address.propose", entered)).toMatchObject({ proposed: { url: ada.url, step: "name" }, terms: "https://terms.example" });
    const kept = () => ["address-token", "address-token-next"].map((one) => secrets.get(SERVER_OWNER, one));
    expect(kept()).toEqual(["in use", "secret-token"]);
    expect(done).toEqual([`began to try an address: ${ada.url}, name`, "looked"]);
    expect(JSON.stringify([readAddress(h.server), h.log])).not.toContain("secret-token");
    await expect(call("address.startCheck", {})).rejects.toMatchObject({ code: "conflict" });
    await call("address.propose", { way: "front", url: nas.url });
    expect(kept()).toEqual(["in use", undefined]);
  });
  it("can be renewed and pointed elsewhere at home", async () => {
    for (const method of ["address.renew", "address.setHome"] as const) await expect(call(method, { home: "10.0.0.5" })).rejects.toMatchObject({ code: "conflict" });
    writeAddress(h.server, { current: nas });
    for (const method of ["address.renew", "address.setHome"] as const) await expect(call(method, { home: "10.0.0.5" })).rejects.toMatchObject({ code: "conflict" });
    writeAddress(h.server, { current: { ...ada, home: "192.168.1.20" } });
    await expect(call("address.setHome", { home: "8.8.8.8" })).rejects.toMatchObject({ code: "invalid" });
    expect(await call("address.setHome", { home: "192.168.1.23" })).toMatchObject({ current: { url: ada.url, home: "192.168.1.23" } });
    await call("address.renew", {});
    expect(done.filter((each) => each === "looked")).toHaveLength(2);
  });
  it("tells the way once it is gone, unless another came into use meanwhile", async () => {
    writeAddress(h.server, { current: ada });
    await call("address.remove", {});
    writeAddress(h.server, { current: nas });
    await expect.poll(() => told, { timeout: 5000 }).toBe(1);
    expect([readAddress(h.server).current, done.includes("removed")]).toEqual([nas, false]);
    writeAddress(h.server, { current: ada });
    await call("address.remove", {});
    await expect.poll(() => done.includes("removed"), { timeout: 5000 }).toBe(true);
    expect(readAddress(h.server).current).toBeNull();
  });
  it("cannot be chosen while this version does not have it", async () => {
    await expect(call("address.propose", { way: "own", names: ["nas.lan"] })).rejects.toThrow("This version cannot do this yet.");
  });
  it("is not replaced by a proxy at the very same name, or from behind a proxy at a port that may be the server's", async () => {
    writeAddress(h.server, { current: ada });
    await expect(call("address.propose", { way: "front", url: ada.url }, ada.url)).rejects.toThrow(/of its own/);
    await expect(call("address.propose", { way: "front", url: "https://nas.lan" }, "http://nas.lan")).rejects.toThrow(/of its own/);
    writeAddress(h.server, { current: nas });
    await expect(call("address.propose", { way: "front", url: "https://nas.lan:8080" }, nas.url)).rejects.toThrow(/not through a proxy/);
    expect(await call("address.propose", { way: "front", url: "https://nas.lan" }, nas.url)).toMatchObject({ proposed: { url: "https://nas.lan" } });
  });
});
