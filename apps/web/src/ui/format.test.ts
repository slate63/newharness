import { expect, it } from "vitest";
import { formatAgo, formatDay } from "./format.ts";

it("a day has its year only when that is another one", () => {
  const now = new Date(2026, 11, 22);
  expect(formatDay(new Date(2026, 11, 3, 12).toISOString(), now)).toMatch(/December/);
  expect(formatDay(new Date(2026, 11, 3, 12).toISOString(), now)).not.toContain("2026");
  expect(formatDay(new Date(2025, 11, 3, 12).toISOString(), now)).toContain("2025");
});

it("how long ago something was is said in one round part", () => {
  const now = new Date(2026, 11, 22, 12);
  const ago = (seconds: number) => formatAgo(new Date(now.getTime() - seconds * 1000).toISOString(), now);
  expect([-5, 30, 60, 3 * 3600 + 1700, 86_400, 40 * 86_400].map(ago)).toEqual(["just now", "just now", "1 minute ago", "3 hours ago", "1 day ago", "40 days ago"]);
});
