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
