import { firstOf, readable } from "./characters.ts";
import { decode } from "./charset.ts";
import type { Cleaned, MailInput, PageInput } from "./clean-page.ts";
import { readHtml, readMail } from "./html.ts";
import { readMarkdown } from "./markdown.ts";

const mostCharacters = 400_000, longestLine = 1000, longestTitle = 300;
const goesOn = (what: "page" | "mail") => `\n[The ${what} goes on. Only the first 400,000 characters were kept.]`;

/** Breaks a line at a space where it can, and never inside the address of a link or a character. */
function broken(line: string): string {
  if (line.length <= longestLine) return line;
  const lines: string[] = [];
  let at = 0;
  while (line.length - at > longestLine) {
    const space = line.lastIndexOf(" ", at + longestLine);
    let end = space > at + longestLine / 2 ? space : at + longestLine;
    if (end !== space) {
      const address = line.lastIndexOf("](/web/", end);
      if (address > at + longestLine / 2 && line.indexOf(")", address) >= end) end = address;
      else if (/[\ud800-\udbff]/.test(line.charAt(end - 1))) end--;
    }
    lines.push(line.slice(at, end));
    at = end === space ? end + 1 : end;
  }
  lines.push(line.slice(at));
  return lines.join("\n");
}

function finished(text: string, what: "page" | "mail"): string {
  const lines = readable(text).split("\n").map((line) => line.trimEnd());
  while (lines[0] === "") lines.shift();
  while (lines.at(-1) === "") lines.pop();
  // Broken into lines, a text only grows, so nothing beyond the limit is needed.
  const kept = firstOf(lines.join("\n"), mostCharacters + 1).split("\n").map(broken).join("\n");
  return kept.length <= mostCharacters ? kept : firstOf(kept, mostCharacters - goesOn(what).length) + goesOn(what);
}

function read({ bytes, kind, charset, address, number }: PageInput): Cleaned {
  const raw = decode(bytes, charset, kind === "html");
  const page = kind === "html" ? readHtml(raw, address, number) : { ok: true as const, date: null, ...(kind === "markdown" ? readMarkdown(readable(raw), address, number) : { title: "", text: raw, links: [] }) };
  if (!page.ok) return page;
  const title = firstOf(readable(page.title).replace(/\s+/g, " ").trim(), longestTitle);
  return { ok: true, title: title || new URL(address).hostname.replace(/^www\./, ""), date: page.date, text: finished(page.text, "page"), links: page.links };
}

function readWholeMail({ html, hidden }: MailInput): Cleaned {
  const mail = readMail(html, hidden === "mark");
  return mail.ok ? { ok: true, title: "", date: null, text: finished(mail.text, "mail"), links: [] } : mail;
}

process.on("message", (message) => { const input = message as PageInput | MailInput; process.send?.(input.kind === "mail" ? readWholeMail(input) : read(input)); });
