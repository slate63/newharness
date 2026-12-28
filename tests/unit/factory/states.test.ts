import { describe, expect, it } from "vitest";
import { hasEnded, isBuilding, mayFollow } from "../../../packages/core/src/factory/states.ts";
import { Brief, factoryAccess, LineSettings, OrderState } from "../../../packages/protocol/src/areas/factory.ts";

const allowed: Record<OrderState, OrderState[]> = {
  brief: ["approve", "stopped", "turned-down"], approve: ["waiting", "turned-down"], waiting: ["reproduce", "stopped", "turned-down"],
  reproduce: ["repair", "stopped", "turned-down"], repair: ["clean", "stopped", "turned-down"], clean: ["ready", "repair", "stopped", "turned-down"],
  review: [], ready: ["stopped", "turned-down"], open: [], merged: [], "turned-down": [], stopped: ["turned-down"],
};
const states = OrderState.options;

describe("the states of a work order", () => {
  it.each(states.flatMap((from) => states.map((to) => ({ from, to, may: allowed[from].includes(to) }))))("from $from to $to: $may", ({ from, to, may }) => {
    expect(mayFollow(from, to)).toBe(may);
  });
  it("count as building only in the three steps that work in a copy, and while nothing is asked", () => {
    expect(states.filter((state) => isBuilding({ state, asks: null }))).toEqual(["reproduce", "repair", "clean"]);
    expect(states.filter((state) => isBuilding({ state, asks: { kind: "cannot-now", text: "Busy." } }))).toEqual([]);
  });
  it("end only where nothing can follow: a stopped order still waits for the person", () => {
    expect(states.filter(hasEnded)).toEqual(["merged", "turned-down"]);
  });
});

describe("what a line and a brief may hold", () => {
  const brief = (statements: number) => ({ happens: "a", should: "b", show: "c", files: ["src/a.ts"], statements: Array.from({ length: statements }, (_, n) => `Statement ${n}`), outOfScope: "" });
  it("is two to five statements for a brief", () => {
    expect([1, 2, 5, 6].map((count) => Brief.safeParse(brief(count)).success)).toEqual([false, true, true, false]);
  });
  const settings = (checks: number) => ({
    checks: Array.from({ length: checks }, (_, n) => ({ name: `Check ${n}`, command: "true", minutes: 1 })), tests: { all: "test {report}", one: "test {file} {report}", minutes: 5 },
    testFiles: ["**/*.test.ts"], locked: [], limits: { files: 10, lines: 300, minutes: 60, turns: 100, hours: 4 }, models: { brief: null, work: null },
  });
  it("is at most eight checks for a line", () => {
    expect([0, 8, 9].map((count) => LineSettings.safeParse(settings(count)).success)).toEqual([true, true, false]);
  });
});

it("lets an API key read lines and orders and create an order, and nothing else", () => {
  const having = (access: string) => Object.entries(factoryAccess).filter(([, its]) => its === access).map(([method]) => method).toSorted();
  expect(having("read")).toEqual(["factory.lines", "factory.order", "factory.orders"]);
  expect(having("change")).toEqual(["factory.create"]);
  expect(having("browser")).toHaveLength(Object.keys(factoryAccess).length - 4);
});
