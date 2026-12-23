import type { ConnectorDraft, ConnectorTransport } from "@newharness/protocol";
import { describe, expect, it } from "vitest";
import { answersOf, fieldsOf, isNeeded } from "./server-values.ts";

const remote = (url: string, headers: Record<string, string> = {}, secretHeaders: string[] = []): ConnectorTransport => ({ type: "remote", url, headers, secretHeaders, clientId: "" });
const value = (name: string, over: Partial<ConnectorDraft["wanted"][number]> = {}) => ({ name, title: name, help: "", secret: false, required: true, initial: "", ...over });
const draft = (transport: ConnectorTransport, wanted: ConnectorDraft["wanted"]): ConnectorDraft => ({ name: "db", transport, wanted, bundleId: null, description: "", warnings: [] });
const token = { Authorization: "Bearer ${TOKEN}" };
const wanted = [value("TOKEN", { secret: true })];
const address = "https://a.example/mcp";

describe("the values of a server that is added again", () => {
  const kept = (before: ConnectorTransport, now: ConnectorTransport, missingValues: string[] = []) => fieldsOf(draft(now, wanted), { transport: before, missingValues })[0]?.kept;
  it("are kept at the same address, and asked for at another", () => {
    expect(kept(remote(address, token), remote("https://a.example/other", token))).toBe(true);
    expect(kept(remote(address, token), remote("https://b.example/mcp", token))).toBe(false);
    expect(kept(remote(address, token), remote("http://a.example/mcp", token))).toBe(false);
    expect(kept(remote(address, token), remote("https://a.example:444/mcp", token))).toBe(false);
    expect(kept(remote(address, token), { type: "program", command: "db", args: ["${TOKEN}"], environment: {}, secretEnvironment: [] })).toBe(false);
  });
  it("are asked for when they were never given, could be left out before, or stand in the address", () => {
    expect(kept(remote(address, token), remote(address, token), ["TOKEN"])).toBe(false);
    expect(kept(remote(address, { Authorization: "Bearer ${TOKEN:-x}" }), remote(address, token))).toBe(false);
    expect(kept(remote(address), remote(address, token))).toBe(false);
    expect(kept(remote("https://${TOKEN}/mcp"), remote("https://${TOKEN}/mcp"))).toBe(false);
  });
  it("are kept for a header that the person gives as a whole, and none on the first time", () => {
    const own = draft(remote(address, {}, ["X-Key"]), [value("X-Key", { secret: true })]);
    expect(fieldsOf(own, { transport: own.transport, missingValues: [] })[0]?.kept).toBe(true);
    expect(fieldsOf(own, undefined)[0]?.kept).toBe(false);
  });
});

it("sends what the fields show, and names what is still needed", () => {
  const typed = (values: Record<string, string>) => new Map(Object.entries(values));
  const fields = fieldsOf(draft(remote(address), [value("REGION"), value("LEVEL", { required: false, initial: "3" }), value("KEY", { secret: true, required: false })]), undefined);
  expect(isNeeded(fields[0]!, typed({}))).toBe(true);
  expect(isNeeded(fields[0]!, typed({ REGION: "eu" }))).toBe(false);
  expect(isNeeded(fields[2]!, typed({}))).toBe(false);
  expect(answersOf(fields, typed({ REGION: "eu" }))).toEqual({ REGION: "eu", LEVEL: "3" });
  // An empty field stands for what the file says, and not for what was saved once.
  expect(answersOf(fields, typed({ REGION: "eu", LEVEL: "", KEY: "k" }))).toEqual({ REGION: "eu", LEVEL: "3", KEY: "k" });
});

it("takes any name that a file can choose", () => {
  const fields = fieldsOf(draft(remote(address), [value("constructor")]), undefined);
  expect(isNeeded(fields[0]!, new Map())).toBe(true);
  expect(answersOf(fields, new Map())).toEqual({});
});
