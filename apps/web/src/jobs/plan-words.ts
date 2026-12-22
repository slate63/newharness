import { strings } from "../strings.ts";
import type { Plan } from "./plan.ts";

const words = strings.jobs;
const names = new Intl.DateTimeFormat(navigator.language, { weekday: "long", timeZone: "UTC" });
const list = new Intl.ListFormat(navigator.language, { type: "conjunction" });

/** 0 is Sunday; the fourth of January 1970 was one. */
export const weekdayName = (day: number): string => names.format(new Date(Date.UTC(1970, 0, 4 + day)));

/** A plan as one would say it. */
export function describePlan(plan: Plan): string {
  switch (plan.every) {
    case "hour": return words.saidHour(String(plan.minute).padStart(2, "0"));
    case "day": return words.saidDay(plan.time);
    case "weekday": return words.saidWeekday(plan.time);
    case "week": return words.saidWeek(list.format([1, 2, 3, 4, 5, 6, 0].filter((day) => plan.days.includes(day)).map(weekdayName)), plan.time);
    case "custom": return words.saidCustom(plan.cron);
  }
}
