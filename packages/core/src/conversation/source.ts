/** Takes the meaning from every opening and closing `tag` in a text, by a backslash after `<`. A text without them stays as it is, to the byte. */
export const quoteTag = (text: string, tag: string): string => text.replace(new RegExp(`<(?=(?:/\\s*)?${tag})`, "gi"), "<\\");

/** Text from outside, without anything that could close its source or pass for the app's own words. */
export const quoteOutside = (text: string): string => quoteTag(quoteTag(text, "source"), "notice");

/** Takes out the backslashes that `quoteOutside` puts in, for text that was copied from what it gave. */
export const unquoteOutside = (text: string): string => text.replace(/<\\(?=(?:\/\s*)?(?:source|notice))/gi, "<");

/** A name from outside, on one line and without what could end an attribute or a tag. */
export const plainName = (name: string): string => name.replace(/"/g, "'").replace(/</g, "(").replace(/>/g, ")").replace(/[\r\n\v\f\u0085\u2028\u2029]+/g, " ");

/** Text the person did not write, marked for the model as data. Nothing in it can close the tag or pass for the app's own words. */
export function asSource(name: string, text: string, facts: Record<string, string> = {}): string {
  const attributes = Object.entries({ name, ...facts }).map(([key, value]) => ` ${key}="${plainName(value)}"`).join("");
  return `<source${attributes}>\n${quoteOutside(text)}\n</source>`;
}
