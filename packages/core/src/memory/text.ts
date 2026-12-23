// The text of a memory, wherever it comes from.

export const longestMemory = 500;

/** Takes out what cannot be seen or turns the writing around. What counts as a space or a line end stays. */
export const visible = (text: string): string => text.replace(/(?![\t\n\v\f\r])[\p{Cc}\p{Cf}]/gu, "");
export const joined = (text: string): string => text.replace(/\s+/g, " ").trim();
export const clean = (text: string): string => joined(visible(text));
/** Two memories with the same one say the same. */
export const wording = (text: string): string => clean(text).toLowerCase();

export function isDay(day: string): boolean {
  const date = new Date(`${day}T12:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(day);
}
/** The time that stands for a day: its noon, or now while that is still to come. Nothing for a day that is in no calendar or has begun nowhere on earth. */
export function timeOf(day: string, now = Date.now()): string | null {
  if (!isDay(day) || Date.parse(`${day}T00:00:00Z`) > now + 14 * 3600_000) return null;
  return new Date(Math.min(Date.parse(`${day}T12:00:00Z`), now)).toISOString();
}
