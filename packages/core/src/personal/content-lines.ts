/** The lines that calendars (RFC 5545) and contacts (RFC 6350) are written in. */

/** The whole lines of a text. A long line is written as several, where each further one begins with a space or a tab. */
export function linesOf(text: string): string[] {
  const lines: string[] = [];
  // A single carriage return ends a line for some programs, so it does here: what is written back then holds the same lines for everybody.
  for (const line of text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/)) {
    if (/^[ \t]/.test(line) && lines.length) lines.push(`${lines.pop() as string}${line.slice(1)}`);
    else if (line !== "") lines.push(line);
  }
  return lines;
}

export type ContentLine = { /** In capitals. */ name: string; /** As written, each with its semicolon in front. */ parameters: string; value: string };
/** The value begins at the first colon that stands in no quotes. */
export function readLine(line: string): ContentLine {
  const [, name = "", parameters = "", value = ""] = /^([^:;]*)((?:;(?:"[^"]*"|[^":])*)?):?(.*)$/su.exec(line) ?? [];
  return { name: name.trim().toUpperCase(), parameters, value };
}
/** One parameter without its quotes. */
export function parameterOf(parameters: string, name: string): string | undefined {
  const found = new RegExp(`;${name}=("[^"]*"|[^;]*)`, "i").exec(parameters)?.[1];
  return found?.replace(/^"|"$/g, "");
}

/** A text as a value. Whatever breaks a line is written as `\n`, so no text can begin a line of its own. */
export const asValue = (text: string): string =>
  text.replace(/\r\n|[\r\v\f\u0085\u2028\u2029]/g, "\n").replace(/(?![\n\t])\p{Cc}/gu, "").replace(/[\\;,]/g, (character) => `\\${character}`).replaceAll("\n", "\\n");

const longest = 75;
/** Lines as they are sent: none longer than 75 bytes, and no character cut in two. */
export function writeLines(lines: readonly string[]): string {
  return lines.map((line) => {
    if (Buffer.byteLength(line) <= longest) return `${line}\r\n`;
    let written = "", bytes = 0;
    for (const character of line) {
      const size = Buffer.byteLength(character);
      if (bytes + size > longest) { written += "\r\n "; bytes = 1; }
      written += character;
      bytes += size;
    }
    return `${written}\r\n`;
  }).join("");
}
