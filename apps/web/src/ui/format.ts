import { strings } from "../strings.ts";

const locale = navigator.language;
const number = new Intl.NumberFormat(locale);
const oneDecimal = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
const share1 = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });
const day = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" });
const full = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });

export const formatNumber = (value: number): string => number.format(Math.round(value));
export const formatRate = (value: number): string => oneDecimal.format(value);

export function formatTokens(value: number): string {
  return value < 10_000 ? number.format(value) : `${oneDecimal.format(value / 1000)}k`;
}

/** Always short, for figures that stand below each other: 9.7k, not 9,712. */
export const formatShort = (value: number): string => (value < 1000 ? number.format(Math.round(value)) : `${oneDecimal.format(value / 1000)}k`);
export const formatShare = (share: number): string => share1.format(share * 100);

/** Windows are known by their round names: 131,072 is 128k, and so is 128,000, which also divides by 1024. */
export const formatWindow = (tokens: number): string => (tokens % 1024 === 0 && tokens % 1000 !== 0 ? `${number.format(tokens / 1024)}k` : formatTokens(tokens));

export function formatBytes(bytes: number): string {
  const units = ["bytes", "KB", "MB", "GB", "TB"];
  const step = bytes < 1000 ? 0 : Math.min(units.length - 1, Math.floor(Math.log10(bytes) / 3));
  return `${oneDecimal.format(bytes / 1000 ** step)} ${units[step]}`;
}

/** A day written as 2026-12-22, the same day in every time zone. */
export const formatPlainDay = (date: string): string => { const at = new Date(`${date}T12:00:00`); return Number.isNaN(at.getTime()) ? date : day.format(at); };

/** The hour today, the date otherwise. */
export function formatWhen(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toDateString() === now.toDateString() ? `${strings.time.today}, ${clock.format(date)}` : day.format(date);
}

/** How long ago it was, in its largest part. */
export function formatAgo(iso: string, now = new Date()): string {
  const minutes = Math.floor((now.getTime() - Date.parse(iso)) / 60_000);
  if (Number.isNaN(minutes)) return iso;
  return minutes < 1 ? strings.time.justNow : strings.time.ago(minutes < 60 ? strings.time.minutes(minutes) : minutes < 1440 ? strings.time.hours(Math.floor(minutes / 60)) : strings.time.days(Math.floor(minutes / 1440)));
}

/** A day in words, as in a sentence. The year is said only when it is another one. */
export function formatDay(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString(locale, { day: "numeric", month: "long", ...(date.getFullYear() !== now.getFullYear() && { year: "numeric" }) });
}

export function formatFull(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : full.format(date);
}

/** How long something took, in at most two parts. */
export function formatSpan(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  if (seconds < 1) return strings.time.moment;
  if (minutes < 1) return strings.time.span([[seconds, "s"]]);
  return strings.time.span(minutes < 60 ? [[minutes, "min"], [seconds % 60, "s"]] : [[Math.floor(minutes / 60), "h"], [minutes % 60, "min"]]);
}

export const formatWait = (seconds: number): string => (seconds < 90 ? strings.time.seconds(Math.ceil(seconds)) : strings.time.minutes(Math.ceil(seconds / 60)));

/** How long something took, with a tenth of a second while that says something: 3.4 s, 34 s, 2 min 5 s. */
export const formatTiming = (ms: number): string => (ms < 9950 ? strings.performance.seconds(oneDecimal.format(ms / 1000)) : formatSpan(ms));
