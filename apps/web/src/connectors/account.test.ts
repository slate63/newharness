import type { Service } from "@newharness/protocol";
import { describe, expect, it } from "vitest";
import { inGroups, isPartial, missingFrom, placesOf } from "./account.ts";

const want = (name: string, required = false) => ({ name, title: `The ${name}`, help: "", secret: name === "password", required, initial: "" });
const service = (change: Partial<Service>): Service => ({
  id: "own", name: "Own", category: "mail", summary: "", kind: "account", address: "", asksAddress: false, hosts: [], shareable: false, ways: [{ way: "app-password", steps: [], wanted: ["user", "password", "imap", "smtp", "smtp_security", "from", "calendar", "contacts", "files", "calendar_link"].map((name) => want(name)) }],
  access: [{ id: "change", title: "Read and change" }], reads: [], changes: [], sees: "", manageUrl: "", checked: "", blocked: "", ...change,
});
const own = service({});

describe("the servers an account will reach", () => {
  it("have the ports that the server adds to what was typed", () => {
    expect(placesOf(own, "", { imap: " IMAP.example.com ", smtp: "smtp.example.com" }).hosts).toEqual(["imap.example.com:993", "smtp.example.com:465"]);
    expect(placesOf(own, "", { smtp: "smtp.example.com", smtp_security: "starttls" }).hosts).toEqual(["smtp.example.com:587"]);
    expect(placesOf(own, "", { imap: "nas:1993", smtp: "nas:1025", smtp_security: "starttls" }).hosts).toEqual(["nas:1993", "nas:1025"]);
    expect(placesOf(own, "", { calendar: "https://nas.local:5001/caldav/ada", contacts: "https://nas.local:5001/carddav/ada", files: "cloud.example.com" }).hosts).toEqual(["nas.local:5001", "cloud.example.com:443"]);
    expect(placesOf(own, "", { calendar_link: "webcal://calendar.example.com/secret.ics" }).hosts).toEqual(["calendar.example.com:443"]);
  });
  it("leave out what is no address yet", () => {
    expect(placesOf(own, "", { files: "two words", imap: "a b", calendar_link: "h" })).toEqual({ hosts: [], open: [] });
  });
  it("are named when nothing is encrypted on the way", () => {
    expect(placesOf(own, "", { files: "http://nas.local:5005", contacts: "https://nas.local:5001" }).open).toEqual(["nas.local:5005"]);
    const cloud = service({ asksAddress: true, address: "https://{host}/", hosts: ["{host}"] });
    expect(placesOf(cloud, "http://nas.local/cloud", {})).toEqual({ hosts: ["nas.local:80"], open: ["nas.local:80"] });
    expect(placesOf(cloud, "nas.local", {})).toEqual({ hosts: ["nas.local:443"], open: [] });
  });
  it("are those of the list for a provider that is known", () => {
    expect(placesOf(service({ hosts: ["imap.example.com:993", "*.example.com:443"] }), "", { imap: "evil.example" })).toEqual({ hosts: ["imap.example.com:993", "*.example.com:443"], open: [] });
  });
});

describe("what is still missing", () => {
  it("is what the provider needs", () => {
    const known = service({ hosts: ["imap.example.com:993"], ways: [{ way: "app-password", steps: [], wanted: [want("user", true), want("password", true), want("waitId", true)] }] });
    expect(missingFrom(known, {})).toBe("The user is missing.");
    expect(missingFrom(known, { user: "ada", password: " " })).toBe("The password is missing.");
    // The page gets this one by itself.
    expect(missingFrom(known, { user: "ada", password: "x" })).toBeNull();
  });
  it("depends on what is filled in for a provider of one's own", () => {
    const signsIn = { user: "ada@example.com", password: "x" };
    expect(missingFrom(own, signsIn)).toBe("Enter at least one server.");
    expect(missingFrom(own, { calendar_link: "https://example.com/a.ics" })).toBeNull();
    expect(missingFrom(own, { files: "cloud.example.com" })).toBe("The user is missing.");
    expect(missingFrom(own, { files: "cloud.example.com", user: "ada" })).toBe("The password is missing.");
    expect(missingFrom(own, { ...signsIn, smtp: "smtp.example.com" })).toMatch(/incoming mail/);
    expect(missingFrom(own, { ...signsIn, imap: "imap.example.com" })).toBeNull();
    expect(missingFrom(own, { ...signsIn, user: "ada", imap: "imap.example.com" })).toMatch(/mail address/);
    expect(missingFrom(own, { ...signsIn, user: "ada", from: "ada@example.com", imap: "imap.example.com" })).toBeNull();
    expect(missingFrom(own, { ...signsIn, calendar: "cal.example.com", calendar_link: "https://example.com/a.ics" })).toMatch(/not both/);
  });
});

it("knows when less was connected than the person wanted", () => {
  const mail = (smtp: string | null) => ({ transport: { type: "account" as const, provider: "own", user: "ada", mail: { imap: "i.example.com:993", smtp, smtpSecurity: "tls" as const, from: "a@example.com" }, calendar: null, contacts: null, files: null, certificate: null } });
  const parts = (works: boolean) => [{ part: "mail" as const, works, text: "" }];
  expect(isPartial(own, { smtp: "s.example.com" }, mail("s.example.com:465"), parts(true))).toBe(false);
  expect(isPartial(own, { smtp: "s.example.com" }, mail(null), parts(true))).toBe(true);
  // Nobody asked to send.
  expect(isPartial(own, {}, mail(null), parts(true))).toBe(false);
  expect(isPartial(service({ hosts: ["i.example.com:993"] }), {}, mail(null), parts(true))).toBe(true);
  expect(isPartial(own, {}, mail(null), parts(false))).toBe(true);
});

it("writes the number of a certificate in groups that can be compared", () => {
  const pairs = Array.from({ length: 32 }, (_, index) => index.toString(16).padStart(2, "0").toUpperCase());
  expect(inGroups(pairs.join(":"))).toEqual(Array.from({ length: 8 }, (_, row) => pairs.slice(row * 4, row * 4 + 4).join(":")));
  expect(inGroups(pairs.join("").toLowerCase())).toEqual(inGroups(pairs.join(":")));
});
