import { X509Certificate } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { day, minute, nameWay } from "../../../../tests/fixtures/name-way.ts";

const look = 30_000;
let w: Awaited<ReturnType<typeof nameWay>>;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-10T10:00:00Z") });
  w = await nameWay((at) => vi.setSystemTime(at));
});
afterEach(() => { w.close(); vi.useRealTimers(); });
/** All that somebody could read later. */
const everything = () => JSON.stringify([w.h.log, w.current(), w.proposed()]);

describe("a name with a certificate", () => {
  it("is pointed home, proved twice, and gets its certificate", async () => {
    expect(w.hosts()).toEqual([]);
    await w.propose();
    expect(w.hosts()).toEqual(["authority.example:443", "www.duckdns.org:443"]);
    expect(w.names.done).toEqual(["leads to 192.168.1.20", "txt written"]);
    expect(w.proposed()).toMatchObject({ url: "https://ada.duckdns.org:8080", step: "proof", home: "192.168.1.20", terms: w.authority.terms });
    // Nobody looks before the proof had time to spread.
    await w.later(look - 1);
    expect(w.authority.requests.some(({ path }) => path.startsWith("/challenge/"))).toBe(false);
    await w.later(1);
    // The second proof takes the place of the first.
    expect(w.names.done).toEqual(["leads to 192.168.1.20", "txt written", "txt written"]);
    await w.later(look);
    expect(w.names.done.at(-1)).toBe("txt cleared");
    expect(w.proposed()).toMatchObject({ step: "check", problem: "", certificate: expect.stringContaining("BEGIN CERTIFICATE") });
    expect(w.proposed().work).toBeUndefined();
    expect(new X509Certificate(w.proposed().certificate!).subjectAltName?.split(", ").toSorted()).toEqual(["DNS:*.ada.duckdns.org", "DNS:ada.duckdns.org"]);
    // A phone can try it at once, before it is used.
    expect(w.told.at(-1)).toMatchObject({ hosts: ["ada.duckdns.org"], tls: null, tried: { cert: w.proposed().certificate, key: w.secret("address-key-next") } });
    expect([...w.purposes]).toEqual(["certificate"]);
    expect(everything()).not.toContain(w.names.token);
    expect(everything()).not.toContain("PRIVATE KEY");

    await w.use();
    expect(w.told.at(-1)).toMatchObject({ tls: { cert: w.current().certificate, key: w.secret("address-key") } });
    expect(w.told.at(-1)?.tried).toBeUndefined();
    expect(w.secret("address-token-next")).toBeUndefined();
  });
  it("works the same at Cloudflare, and changes nothing there that somebody else wrote", async () => {
    const theirs = [{ id: "x1", type: "TXT", name: "_acme-challenge.home.example.com", content: '"theirs"', ttl: 60, proxied: false, comment: null }, { id: "x2", type: "A", name: "example.com", content: "203.0.113.1", ttl: 1, proxied: true, comment: null }];
    w.names.records.push(...structuredClone(theirs));
    await w.propose({ service: "cloudflare", name: "Home.example.com" });
    await w.later(look);
    await w.later(look);
    expect(w.proposed(), w.h.log.join("\n")).toMatchObject({ url: "https://home.example.com:8080", step: "check", problem: "" });
    expect(w.names.records).toEqual([...theirs, ...["home.example.com", "*.home.example.com"].map((name) => expect.objectContaining({ name, type: "A", content: "192.168.1.20", proxied: false }))]);
    expect(w.hosts()).toEqual(["authority.example:443", "api.cloudflare.com:443"]);
  });
  it.each([
    ["the domain itself", "example.com", /below your own domain/],
    ["a domain the token does not show", "home.other.example", /no active domain for home\.other\.example/],
    ["a name that leads elsewhere", "taken.example.com", /taken\.example\.com leads somewhere else already/],
  ])("is refused at Cloudflare for %s", async (_, name, words) => {
    w.names.records.push({ id: "x1", type: "A", name: "taken.example.com", content: "203.0.113.1", ttl: 1, proxied: true, comment: null });
    const problem = await w.propose({ service: "cloudflare", name }).then(() => w.proposed().problem, (error: Error) => error.message);
    expect(problem).toMatch(words);
    expect(w.names.done).toEqual([]);
  });
  it("leads to an IPv6 address alone when that is given", async () => {
    await w.propose({ home: "fd00::5" });
    expect(w.names.ducks.get("ada")).toMatchObject({ ip: "", ipv6: "fd00::5" });
  });
});

describe("what was entered", () => {
  it.each(["8.8.8.8", "127.0.0.1", "169.254.1.1"])("cannot lead to %s", async (home) => {
    await expect(w.propose({ home })).rejects.toThrow("Enter the private address of this server at home");
    expect(w.names.done).toEqual([]);
  });
  it.each(["", "a.b.duckdns.org", "ada.example.com", "ada&token=x", "-ada"])("is no name at DuckDNS: %j", async (name) => {
    await expect(w.propose({ name })).rejects.toThrow("Enter the name as it stands in your DuckDNS account");
  });
  it("cannot be a service that gives out no names", async () => {
    await expect(w.propose({ service: "desec", name: "ada.dedyn.io" })).rejects.toThrow("gives out no new names");
  });
  it("ends with a token that is refused, which is not kept", async () => {
    await w.propose({ token: "wrong-token" });
    expect(w.proposed()).toMatchObject({ step: "failed", problem: "DuckDNS did not accept the token. Copy it again from its page." });
    for (const name of ["address-token", "address-acme", "address-key"]) expect([w.secret(name), w.secret(`${name}-next`)], name).toEqual([undefined, undefined]);
    expect(w.hosts()).toEqual([]);
    expect(everything()).not.toContain("wrong-token");
    await w.propose({ service: "cloudflare", name: "home.example.com", token: "wrong-token" });
    expect(w.proposed().problem).toBe("Cloudflare did not accept the token. Copy it again from its page.");
  });
});

describe("the proof", () => {
  it.each([true, false])("is looked for up to three times, with longer waits (the authority keeps looking: %s)", async (patient) => {
    w.authority.patient = patient;
    w.names.publishes = false;
    await w.propose();
    await w.later(look);
    expect(w.proposed()).toMatchObject({ step: "proof", problem: "", work: { looks: 1 } });
    await w.later(2 * minute - 1);
    expect(w.proposed().work?.looks).toBe(1);
    await w.later(1);
    expect(w.proposed().work?.looks).toBe(2);
    w.names.publishes = true;
    w.names.publish();
    await w.later(10 * minute);
    expect(w.proposed().work?.looks).toBe(0);
    await w.later(look);
    expect(w.proposed(), w.h.log.join("\n")).toMatchObject({ step: "check", problem: "" });
  });
  it("ends the work when it was never seen", async () => {
    w.names.publishes = false;
    await w.propose();
    for (const wait of [look, 2 * minute, 10 * minute]) { expect(w.proposed().step).toBe("proof"); await w.later(wait); }
    expect(w.proposed()).toMatchObject({ step: "failed", problem: "The name service has not published the proof yet. Try again in an hour." });
    expect(w.names.ducks.get("ada")?.txt).toBe("");
    const asked = w.authority.requests.length;
    await w.later(day / 2);
    expect(w.authority.requests).toHaveLength(asked);
  });
  it("goes on with the second after a restart, and asks for nothing twice", async () => {
    await w.propose();
    await w.later(look);
    expect(w.proposed().work?.order?.proofs.map(({ status }) => status).toSorted()).toEqual(["pending", "valid"]);
    w.restart();
    await w.later(look);
    expect(w.proposed(), w.h.log.join("\n")).toMatchObject({ step: "check", problem: "" });
    expect(w.names.done).toEqual(["leads to 192.168.1.20", "txt written", "txt written", "txt cleared"]);
    expect(w.authority.requests.filter(({ path }) => path === "/new-order")).toHaveLength(1);
    expect(w.authority.accounts).toBe(1);
  });
  it("is waited for while the authority makes the certificate", async () => {
    w.authority.slow = true;
    await w.propose();
    await w.later(look);
    await w.later(look);
    expect(w.proposed()).toMatchObject({ step: "certificate", work: { order: { status: "processing" } } });
    await w.later(5000);
    await w.later(5000);
    expect(w.proposed(), w.h.log.join("\n")).toMatchObject({ step: "check", problem: "" });
  });
});

describe("somebody who does not answer", () => {
  it("is waited for as long as they ask, and the work goes on by itself", async () => {
    w.authority.busy = { "retry-after": "15600" };
    await w.propose();
    expect(w.proposed()).toMatchObject({ step: "proof", problem: "The certificate authority asks us to wait until 14:20. This goes on by itself." });
    w.authority.busy = undefined;
    await w.later(minute);
    expect(w.proposed().problem).not.toBe("");
    await w.later(15_600_000);
    expect(w.proposed().problem).toBe("");
  });
  it.each([
    ["an error of the connection", (token: string) => new Error(`fetch https://www.duckdns.org/update?token=${token} failed`, { cause: Object.assign(new Error(token), { code: "ECONNRESET" }) }), "DuckDNS cannot be reached. It is tried again at 10:10."],
    ["an answer", (token: string) => () => new Response(`no: ${token}`, { status: 503 }), "DuckDNS asks us to wait until 11:00. This goes on by itself."],
    ["an answer that makes no sense", (token: string) => () => new Response(`<html>${token}`), "DuckDNS gave an answer that cannot be used."],
    ["an answer that leads elsewhere", (token: string) => () => new Response(null, { status: 302, headers: { location: `https://elsewhere.example/?token=${token}` } }), "DuckDNS gave an answer that cannot be used."],
  ])("never brings the token into the log or the words: %s", async (_, fails, problem) => {
    w.names.fails = fails(w.names.token);
    await w.propose();
    expect(w.proposed().problem).toBe(problem);
    expect(everything()).not.toContain(w.names.token);
    expect(w.h.log.join()).toContain("DuckDNS");
  });
  it("is not asked at all in offline mode, and is once that ends", async () => {
    w.offline(true);
    await w.propose();
    expect([w.proposed().problem, w.names.done, w.authority.requests]).toEqual([expect.stringContaining("Offline mode is on"), [], []]);
    w.offline(false);
    await w.later(minute);
    expect(w.names.done).toEqual(["leads to 192.168.1.20", "txt written"]);
    expect(w.proposed().problem).toBe("");
  });
});

it("does nothing for a proposal that was given up while it waited for an answer", async () => {
  let give: () => void = () => undefined;
  const fetch = w.names.fetch;
  const asked = new Promise<void>((reached) => {
    Object.assign(w.names, { fetch: async (...what: Parameters<typeof fetch>) => { if (what[0].includes("/new-order")) { reached(); await new Promise<void>((go) => { give = go; }); } return fetch(...what); } });
  });
  await w.call("address.propose", w.entered);
  await asked;
  await w.call("address.remove", {});
  give();
  await w.look();
  expect(w.proposed()).toBeNull();
  expect(w.names.done).toEqual(["leads to 192.168.1.20"]);
});

it("points the name somewhere else at home, once", async () => {
  await w.propose();
  await w.later(look);
  await w.later(look);
  await w.use();
  await w.call("address.setHome", { home: "192.168.1.23" });
  await w.look();
  expect(w.names.done.filter((line) => line.startsWith("leads"))).toEqual(["leads to 192.168.1.20", "leads to 192.168.1.23"]);
  expect(w.current()).toMatchObject({ home: "192.168.1.23", pointed: "192.168.1.23", problem: "" });
  w.names.fails = new Error("away");
  await w.call("address.setHome", { home: "192.168.1.24" });
  expect(w.current().problem).toContain("DuckDNS cannot be reached.");
  w.names.fails = undefined;
  await w.later(3_600_000);
  expect([w.current().pointed, w.current().problem]).toEqual(["192.168.1.24", ""]);
});
