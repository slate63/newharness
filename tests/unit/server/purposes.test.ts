import { describe, expect, it } from "vitest";
import { strings } from "../../../apps/web/src/strings.ts";
import { closedPolicy, decide, type EgressPolicy, isPrivateAddress, type Purpose, purposes, reachesPrivate } from "../../../packages/nethelper/src/index.ts";

const everywhere = (hosts: string[]) => Object.fromEntries(purposes.map((purpose) => [purpose, hosts])) as EgressPolicy["hosts"];
const policy = (change: Partial<EgressPolicy>): EgressPolicy => ({ ...closedPolicy, offline: false, ...change });
const ask = (rules: EgressPolicy, purpose: Purpose, host: string, port: number, addresses: string[]) => decide(rules, { purpose, user: "u", host, port }, addresses);

describe("what each purpose may reach", () => {
  it("lets a model use a private address that is listed, and never a web page, a certificate or the browser window", () => {
    const rules = policy({ allowedPrivate: ["nas.lan"], privateFor: Object.fromEntries(purposes.map((purpose) => [purpose, ["nas.lan"]])), hosts: everywhere(["nas.lan"]) });
    const refused = purposes.filter((purpose) => !ask(rules, purpose, "nas.lan", 443, ["192.168.1.20"]).allowed);
    expect(refused.toSorted()).toEqual(["browser", "certificate", "web"]);
    expect(refused.toSorted()).toEqual(purposes.filter((purpose) => reachesPrivate[purpose] === "never").toSorted());
    expect(ask(rules, "web", "nas.lan", 443, ["192.168.1.20"])).toEqual({ allowed: false, reason: "nas.lan is a private address, which is never opened for a web page" });
  });
  it("refuses a name that has one private address among public ones", () => {
    const rules = policy({ allowedPrivate: ["mixed.example"], hosts: everywhere(["mixed.example"]) });
    for (const addresses of [["1.1.1.1", "10.0.0.5"], ["10.0.0.5", "1.1.1.1"]]) {
      expect(ask(rules, "web", "mixed.example", 443, addresses).allowed).toBe(false);
      expect(ask(rules, "certificate", "mixed.example", 443, addresses).allowed).toBe(false);
      expect(ask(policy({ hosts: everywhere(["mixed.example"]) }), "search", "mixed.example", 443, addresses).allowed).toBe(false);
    }
  });
  it("opens web pages on any public host, on ports 80 and 443 only", () => {
    const rules = policy({ hosts: { web: ["*"] } });
    expect(ask(rules, "web", "news.example", 443, ["1.1.1.1"])).toEqual({ allowed: true, addresses: ["1.1.1.1"] });
    expect(ask(rules, "web", "news.example", 80, ["1.1.1.1"]).allowed).toBe(true);
    for (const port of [8080, 22, 8443]) expect(ask(rules, "web", "news.example", port, ["1.1.1.1"]).allowed).toBe(false);
    expect(ask(policy({ hosts: { web: ["news.example:8080"] } }), "web", "news.example", 8080, ["1.1.1.1"]).allowed).toBe(false);
    expect(ask(rules, "web", "127.0.0.1", 80, ["127.0.0.1"]).allowed).toBe(false);
    expect(ask({ ...rules, offline: true }, "web", "news.example", 443, ["1.1.1.1"]).allowed).toBe(false);
  });
  it("takes a star as any host for web pages alone, and never as a private address", () => {
    const rules = policy({ allowedPrivate: ["*"], privateFor: { model: ["*"] }, hosts: everywhere(["*"]) });
    expect(purposes.filter((purpose) => ask(rules, purpose, "any.example", 443, ["1.1.1.1"]).allowed)).toEqual(["web"]);
    expect(ask({ ...rules, hosts: { model: ["nas.lan"] } }, "model", "nas.lan", 80, ["192.168.1.20"]).allowed).toBe(false);
  });
  it("opens a private address that is listed for one purpose to that purpose alone", () => {
    const rules = policy({ privateFor: { notify: ["ntfy.lan:8080"] }, hosts: everywhere(["ntfy.lan"]) });
    expect(purposes.filter((purpose) => ask(rules, purpose, "ntfy.lan", 8080, ["192.168.1.9"]).allowed)).toEqual(["notify"]);
    expect(ask(rules, "notify", "ntfy.lan", 9090, ["192.168.1.9"]).allowed).toBe(false);
    expect(ask({ ...rules, offline: true }, "notify", "ntfy.lan", 8080, ["192.168.1.9"]).allowed).toBe(false);
  });
  it("sends a notification to a private address only when it is listed for notifications", () => {
    const listed = policy({ allowedPrivate: ["ntfy.lan"], hosts: everywhere(["ntfy.lan"]) });
    expect(ask(listed, "model", "ntfy.lan", 443, ["192.168.1.9"]).allowed).toBe(true);
    expect(ask(listed, "notify", "ntfy.lan", 443, ["192.168.1.9"])).toEqual({ allowed: false, reason: "ntfy.lan is a private address the administrator has not listed for notifications" });
    expect(ask({ ...listed, privateFor: { notify: ["ntfy.lan"] } }, "notify", "ntfy.lan", 443, ["192.168.1.9"]).allowed).toBe(true);
    expect(ask({ ...listed, privateFor: { model: ["ntfy.lan"] } }, "notify", "ntfy.lan", 443, ["192.168.1.9"]).allowed).toBe(false);
    expect(ask(listed, "notify", "ntfy.lan", 443, ["1.1.1.1"]).allowed).toBe(true);
  });
  it("refuses a purpose that has no hosts", () => {
    for (const purpose of purposes) expect(ask(policy({ allowedPrivate: ["a.example"], hosts: {} }), purpose, "a.example", 443, ["1.1.1.1"]).allowed).toBe(false);
    expect(closedPolicy).toEqual({ offline: true, allowedPrivate: [], privateFor: {}, hosts: {} });
  });
  it("has a word for every purpose in the connection log", () => {
    expect(purposes.filter((purpose) => !strings.privacy.purposes[purpose])).toEqual([]);
    expect(new Set(purposes).size).toBe(purposes.length);
  });
});

describe("reserved addresses", () => {
  it.each(["192.88.99.1", "2001::1", "2001:0:4136:e378::1", "2001:2::1", "2001:10::1", "2001:1f:ffff::1", "2001:20::1", "2001:2f:ffff::1", "3fff::1", "3fff:fff:ffff::1", "5f00::1", "::ffff:192.88.99.1"])("%s is not public", (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });
  it.each(["192.88.98.1", "192.88.100.1", "2001:2:1::1", "2001:30::1", "2001:4860:4860::8888", "3fff:1000::1", "5f01::1"])("%s beside them is", (address) => {
    expect(isPrivateAddress(address)).toBe(false);
  });
});
