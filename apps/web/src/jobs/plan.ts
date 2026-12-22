/** The everyday ways to repeat something, and the five cron fields they stand for. */
export type Plan =
  | { every: "hour"; minute: number }
  | { every: "day" | "weekday"; time: string }
  | { every: "week"; days: number[]; time: string }
  | { every: "custom"; cron: string };
export type Every = Plan["every"];

const pad = (value: number): string => String(value).padStart(2, "0");
const clock = (time: string): { hour: number; minute: number } => {
  const [hour = 0, minute = 0] = time.split(":").map(Number);
  return { hour, minute };
};

export function toCron(plan: Plan): string {
  if (plan.every === "custom") return plan.cron.trim().replace(/\s+/g, " ");
  if (plan.every === "hour") return `${plan.minute} * * * *`;
  const { hour, minute } = clock(plan.time);
  const days = "days" in plan ? plan.days.toSorted((a, b) => a - b).join(",") : plan.every === "day" ? "*" : "1-5";
  return `${minute} ${hour} * * ${days}`;
}

const dayNames = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
/** Weekday numbers from 0 for Sunday, or null for anything but a plain list. */
function readDays(text: string): number[] | null {
  const days = text.toLowerCase().split(",").map((word) => (/^[0-7]$/.test(word) ? Number(word) % 7 : dayNames.indexOf(word)));
  return days.includes(-1) ? null : [...new Set(days)].sort((a, b) => a - b);
}

/** Recognises what the builder can show; everything else stays as it was written. */
export function fromCron(cron: string): Plan {
  const custom: Plan = { every: "custom", cron };
  const [minute = "", hour = "", day, month, weekday = "", ...rest] = cron.trim().split(/\s+/);
  if (rest.length > 0 || day !== "*" || month !== "*" || !/^\d{1,2}$/.test(minute) || Number(minute) > 59) return custom;
  if (hour === "*") return weekday === "*" ? { every: "hour", minute: Number(minute) } : custom;
  if (!/^\d{1,2}$/.test(hour) || Number(hour) > 23) return custom;
  const time = `${pad(Number(hour))}:${pad(Number(minute))}`;
  if (weekday === "*") return { every: "day", time };
  if (/^(1-5|mon-fri)$/i.test(weekday)) return { every: "weekday", time };
  const days = readDays(weekday);
  return days ? { every: "week", days, time } : custom;
}

/** Changing how often keeps the time that was chosen. */
export function changeEvery(plan: Plan, every: Every): Plan {
  const time = "time" in plan ? plan.time : "09:00";
  switch (every) {
    case "hour": return { every, minute: "time" in plan ? clock(plan.time).minute : 0 };
    case "day": case "weekday": return { every, time };
    case "week": return { every, days: [1], time };
    case "custom": return { every, cron: toCron(plan) };
  }
}

/** Why a plan cannot be saved, in terms the form can show. The server has the last word on a written schedule. */
export function planProblem(plan: Plan): "days" | "time" | "minute" | "fields" | null {
  if (plan.every === "hour") return Number.isInteger(plan.minute) && plan.minute >= 0 && plan.minute <= 59 ? null : "minute";
  if (plan.every === "custom") return plan.cron.trim().split(/\s+/).length === 5 ? null : "fields";
  if (!/^\d{2}:\d{2}$/.test(plan.time)) return "time";
  return plan.every === "week" && plan.days.length === 0 ? "days" : null;
}
