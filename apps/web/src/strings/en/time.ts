export const time = {
  today: "Today", moment: "under 1 s", span: (parts: [number, string][]) => parts.filter(([count]) => count > 0).map(([count, unit]) => `${count} ${unit}`).join(" "),
  seconds: (count: number) => (count === 1 ? "1 second" : `${count} seconds`),
  minutes: (count: number) => (count === 1 ? "1 minute" : `${count} minutes`),
  hours: (count: number) => (count === 1 ? "1 hour" : `${count} hours`),
  days: (count: number) => (count === 1 ? "1 day" : `${count} days`),
  justNow: "just now", ago: (span: string) => `${span} ago`,
} as const;
