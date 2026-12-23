import type { Service } from "@newharness/protocol";
import { describe, expect, it } from "vitest";
import { contacted, freeName, groupsOf, matches, needOf } from "./service.ts";

const service = (change: Partial<Service> = {}): Service => ({
  id: "board", name: "Board", category: "work", summary: "Issues and projects", kind: "remote", address: "https://board.example/mcp", asksAddress: false, hosts: ["board.example", "login.example"], shareable: true,
  ways: [{ way: "register", steps: [], wanted: [] }], access: [{ id: "read", title: "Read only" }], reads: ["boards"], changes: [], sees: "", manageUrl: "", checked: "2026-12-22", blocked: "", ...change,
});
const home = service({ id: "home", name: "Home", category: "home", summary: "Lights", address: "http://{host}:8123/api/mcp", asksAddress: true, hosts: ["{host}"] });

describe("the list of services", () => {
  it("is searched by name, by what a service does and by group, in any order and case", () => {
    const list = [service(), home, service({ id: "mail", name: "Post", category: "mail", summary: "Letters" })];
    const found = (query: string) => list.filter((each) => matches(each, query)).map(({ id }) => id);
    expect(found("board")).toEqual(["board"]);
    expect(found("projects ISSUES")).toEqual(["board"]);
    expect(found("calendar")).toEqual(["mail"]);
    expect(found("  ")).toEqual(["board", "home", "mail"]);
    expect(found("issues lights")).toEqual([]);
  });
  it("shows its groups in one order, without empty ones", () => {
    expect(groupsOf([home, service({ category: "reference" }), service({ category: "mail" })]).map(({ category }) => category)).toEqual(["mail", "home", "reference"]);
  });
});

it("says what an account needs, which is not always an app password", () => {
  const account = (...names: string[]) => service({ kind: "account", ways: [{ way: "app-password", steps: [], wanted: names.map((name) => ({ name, title: name, help: "", secret: false, required: true, initial: "" })) }] });
  expect([service(), account("user", "password"), account("waitId"), account("calendar_link")].map(needOf)).toEqual(["Sign in", "App password", "Sign in", "Needs a calendar link"]);
});

it("says which hosts are contacted, and nothing before the address is known", () => {
  expect(contacted(service(), "")).toEqual(["board.example", "login.example"]);
  expect(contacted(home, "")).toBeNull();
  expect(contacted(home, "two words")).toBeNull();
  expect(contacted(home, "homeassistant.local")).toEqual(["homeassistant.local:8123"]);
  expect(contacted(home, "https://home.example.com")).toEqual(["home.example.com"]);
  expect(contacted(home, "192.168.1.5:9000")).toEqual(["192.168.1.5:9000"]);
});

it("offers a name that is still free", () => {
  expect(freeName("Board", [])).toBe("Board");
  expect(freeName("Board", ["board"])).toBe("Board 2");
  expect(freeName("Board", ["Board", "board-2"])).toBe("Board 3");
  expect(freeName("Board 2", ["Board 2"])).toBe("Board 3");
  expect(freeName("x".repeat(60), ["x".repeat(60)])).toBe(`${"x".repeat(58)} 2`);
});
