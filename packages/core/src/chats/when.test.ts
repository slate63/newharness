import { describe, expect, it } from "vitest";
import { readPeriod } from "./when.ts";

const berlin = "Europe/Berlin";
const tuesday = new Date("2026-12-22T11:00:00Z");
const read = (query: string, now: Date | string = tuesday, timeZone = berlin) => readPeriod(query, new Date(now), timeZone);
/** Midnight in Berlin while it has winter time or summer time. */
const midnight = (day: string | null) => {
  if (day === null) return null;
  const summer = ["2026-03-30", "2026-04-01", "2026-10-01", "2026-10-25"].includes(day);
  return new Date(`${day}T00:00:00${summer ? "+02:00" : "+01:00"}`).toISOString();
};
const hours = ({ period }: ReturnType<typeof readPeriod>) => (Date.parse(String(period?.to)) - Date.parse(String(period?.from))) / 3_600_000;

describe("times in a search", () => {
  // The second day is the one after the last that counts.
  it.each<[string, string | null, string | null]>([
    ["today", "2026-12-22", "2026-12-23"],
    ["yesterday", "2026-12-21", "2026-12-22"],
    ["this week", "2026-12-21", "2026-12-28"],
    ["last week", "2026-12-14", "2026-12-21"],
    ["this month", "2026-12-01", "2027-01-01"],
    ["last month", "2026-11-01", "2026-12-01"],
    ["this year", "2026-01-01", "2027-01-01"],
    ["last year", "2025-01-01", "2026-01-01"],
    ["3 days ago", "2026-12-19", "2026-12-20"],
    ["3 weeks ago", "2026-11-30", "2026-12-07"],
    ["2 months ago", "2026-10-01", "2026-11-01"],
    ["2 years ago", "2024-01-01", "2025-01-01"],
    ["2026-11-03", "2026-11-03", "2026-11-04"],
    ["2026-11", "2026-11-01", "2026-12-01"],
    ["2026", "2026-01-01", "2027-01-01"],
    ["before 2026-11-03", null, "2026-11-03"],
    ["before 2026-11", null, "2026-11-01"],
    ["before 2026", null, "2026-01-01"],
    ["after 2026-11-03", "2026-11-04", null],
    ["after 2026-11", "2026-12-01", null],
    ["after 2025", "2026-01-01", null],
    ["since 2026-11-03", "2026-11-03", null],
    ["since 2026-11", "2026-11-01", null],
    ["since 2026", "2026-01-01", null],
  ])("understands %s", (words, from, to) => {
    const period = { from: midnight(from), to: midnight(to) };
    expect(read(words)).toEqual({ rest: "", period });
    expect(read(`heating ${words.toUpperCase()} greenhouse`)).toEqual({ rest: "heating greenhouse", period });
  });

  it("understands numbers written as words", () => {
    const names = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
    names.forEach((name, index) => expect(read(`${name} days ago`), name).toEqual(read(`${index + 1} days ago`)));
    expect(read("a week ago")).toEqual(read("last week"));
    expect(read("1 month ago")).toEqual(read("last month"));
    expect(read("two weeks ago").period).toEqual({ from: midnight("2026-12-07"), to: midnight("2026-12-14") });
  });

  it("reads a letter that counts as an English one as that letter", () => {
    expect(read("thi\u017F week")).toEqual(read("this week"));
    expect(read("\u017Fix wee\u212As ago")).toEqual(read("six weeks ago"));
  });

  it("leaves the other words to be searched", () => {
    expect(read("heating last week")).toEqual({ rest: "heating", period: { from: midnight("2026-12-14"), to: midnight("2026-12-21") } });
    expect(read("budget 2026")).toEqual({ rest: "budget", period: { from: midnight("2026-01-01"), to: midnight("2027-01-01") } });
    expect(read("last  week, the heating").rest).toBe(", the heating");
    expect(read("yesterday's plan").rest).toBe("plan");
    expect(read("last week\u2019s plan").rest).toBe("plan");
    expect(read(" (Yesterday?) ")).toEqual({ rest: "", period: read("yesterday").period });
  });

  it("counts only the first time, and leaves the second as a word", () => {
    expect(read("budget 2025 or last week")).toEqual({ rest: "budget or last week", period: read("2025").period });
    expect(read("room 1984 yesterday")).toEqual({ rest: "room 1984", period: read("yesterday").period });
  });

  it.each([
    "room 1984", "room 1999", "in 2028", "since 1984", "2026-13", "2026-00", "2026-02-29", "2026-11-31", "before 2026-02-30", "0026-11", "2026-1-3",
    "2026-11-03T10:00", "2026-11-033", "120261", "v2026", "report-2026.pdf", "2026.5", "1,2026", "2025/2026", "2025\u20132026",
    "0 days ago", "9999 years ago", "10000 days ago", "1.5 years ago", "2-3 weeks ago", "thirteen days ago", "3 days", "\u00FCtoday", "todays", "lastweek", "letzte Woche", "heating", "",
  ])("finds no time in \"%s\"", (query) => { expect(read(query)).toEqual({ rest: query, period: null }); });

  it("takes a bare year from 2000 to the next, by the year it is for the person", () => {
    expect(read("2000").period).not.toBeNull();
    expect(read("2027").period).not.toBeNull();
    expect(read("2028", "2026-12-31T23:30:00Z").period).not.toBeNull();
    expect(read("2028", "2026-12-31T23:30:00Z", "America/New_York").period).toBeNull();
    expect(read("2024-02-29").period).toEqual({ from: midnight("2024-02-29"), to: midnight("2024-03-01") });
  });

  it("goes by the person's day at the turn of a year", () => {
    const now = "2026-12-31T23:10:00Z";
    expect(read("yesterday", now).period).toEqual({ from: "2026-12-30T23:00:00.000Z", to: "2026-12-31T23:00:00.000Z" });
    expect(read("last month", now).period).toEqual({ from: midnight("2026-12-01"), to: midnight("2027-01-01") });
    expect(read("last year", now).period).toEqual(read("2026", now).period);
    // The week began in the old year.
    expect(read("this week", now).period).toEqual({ from: midnight("2026-12-28"), to: midnight("2027-01-04") });
    expect(read("yesterday", now, "America/New_York").period).toEqual({ from: "2026-12-30T05:00:00.000Z", to: "2026-12-31T05:00:00.000Z" });
  });

  it("begins the week on Monday, also on a Sunday and on a Monday", () => {
    const week = { from: midnight("2026-12-21"), to: midnight("2026-12-28") };
    expect(read("this week", "2026-12-27T22:59:59Z").period).toEqual(week);
    expect(read("this week", "2026-12-20T23:00:00Z").period).toEqual(week);
  });

  it("does not leave out a month that is shorter than the day it is", () => {
    expect(read("last month", "2026-03-31T10:00:00Z").period).toEqual({ from: midnight("2026-02-01"), to: midnight("2026-03-01") });
  });

  it("knows days of 23 and of 25 hours", () => {
    const spring = read("yesterday", "2026-03-30T10:00:00Z");
    expect(spring.period).toEqual({ from: midnight("2026-03-29"), to: midnight("2026-03-30") });
    expect(hours(spring)).toBe(23);
    const autumn = read("yesterday", "2026-10-26T10:00:00Z");
    expect(autumn.period).toEqual({ from: midnight("2026-10-25"), to: midnight("2026-10-26") });
    expect(hours(autumn)).toBe(25);
    expect(hours(read("last week", "2026-03-30T10:00:00Z"))).toBe(7 * 24 - 1);
    // In the hour that comes twice it is still the same day.
    for (const now of ["2026-10-25T00:30:00Z", "2026-10-25T01:30:00Z"]) expect(read("today", now).period).toEqual(autumn.period);
  });

  it("begins a day at its first moment where the clocks change at midnight", () => {
    // From 0:00 to 1:00, so there is no midnight.
    expect(read("2026-04-24", tuesday, "Africa/Cairo").period).toEqual({ from: "2026-04-23T22:00:00.000Z", to: "2026-04-24T21:00:00.000Z" });
    // From 1:00 back to 0:00, so midnight comes twice.
    expect(read("2026-11-01", tuesday, "America/Havana").period).toEqual({ from: "2026-11-01T04:00:00.000Z", to: "2026-11-02T05:00:00.000Z" });
    // From 24:00 back to 23:00, so the day before is the long one.
    expect(read("2026-04-04", tuesday, "America/Santiago").period).toEqual({ from: "2026-04-04T03:00:00.000Z", to: "2026-04-05T04:00:00.000Z" });
  });

  it.each([
    ["spaces", `last${" ".repeat(300_000)}x`], ["numbers", "1 ".repeat(150_000)], ["digits", "1".repeat(300_000)], ["years", "1984 ".repeat(60_000)],
    ["days that do not exist", "before 2026-02-30 ".repeat(20_000)], ["words", "last ".repeat(60_000)], ["marks", `yesterday${"?".repeat(300_000)}x`],
  ])("is quick with a long text of %s", (_, query) => {
    const began = performance.now();
    readPeriod(query, tuesday, berlin);
    expect(performance.now() - began).toBeLessThan(1000);
  });
});
