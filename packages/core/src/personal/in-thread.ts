import { join } from "node:path";
import { apart, type Outcome } from "../apart.ts";
import { UserError } from "../errors.ts";
import type { CalendarRange, ReadCalendar } from "./read-calendar.ts";
import type { ContactSearch, ReadContacts } from "./read-contacts.ts";

/** What each kind of text becomes, and what its reader has to know. */
export type Parsed = { calendar: ReadCalendar; contacts: ReadContacts };
type How = { calendar: CalendarRange; contacts: ContactSearch };
export type ParseKind = keyof Parsed;
export type ParseInput<Kind extends ParseKind> = { kind: Kind; text: string; how: How[Kind] };

const read = apart<ParseInput<ParseKind>, { result: Parsed[ParseKind] | null }>(join(import.meta.dirname, "parse-worker.ts"), { megabytes: 512, longestMs: 5000 });
const names: Record<ParseKind, string> = { calendar: "calendar", contacts: "address book" };

/**
 * Reads the answer of a calendar or contacts server, or one such file, where it can do no harm: apart from this server, and ended after five
 * seconds. The text may be the whole answer to a REPORT, so nobody has to take that apart before.
 */
export async function inThread<Kind extends ParseKind>(kind: Kind, text: string, how: How[Kind]): Promise<Parsed[Kind]> {
  const outcome = await read({ kind, text, how }) as Outcome<{ result: Parsed[Kind] | null }>;
  if (outcome.ended === "answered" && outcome.result.result) return outcome.result.result;
  throw new UserError("unavailable", outcome.ended === "answered" ? `What the server sent is no ${names[kind]} that can be read.` : `The ${names[kind]} took too long to read, so it was left out.`);
}
