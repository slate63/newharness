import { expect, it } from "vitest";
import { parseRoute, routeAddress, type Route } from "./route.ts";

it.each<[string, Route]>([
  ["#/c/a", { screen: "conversation", id: "a" }],
  ["#/c/a/b", { screen: "conversation", id: "a", eventId: "b" }],
  ["#/library", { screen: "library", id: null }],
  ["#/library/i", { screen: "library", id: "i" }],
  ["#/agent/-/p", { screen: "agent", projectId: "p" }],
  ["#/settings/address", { screen: "settings", section: "address" }],
  ["#/address-check/a-b_c", { screen: "address-check", token: "a-b_c" }],
  ["#/skills/s/p", { screen: "skills", id: "s", projectId: "p" }],
])("reads %s and writes it back the same", (address, route) => {
  expect(parseRoute(address)).toEqual(route);
  expect(routeAddress(route)).toBe(address);
});
