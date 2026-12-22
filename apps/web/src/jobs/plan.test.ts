import { describe, expect, it } from "vitest";
import { changeEvery, fromCron, planProblem, toCron, type Plan } from "./plan.ts";

describe("a repeating plan", () => {
  it("survives being written as cron and read again", () => {
    const plans: Plan[] = [{ every: "hour", minute: 5 }, { every: "day", time: "09:05" }, { every: "weekday", time: "18:30" }, { every: "week", days: [0, 3], time: "00:00" }];
    expect(plans.map(toCron)).toEqual(["5 * * * *", "5 9 * * *", "30 18 * * 1-5", "0 0 * * 0,3"]);
    expect(plans.map(toCron).map(fromCron)).toEqual(plans);
  });
  it("reads names and both numbers for Sunday", () => {
    expect(fromCron("0 9 * * MON-FRI")).toEqual({ every: "weekday", time: "09:00" });
    expect(fromCron("0 9 * * sun,7,wed")).toEqual({ every: "week", days: [0, 3], time: "09:00" });
  });
  it("leaves what it cannot show as it was written", () => {
    for (const cron of ["*/5 * * * *", "0 9 1 * *", "0 9 * * 1-3", "0 25 * * *", "0 9 * *", "0 9 * 6 1"]) expect(fromCron(cron)).toEqual({ every: "custom", cron });
    expect(toCron({ every: "custom", cron: "  */5  * * * * " })).toBe("*/5 * * * *");
  });
  it("keeps the time when the rhythm changes, and names what is missing", () => {
    expect(changeEvery({ every: "day", time: "07:15" }, "week")).toEqual({ every: "week", days: [1], time: "07:15" });
    expect(changeEvery({ every: "weekday", time: "07:15" }, "custom")).toEqual({ every: "custom", cron: "15 7 * * 1-5" });
    expect([planProblem({ every: "week", days: [], time: "07:15" }), planProblem({ every: "day", time: "" }), planProblem({ every: "hour", minute: 60 }), planProblem({ every: "custom", cron: "* *" }), planProblem({ every: "day", time: "07:15" })]).toEqual(["days", "time", "minute", "fields", null]);
  });
});
