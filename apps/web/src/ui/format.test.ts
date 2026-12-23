import { expect, it } from "vitest";
import { formatDay } from "./format.ts";

it("a day has its year only when that is another one", () => {
  const now = new Date(2026, 11, 22);
  expect(formatDay(new Date(2026, 11, 3, 12).toISOString(), now)).toMatch(/December/);
  expect(formatDay(new Date(2026, 11, 3, 12).toISOString(), now)).not.toContain("2026");
  expect(formatDay(new Date(2025, 11, 3, 12).toISOString(), now)).toContain("2025");
});
