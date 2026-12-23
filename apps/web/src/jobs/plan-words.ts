import type { StartWhen } from "@newharness/protocol";
import { strings } from "../strings.ts";
import { formatFull } from "../ui/format.ts";
import { fromCron, type Plan } from "./plan.ts";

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

/** What makes work start, as one would say it. `account` and `workspace` are the names of those it watches. */
export function describeWhen(when: StartWhen, { account, workspace }: { account: string | undefined; workspace: string | undefined }): string {
  const { said, watchedSaid, kinds, accountGone, workspaceGone } = strings.starts;
  switch (when.kind) {
    case "repeat": return describePlan(fromCron(when.cron));
    case "once": return said.once(formatFull(when.at));
    case "address": return kinds.address;
    case "feed": return said.feed(URL.parse(when.url)?.host ?? when.url);
    case "git": {
      const text = said.git(list.format(when.what.map((each) => watchedSaid[each])), URL.parse(when.repository)?.pathname.replace(/^\/|\/$|\.git$/g, "") || when.repository);
      return when.branch ? said.matching(text, when.branch) : text;
    }
    case "mail": return said.mail(when.folder, account ?? accountGone);
    case "files": { const text = said.files(workspace ?? workspaceGone); return when.pattern ? said.matching(text, when.pattern) : text; }
  }
}
