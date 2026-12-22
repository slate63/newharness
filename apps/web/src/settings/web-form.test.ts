import type { WebSettings } from "@newharness/protocol";
import { describe, expect, it } from "vitest";
import { formOf, hostToAllow, problemsOf, type WebForm, webChange } from "./web-form.ts";

const off: WebSettings = { pages: false, provider: "none", address: "", hasKey: false, usedThisMonth: 0, country: "", language: "en", searchesPerMonth: 1000, searchesPerPersonPerDay: 200, blockedSites: [] };
const brave: WebSettings = { ...off, pages: true, provider: "brave", hasKey: true, address: "http://search.home" };
const change = (saved: WebSettings, edits: Partial<WebForm>) => webChange({ ...formOf(saved), ...edits }, saved);
const problems = (saved: WebSettings, edits: Partial<WebForm>, allowed: string[] = []) => Object.keys(problemsOf({ ...formOf(saved), ...edits }, saved, allowed));

describe("what is sent when the settings of the web are saved", () => {
  it("is nothing while nothing differs", () => {
    for (const saved of [off, brave, { ...off, pages: true }]) expect(change(saved, {})).toEqual({});
    expect(change({ ...brave, blockedSites: ["example.org"] }, { blocked: " example.org \n\n", country: " ", perMonth: "1000 " })).toEqual({});
  });
  it("names the level and the service", () => {
    expect(change(off, { level: "pages" })).toEqual({ pages: true, provider: "none" });
    expect(change(off, { level: "search", service: "wikipedia" })).toEqual({ provider: "wikipedia" });
    expect(change(brave, { level: "pages" })).toEqual({ pages: true, provider: "none" });
    expect(change(brave, { level: "off" })).toEqual({ pages: false, provider: "none" });
  });
  it("leaves out a key that was not typed, because an empty one would remove the saved one", () => {
    expect(change(brave, { key: "", country: "DE" })).toEqual({ country: "de" });
    expect(change(brave, { key: "  " })).toEqual({});
    expect(change(brave, { key: " new " })).toEqual({ key: "new" });
  });
  it("leaves out what the chosen level and service do not show", () => {
    expect(change(brave, { level: "off", key: "new", country: "de", blocked: "example.org", perDay: "x" })).toEqual({ pages: false, provider: "none" });
    expect(change(brave, { level: "pages", key: "new", country: "de", language: "de", blocked: "example.org" })).toEqual({ pages: true, provider: "none", language: "de", blockedSites: ["example.org"] });
    expect(change(brave, { service: "wikipedia", key: "new", address: "http://other.home", allowPrivate: true })).toEqual({ provider: "wikipedia" });
    expect(change(brave, { service: "searxng", key: "new", address: " http://other.home ", allowPrivate: true })).toEqual({ provider: "searxng", address: "http://other.home", allowPrivate: true });
  });
});

describe("what is missing before the settings of the web can be saved", () => {
  it("is a service, a key for Brave, and an address for SearXNG", () => {
    expect(problems(off, { level: "search" })).toEqual(["service"]);
    expect(problems(off, { level: "search", service: "brave" })).toEqual(["key"]);
    expect(problems(off, { level: "search", service: "brave", key: "k" })).toEqual([]);
    expect(problems(brave, { country: "de" })).toEqual([]);
    expect(problems(off, { level: "search", service: "tavily" })).toEqual([]);
    expect(problems(off, { level: "search", service: "searxng" })).toEqual(["address"]);
    expect(problems(off, { level: "search", service: "searxng", address: "http://" })).toEqual(["address"]);
  });
  it("is a tick for a private address that is not listed", () => {
    const own = { level: "search", service: "searxng", address: "http://192.168.1.30:8888/" } as const;
    expect(problems(off, own)).toEqual(["allowPrivate"]);
    expect(problems(off, { ...own, allowPrivate: true })).toEqual([]);
    for (const listed of ["192.168.1.30", "192.168.1.30:8888"]) expect(problems(off, own, [listed]), listed).toEqual([]);
    expect(problems(off, { ...own, address: "https://searx.example.org" })).toEqual([]);
  });
  it("is said for each value that does not fit, and only while it is shown", () => {
    const wrong = { country: "germany", language: "e", perMonth: "5", perDay: "1.5", blocked: "x".repeat(301) };
    expect(problems(brave, wrong).toSorted()).toEqual(["blocked", "country", "language", "perDay", "perMonth"]);
    expect(problems(brave, { ...wrong, level: "pages" }).toSorted()).toEqual(["blocked", "language"]);
    expect(problems(brave, { ...wrong, level: "off" })).toEqual([]);
    expect(problems(brave, { blocked: Array.from({ length: 501 }, (_, i) => `s${i}.org`).join("\n"), perMonth: "" })).toEqual(["perMonth", "blocked"]);
  });
});

it("knows the addresses that are plainly private", () => {
  for (const address of ["10.0.0.2", "http://172.16.0.1", "http://172.31.0.1", "192.168.1.30:8888", "http://127.0.0.1", "http://169.254.1.1", "http://100.64.0.1", "http://198.18.0.5", "http://[::1]:80", "http://[fd00::1]", "http://[fe80::1]", "http://nas:8080", "search.home", "http://a.lan", "http://a.local", "http://host.docker.internal"]) {
    expect(hostToAllow(address, []), address).not.toBeNull();
  }
  for (const address of ["http://172.32.0.1", "http://100.128.0.1", "http://93.184.215.14", "http://10.example.org", "http://127.example.org", "http://[::ffff:808:808]", "http://[2606:2800::1]", "https://searx.example.org", "", "http://"]) expect(hostToAllow(address, []), address).toBeNull();
  expect(hostToAllow("https://search.home", ["search.home:443"])).toBeNull();
  expect(hostToAllow("http://search.home", ["search.home:443"])).toBe("search.home");
});
