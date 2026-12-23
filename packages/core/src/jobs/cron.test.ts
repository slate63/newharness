import { expect, it } from "vitest";
import { momentOf, nextRun, parseCron } from "./cron.ts";

const at = (text: string) => Date.parse(text);
it.each([
  ["0 9 * * *", "UTC", "2026-12-21T08:59:30Z", "2026-12-21T09:00:00Z"], ["0 9 * * *", "UTC", "2026-12-21T09:00:00Z", "2026-12-22T09:00:00Z"], ["*/15 * * * *", "UTC", "2026-12-21T09:01:00Z", "2026-12-21T09:15:00Z"],
  ["30 7 * * mon-fri", "America/New_York", "2026-12-25T13:00:00Z", "2026-12-28T12:30:00Z"], ["0 0 1 1 *", "Europe/Oslo", "2026-12-21T00:00:00Z", "2026-12-31T23:00:00Z"], ["0 12 13 * 5", "UTC", "2026-12-21T00:00:00Z", "2026-12-25T12:00:00Z"],
  ["0 8 * * 0,6", "UTC", "2026-12-21T00:00:00Z", "2026-12-26T08:00:00Z"], ["0 6 29 2 *", "UTC", "2026-03-01T00:00:00Z", "2028-02-29T06:00:00Z"], ["0 8 * * 7", "UTC", "2026-12-21T00:00:00Z", "2026-12-27T08:00:00Z"],
  // The clocks go forward in Oslo on 28 March 2027; nine o'clock stays nine o'clock.
  ["0 9 * * *", "Europe/Oslo", "2027-03-27T09:00:00Z", "2027-03-28T07:00:00Z"],
])("%s in %s after %s", (cron, zone, after, expected) => expect(new Date(nextRun(cron, zone, at(after)) ?? 0).toISOString()).toBe(new Date(expected).toISOString()));
it.each(["", "* * * *", "61 * * * *", "* * * * blue", "5-1 * * * *", "*/0 * * * *"])("refuses %j", (cron) => expect(() => parseCron(cron)).toThrow());
it("refuses an unknown time zone, and gives nothing for a day that never comes", () => {
  expect(() => nextRun("0 0 * * *", "Mars/Base", 0)).toThrow(/time zone/);
  expect(nextRun("0 0 31 2 *", "UTC", at("2026-01-01T00:00:00Z"))).toBeUndefined();
});

it.each([
  ["2026-12-24T09:00", "Europe/Amsterdam", "2026-12-24T08:00Z"], ["2026-07-01 09:00", "America/New_York", "2026-07-01T13:00Z"], ["2026-12-24T09:00:00Z", "Asia/Tokyo", "2026-12-24T09:00Z"], ["2026-12-24T09:00+02:00", "Asia/Tokyo", "2026-12-24T07:00Z"],
  ["2026-03-29T03:30", "Europe/Amsterdam", "2026-03-29T01:30Z"], ["2026-10-25T04:00", "Europe/Amsterdam", "2026-10-25T03:00Z"],
])("%s in %s is %s", (text, zone, moment) => expect(new Date(momentOf(text, zone)).toISOString()).toBe(new Date(moment).toISOString()));
it.each(["tomorrow", "2026-02-30T09:00", "2026-12-24", "2026-12-24T25:00"])("%j is no time", (text) => expect(() => momentOf(text, "UTC")).toThrow("Write it like"));
