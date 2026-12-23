import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AddressSetting } from "@newharness/nethelper";
import { createHarness } from "../../../../tests/fixtures/harness.ts";
import type { CoreConfig } from "../config.ts";
import type { Route } from "../server/http.ts";
import type { Services } from "../server/services.ts";
import { FileSecretStore, SERVER_OWNER } from "../storage/secrets.ts";
import { Address, addressOf } from "./address.ts";
import { addressFeature } from "./feature.ts";
import { type ProposedAddress, readAddress, type SavedAddress, triedFor, writeAddress } from "./store.ts";

const ada: SavedAddress = { url: "https://ada.duckdns.org:8080", way: "name" };
const nas: SavedAddress = { url: "https://nas.example.ts.net", way: "front" };
const tried = (saved: SavedAddress, at = Date.now()): ProposedAddress => ({ ...saved, at, step: "check", checks: [] });
const route: Route = async () => true;
const nothing: AddressSetting = { hosts: [], proxies: [], tls: null, plain: true };

describe("the address for others", () => {
  let h: Awaited<ReturnType<typeof createHarness>>, told: AddressSetting[], heard: string[], services: Services, address: Address;
  const config = (over: Partial<CoreConfig> = {}) => ({ origin: "http://localhost:8080", panelOrigin: "http://localhost:8080", homeNetwork: true, log: (line: string) => h.log.push(line), ...over }) as CoreConfig;
  beforeEach(async () => {
    h = await createHarness();
    [told, heard] = [[], []];
    services = { config: config(), db: h.server, spaces: h.spaces, secrets: new FileSecretStore(h.dir), accounts: { users: () => [{ id: "a", role: "administrator" }, { id: "b", role: "member" }] }, bus: { toUser: (id: string) => { heard.push(id); } }, network: { useAddress: async (setting: AddressSetting) => { told.push(setting); }, apply: async () => undefined } } as unknown as Services;
    address = addressOf(services);
  });
  afterEach(() => { h.spaces.close(); h.tables.close(); });
  const fixed = (origin: string) => new Address({ ...services, config: config({ origin, homeNetwork: false }) });

  it("is none on a new server, then the one in use, and never one that is only proposed", () => {
    expect([address.origin(), readAddress(h.server)]).toEqual([null, { current: null, proposed: null, plain: true }]);
    writeAddress(h.server, { proposed: tried(ada) });
    expect(address.origin()).toBeNull();
    writeAddress(h.server, { current: ada, proposed: null });
    expect(address.origin()).toBe("https://ada.duckdns.org:8080");
    expect(readAddress(h.server)).toEqual({ current: ada, proposed: null, plain: true });
  });
  it("is that of the start where one was set there, whatever was saved before", () => {
    writeAddress(h.server, { current: ada });
    expect(["https://a.example", "http://localhost:8080"].map((origin) => fixed(origin).origin())).toEqual(["https://a.example", null]);
    expect(fixed("https://a.example").fronts()).toEqual([]);
    expect(fixed("https://a.example").routeFor("x.ada.duckdns.org:8080")).toBeUndefined();
  });
  it("counts as home however safe it is, and as public only when the start says so", () => {
    writeAddress(h.server, { current: ada });
    expect(address.reach()).toBe("home");
    expect(["https://a.example", "https://nas.home.arpa", "http://localhost:8080"].map((origin) => fixed(origin).reach())).toEqual(["public", "home", "home"]);
  });
  it("names the proxies in front, in use and proposed, and no other address", () => {
    writeAddress(h.server, { current: nas, proposed: tried({ url: "https://new.example.ts.net/", way: "front" }) });
    expect(address.fronts()).toEqual(["https://nas.example.ts.net", "https://new.example.ts.net"]);
    writeAddress(h.server, { current: ada, proposed: null });
    expect(address.fronts()).toEqual([]);
  });

  it("gives a label a host only while something is registered for it and the certificate holds for it", () => {
    expect(address.hostFor("app")).toBeNull();
    const back = address.serve("app", route);
    expect(address.hostFor("app")).toBeNull();
    for (const way of ["front", "own"] as const) { writeAddress(h.server, { current: { ...ada, way } }); expect(address.hostFor("app")).toBeNull(); }
    writeAddress(h.server, { current: ada });
    expect([address.hostFor("app"), address.hostFor("other")]).toEqual(["https://app.ada.duckdns.org:8080", null]);
    expect(address.routeFor("app.ada.duckdns.org:8080")).toBe(route);
    back();
    expect(address.hostFor("app")).toBeNull();
  });
  it("takes a label once, and only one that can be part of a name", () => {
    const back = address.serve("app", route);
    expect(() => address.serve("app", route)).toThrow("already");
    for (const label of ["", "App", "a.b", "a_b", "a".repeat(64)]) expect(() => address.serve(label, route), label).toThrow("cannot be a part");
    back();
    const later: Route = async () => true;
    address.serve("app", later);
    // Taking the first back again does not touch the second.
    back();
    writeAddress(h.server, { current: ada });
    expect(address.routeFor("app.ada.duckdns.org")).toBe(later);
  });
  it("leaves every host below the name to the labels, and the server's own hosts alone", async () => {
    address.serve("app", route);
    writeAddress(h.server, { current: ada, proposed: tried({ url: "https://new.ada.duckdns.org:8080", way: "front" }) });
    for (const host of ["app.ada.duckdns.org", "APP.ada.duckdns.org:9000", "app.ada.duckdns.org.:8080"]) expect(address.routeFor(host), host).toBe(route);
    for (const host of ["other.ada.duckdns.org:8080", "deep.app.ada.duckdns.org:8080"]) expect(await address.routeFor(host)?.({} as never, {} as never, {} as never, () => undefined), host).toBe(false);
    for (const host of [undefined, "", "ada.duckdns.org:8080", "xada.duckdns.org", "192.168.1.5:9000", "localhost", "new.ada.duckdns.org:8080"]) expect(address.routeFor(host), String(host)).toBeUndefined();
  });

  it("is told to the network helper at every start, also when there is none", async () => {
    await addressFeature.create(services).start?.();
    expect(told).toEqual([nothing]);
    writeAddress(h.server, { current: nas, proposed: tried({ url: "https://[fd00::5]:8080", way: "own" }), plain: false });
    await addressFeature.create(services).start?.();
    expect(told.at(-1)).toEqual({ ...nothing, hosts: ["nas.example.ts.net", "fd00::5"], plain: false });
  });
  it("drops a proposal whose day is over, with its secrets and also when the server was off meanwhile, and keeps the address in use", async () => {
    const { secrets } = services;
    writeAddress(h.server, { current: nas, proposed: tried(ada, Date.now() - triedFor) });
    for (const name of ["address-token", "address-token-next"]) secrets.set(SERVER_OWNER, name, "T");
    expect(address.saved().proposed).toBeNull();
    await address.start();
    expect(told.at(0)?.hosts).toEqual(["nas.example.ts.net"]);
    await expect.poll(() => readAddress(h.server)).toEqual({ current: nas, proposed: null, plain: true });
    expect([secrets.get(SERVER_OWNER, "address-token"), secrets.get(SERVER_OWNER, "address-token-next")]).toEqual(["T", undefined]);
    await expect.poll(() => heard).toEqual(["a"]);
    address.close();
  });
  it("carries out a removal that was answered already when the server stops", async () => {
    writeAddress(h.server, { current: { ...ada, certificate: "CERT" }, plain: false });
    services.secrets.set(SERVER_OWNER, "address-key", "KEY");
    address.removeLater(60_000, () => undefined);
    expect(readAddress(h.server).current?.url).toBe(ada.url);
    address.close();
    expect(readAddress(h.server)).toEqual({ current: null, proposed: null, plain: true });
    expect(services.secrets.get(SERVER_OWNER, "address-key")).toBeUndefined();
  });
  it("is not told where the address was set at the start, because the helper would refuse it", async () => {
    await fixed("https://a.example").apply();
    expect(told).toEqual([]);
  });
  it("goes with its certificate, and without one while the key is missing", async () => {
    writeAddress(h.server, { current: { ...ada, certificate: "CERT" } });
    await address.apply();
    services.secrets.set(SERVER_OWNER, "address-key", "KEY");
    await address.apply();
    expect(told.map(({ tls }) => tls)).toEqual([null, { cert: "CERT", key: "KEY" }]);
  });
  it("goes with the certificate of an address that is being tried, beside the one in use", async () => {
    writeAddress(h.server, { current: { ...ada, certificate: "CERT" }, proposed: { ...tried({ url: "https://nas.lan:8080", way: "own" }), certificate: "NEW" } });
    services.secrets.set(SERVER_OWNER, "address-key", "KEY");
    await address.apply();
    services.secrets.set(SERVER_OWNER, "address-key-next", "NEW KEY");
    await address.apply();
    expect(told.map(({ tls, tried: next }) => [tls, next])).toEqual([[{ cert: "CERT", key: "KEY" }, undefined], [{ cert: "CERT", key: "KEY" }, { cert: "NEW", key: "NEW KEY" }]]);
  });
  it("tells the helper of labels as they come and go, and logs a refusal", async () => {
    address.serve("early", route);
    expect(told).toEqual([]);
    writeAddress(h.server, { current: ada });
    const back = address.serve("app", route);
    back();
    expect(told.map(({ hosts }) => hosts)).toEqual([["ada.duckdns.org", "early.ada.duckdns.org", "app.ada.duckdns.org"], ["ada.duckdns.org", "early.ada.duckdns.org"]]);
    services.network.useAddress = async () => { throw new Error("The key does not belong to the certificate."); };
    address.serve("app", route);
    await expect.poll(() => h.log.join("\n")).toContain("The key does not belong to the certificate.");
  });
});
