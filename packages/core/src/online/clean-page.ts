import { join } from "node:path";
import { apart } from "../apart.ts";
import { UserError } from "../errors.ts";

export type PageInput = { bytes: Uint8Array; kind: "html" | "markdown" | "text"; charset: string | null; address: string; number: number };
/** `drop` leaves hidden parts out. `mark` names them after the text, and shows every address in full. */
export type MailInput = { kind: "mail"; html: string; hidden: "drop" | "mark" };
export type Cleaned = { ok: true; title: string; date: string | null; text: string; links: string[] } | { ok: false; problem: string };

const read = apart<PageInput | MailInput, Cleaned>(join(import.meta.dirname, "page-worker.ts"), { megabytes: 256, longestMs: 10_000 });

/** The text of a page as Markdown, with hidden parts taken out and numbers in the place of addresses. A page is hostile until shown otherwise. */
export async function cleanPage(input: PageInput): Promise<Cleaned> {
  const outcome = await read(input);
  // The reason is not passed on: it can hold words of the page.
  return outcome.ended === "answered" ? outcome.result : { ok: false, problem: "This page could not be read." };
}

/** The text of a mail in HTML, whole and as Markdown. A link shows where it leads: "text (host)". */
export async function cleanMail(html: string, hidden: MailInput["hidden"]): Promise<string> {
  const outcome = await read({ kind: "mail", html, hidden });
  if (outcome.ended !== "answered") throw new UserError("invalid", "This mail could not be read here. Open it in your mail program.");
  if (!outcome.result.ok) throw new UserError("invalid", outcome.result.problem);
  return outcome.result.text;
}
