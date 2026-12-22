import { strings } from "../strings.ts";

const locale = navigator.language;
const number = new Intl.NumberFormat(locale);
const oneDecimal = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });
const day = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" });
const full = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });

export const formatNumber = (value: number): string => number.format(Math.round(value));
export const formatRate = (value: number): string => oneDecimal.format(value);

export function formatTokens(value: number): string {
  return value < 10_000 ? number.format(value) : `${oneDecimal.format(value / 1000)}k`;
}

/** Windows are known by their round names: 131,072 is 128k, and so is 128,000, which also divides by 1024. */
export const formatWindow = (tokens: number): string => (tokens % 1024 === 0 && tokens % 1000 !== 0 ? `${number.format(tokens / 1024)}k` : formatTokens(tokens));

export function formatBytes(bytes: number): string {
  const units = ["bytes", "KB", "MB", "GB", "TB"];
  const step = bytes < 1000 ? 0 : Math.min(units.length - 1, Math.floor(Math.log10(bytes) / 3));
  return `${oneDecimal.format(bytes / 1000 ** step)} ${units[step]}`;
}

/** The hour today, the date otherwise. */
export function formatWhen(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toDateString() === now.toDateString() ? `${strings.time.today}, ${clock.format(date)}` : day.format(date);
}

export function formatFull(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : full.format(date);
}

export const formatWait = (seconds: number): string => (seconds < 90 ? strings.time.seconds(Math.ceil(seconds)) : strings.time.minutes(Math.ceil(seconds / 60)));
