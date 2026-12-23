/** Runs in a process of its own with little time and memory, because calendars and contacts come from anywhere. */
import type { ParseInput, Parsed, ParseKind } from "./in-thread.ts";
import { readCalendar } from "./read-calendar.ts";
import { readContacts } from "./read-contacts.ts";

const readers: { [Kind in ParseKind]: (text: string, how: ParseInput<Kind>["how"]) => Parsed[Kind] } = { calendar: readCalendar, contacts: readContacts };

const read = <Kind extends ParseKind>({ kind, text, how }: ParseInput<Kind>): Parsed[Kind] => readers[kind](text, how);

process.on("message", (input) => {
  let result: Parsed[ParseKind] | null = null;
  // The reason is not passed on: it can hold words of the text.
  try { result = read(input as ParseInput<ParseKind>); } catch { /* answered with nothing */ }
  process.send?.({ result });
});
