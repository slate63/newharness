import { fold } from "../storage/words.ts";
import { linesOf, parameterOf, readLine } from "./content-lines.ts";
import { objectsIn } from "./dav-answer.ts";

export type Contact = {
  /** Never empty: without a name it is the company, the first address or the first number. */ name: string;
  company: string;
  /** Each with what it is for, such as `ada@example.com (work)`. */ mails: string[]; phones: string[];
  /** As `1985-12-10`, or in the words of the card. */ birthday: string;
};
export type ContactSearch = { /** Every word of it has to stand in the names, addresses or company. */ search: string };
export type ReadContacts = {
  /** The first ones by name. */ contacts: Contact[];
  /** There are others that are not in `contacts`. */ more: boolean;
  /** So many could not be read. */ unread: number;
};

export const mostContacts = 20;
const most = { text: 300, /** Addresses or numbers of one person. */ each: 20 };

/** Letters that stay as they are when accents are taken away. */
const plain: Record<string, string> = { ß: "ss", æ: "ae", œ: "oe", ø: "o", ł: "l", đ: "d", ð: "d", þ: "th", ı: "i" };
const simple = (text: string) => fold(text).replace(/[ßæœøłđðþı]/g, (letter) => plain[letter] ?? letter);
const umlauts: Record<string, string> = { ä: "ae", ö: "oe", ü: "ue" };
/** A text as people type it: Müller is written Muller or Mueller. */
const spellings = (text: string): string[] => [...new Set([simple(text), simple(text.normalize("NFC").toLowerCase().replace(/[äöü]/g, (letter) => umlauts[letter] ?? letter))])];
/** The words to look for, each in its spellings. */
export const wantedWords = (search: string): string[][] => search.split(/[\s,;]+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).map(spellings);

const quoted = /;(?:ENCODING=)?"?QUOTED-PRINTABLE\b/i;
/** Older programs write a long value on several lines that end with `=`. The next one begins with no space, or with one that belongs to the text. */
function joined(text: string): string {
  const lines: string[] = [];
  let isQuoted = false, goesOn = false;
  for (const line of text.split(/\r\n|\r|\n/)) {
    if (goesOn) lines.push(`${(lines.pop() as string).slice(0, -1)}${line}`);
    else { lines.push(line); isQuoted = quoted.test(/^[^:]*/.exec(line)?.[0] ?? ""); }
    goesOn = isQuoted && line.endsWith("=");
  }
  return lines.join("\n");
}
function decoded(value: string, parameters: string): string {
  if (!quoted.test(parameters)) return value;
  let decoder = new TextDecoder();
  try { decoder = new TextDecoder(parameterOf(parameters, "CHARSET")); } catch { /* Nobody knows that one, so it is taken for UTF-8. */ }
  return value.replace(/(?:=[0-9a-f]{2})+/gi, (run) => decoder.decode(Buffer.from(run.replaceAll("=", ""), "hex")));
}
function clean(text: string): string {
  const whole = text.replace(/\\(.)/gsu, (_, character: string) => (/n/i.test(character) ? " " : character)).replace(/\s+/g, " ").trim();
  return whole.length > most.text ? `${whole.slice(0, most.text).replace(/[\ud800-\udbff]$/, "")}…` : whole;
}

const uses = /\b(?:home|work|cell|fax)\b/gi;
/** A value with what it is for. */
function withUse(value: string, parameters: string): string {
  const found = [...new Set((parameters.match(uses) ?? []).map((use) => use.toLowerCase()))];
  return found.length ? `${value} (${found.join(", ")})` : value;
}
function birthdayFrom(value: string, parameters: string): string {
  const [, year = "", month, date] = /^(\d{4}|--)-?(\d\d)-?(\d\d)(?:T.*)?$/i.exec(value) ?? [];
  if (!month || !date) return value;
  // Apple cannot leave a year out, so it writes one and says which one does not count.
  return year === "--" || parameterOf(parameters, "X-APPLE-OMIT-YEAR") === year ? `${month}-${date} (month-day, no year)` : `${year}-${month}-${date}`;
}

/** The lines of each card in a text. */
function cardsIn(text: string): string[][] {
  const cards: string[][] = [];
  let isOpen = false;
  for (const line of linesOf(joined(text))) {
    if (/^BEGIN:VCARD\s*$/i.test(line)) { cards.push([]); isOpen = true; }
    else if (/^END:VCARD\s*$/i.test(line)) isOpen = false;
    else if (isOpen) cards.at(-1)?.push(line);
  }
  return cards;
}
/** One card, and the texts it can be found by. Nothing for a group, which is no person. */
function readCard(lines: readonly string[]): { contact: Contact; texts: string[] } | null {
  const names: string[] = [], others: string[] = [], companies: string[] = [], addresses: string[] = [], mails: string[] = [], phones: string[] = [];
  let birthday = "";
  for (const line of lines) {
    const { name: written, parameters, value } = readLine(line);
    // The value is taken apart first, because a semicolon that belongs to the text can be hidden in it.
    const parts = () => [...value.matchAll(/((?:\\.|[^;])*)(?:;|$)/gsu)].map(([, part = ""]) => clean(decoded(part, parameters)));
    const whole = () => clean(decoded(value, parameters));
    // Apple puts a group in front, as in `item1.EMAIL`.
    const name = written.replace(/^.*\./, "");
    if (name === "FN") names.push(whole());
    else if (name === "N") { const [family, given, further] = parts(); others.push([given, further, family].filter(Boolean).join(" ")); }
    else if (name === "NICKNAME") others.push(whole());
    else if (name === "ORG") companies.push(parts().filter(Boolean).join(", "));
    else if (name === "EMAIL") { const mail = whole().replace(/^mailto:/i, ""); if (mail) { addresses.push(mail); mails.push(withUse(mail, parameters)); } }
    else if (name === "TEL") { const phone = whole().replace(/^tel:/i, "").replace(/;ext=/i, " ext. "); if (phone) phones.push(withUse(phone, parameters)); }
    else if (name === "BDAY") birthday ||= birthdayFrom(whole(), parameters);
    else if ((name === "KIND" || name === "X-ADDRESSBOOKSERVER-KIND") && /^\s*group\s*$/i.test(value)) return null;
  }
  const company = companies.find(Boolean) ?? "";
  const name = [...names, ...others, company, ...addresses, ...phones].find(Boolean) ?? "(no name)";
  return { contact: { name, company, mails: mails.slice(0, most.each), phones: phones.slice(0, most.each), birthday }, texts: [...names, ...others, ...companies, ...addresses] };
}

export const byName = (one: Contact, other: Contact): number => one.name.localeCompare(other.name);

export function readContacts(text: string, { search }: ContactSearch): ReadContacts {
  const words = wantedWords(search);
  const found: Contact[] = [];
  let unread = 0;
  for (const { data } of objectsIn(text)) {
    const cards = cardsIn(data);
    if (!cards.length) unread++;
    for (const lines of cards) {
      const card = readCard(lines);
      if (!card) continue;
      const written = spellings(card.texts.join("\n"));
      if (words.every((word) => word.some((spelling) => written.some((each) => each.includes(spelling))))) found.push(card.contact);
    }
  }
  const sorted = found.sort(byName);
  return { contacts: sorted.slice(0, mostContacts), more: sorted.length > mostContacts, unread };
}
