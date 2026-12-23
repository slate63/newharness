/** Runs in a process of its own with little time and memory, because calendars and contacts come from anywhere. */
import type { ParseInput, Parsed, ParseKind } from "./in-thread.ts";
import { readCalendar } from "./read-calendar.ts";

const readers: { [Kind in ParseKind]: (text: string, how: ParseInput<Kind>["how"]) => Parsed[Kind] } = { calendar: readCalendar };

process.on("message", (input) => {
  const { kind, text, how } = input as ParseInput<ParseKind>;
  let result: Parsed[ParseKind] | null = null;
  // The reason is not passed on: it can hold words of the text.
  try { result = readers[kind](text, how); } catch { /* answered with nothing */ }
  process.send?.({ result });
});
