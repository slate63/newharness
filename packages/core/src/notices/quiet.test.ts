import { describe, expect, it } from "vitest";
import { quietUntil } from "./quiet.ts";

const until = (from: string, to: string, at: string, timeZone = "Europe/Berlin") => quietUntil({ from, to, timeZone }, new Date(at))?.toISOString() ?? null;

describe("quiet hours", () => {
  it("go over midnight in the time zone of the device", () => {
    expect(until("22:00", "07:00", "2027-01-10T20:59:59Z")).toBeNull();
    expect(until("22:00", "07:00", "2027-01-10T21:00:00Z")).toBe("2027-01-11T06:00:00.000Z");
    expect(until("22:00", "07:00", "2027-01-11T05:59:59Z")).toBe("2027-01-11T06:00:00.000Z");
    expect(until("22:00", "07:00", "2027-01-11T06:00:00Z")).toBeNull();
    // At the same moment it is afternoon elsewhere.
    expect(until("22:00", "07:00", "2027-01-10T21:00:00Z", "America/New_York")).toBeNull();
    expect(until("22:00", "07:00", "2027-01-10T18:00:00Z", "Asia/Kolkata")).toBe("2027-01-11T01:30:00.000Z");
  });
  it("can lie within one day", () => {
    expect(until("12:30", "14:00", "2027-01-10T11:29:00Z")).toBeNull();
    expect(until("12:30", "14:00", "2027-01-10T11:30:00Z")).toBe("2027-01-10T13:00:00.000Z");
    expect(until("12:30", "14:00", "2027-01-10T13:00:00Z")).toBeNull();
    expect(until("00:00", "06:00", "2027-01-09T23:00:00Z")).toBe("2027-01-10T05:00:00.000Z");
  });
  it("end when the clock says so in the nights it changes", () => {
    // It goes from 2:00 to 3:00, so the night is an hour shorter.
    expect(until("22:00", "07:00", "2027-03-27T22:00:00Z")).toBe("2027-03-28T05:00:00.000Z");
    expect(until("22:00", "07:00", "2027-03-28T05:00:00Z")).toBeNull();
    // It goes from 3:00 back to 2:00.
    expect(until("22:00", "07:00", "2027-10-30T22:00:00Z")).toBe("2027-10-31T06:00:00.000Z");
    expect(until("22:00", "07:00", "2027-10-31T05:30:00Z")).toBe("2027-10-31T06:00:00.000Z");
  });
  it("do not begin a second time when an hour comes twice, and end when an hour is left out", () => {
    // 2:30 comes at 0:30 and at 1:30 of UTC.
    expect(until("22:00", "02:30", "2027-10-31T00:29:00Z")).toBe("2027-10-31T00:30:00.000Z");
    for (const at of ["2027-10-31T00:30:00Z", "2027-10-31T01:10:00Z", "2027-10-31T01:40:00Z"]) expect(until("22:00", "02:30", at), at).toBeNull();
    // There is no 2:30 that night.
    expect(until("22:00", "02:30", "2027-03-28T00:59:00Z")).toBe("2027-03-28T01:30:00.000Z");
    expect(until("22:00", "02:30", "2027-03-28T01:30:00Z")).toBeNull();
  });
  it("are none when they begin and end at the same time, or when the system no longer knows the zone", () => {
    expect(until("08:00", "08:00", "2027-01-10T12:00:00Z")).toBeNull();
    expect(until("00:00", "23:59", "2027-01-10T12:00:00Z", "Europe/Nowhere")).toBeNull();
  });
});
