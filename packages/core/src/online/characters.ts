/**
 * Characters that show nothing or turn text around: format and private characters, line and paragraph separators,
 * fillers, and selectors of variants, whose rows can spell out a message nobody sees.
 */
const hidden = /[\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Default_Ignorable_Code_Point}]/gu;

/** The text without the characters a person cannot see, which could tell the model something. */
export const withoutHidden = (text: string): string => text.replace(hidden, "");

/** Also without control characters, apart from line ends and tabs. */
export const readable = (text: string): string => withoutHidden(text).replace(/\r\n?/g, "\n").replace(/(?![\n\t])\p{Cc}/gu, "");

/** At most so many characters, without half a character at the end. */
export function firstOf(text: string, length: number): string {
  if (text.length <= length) return text;
  return text.slice(0, /[\ud800-\udbff]/.test(text.charAt(length - 1)) ? length - 1 : length);
}
/** The last ones of it, at most so many, without half a character at the beginning. */
export function lastOf(text: string, length: number): string {
  if (text.length <= length) return text;
  const from = text.length - length;
  return text.slice(/[\udc00-\udfff]/.test(text.charAt(from)) ? from + 1 : from);
}

/** The same with every text in it as the database can read it in JSON, which takes neither the zero character nor half a character. */
export function storable<T>(value: T): T {
  if (typeof value === "string") return value.toWellFormed().replaceAll("\0", "\uFFFD") as T;
  if (Array.isArray(value)) return value.map((each) => storable<unknown>(each)) as T;
  return typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value).map(([name, its]) => [name, storable<unknown>(its)])) as T : value;
}
