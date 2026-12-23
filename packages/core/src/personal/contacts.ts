import type { CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import { visible } from "../built-in/words.ts";
import { UserError } from "../errors.ts";
import type { AccountTool, AccountTalk, OpenAccount } from "./account-server.ts";
import { collectionsOf, report } from "./dav-objects.ts";
import { inThread } from "./in-thread.ts";
import { byName, type Contact, mostContacts, wantedWords } from "./read-contacts.ts";

const mostBooks = 50;
/** What others wrote, on one line, so that it cannot pass for a line of the list. */
const line = (text: string): string => visible(text.replace(/\s+/g, " ").trim());

/** The search is done here and not by the server, because one need not find Müller for Muller. Without this list of fields the pictures would come too. */
const fields = ["VERSION", "FN", "N", "NICKNAME", "ORG", "EMAIL", "TEL", "BDAY", "KIND", "X-ADDRESSBOOKSERVER-KIND"];
/** Whoever has one of these can be found. Some servers want at least one condition. */
const conditions = ["FN", "N", "NICKNAME", "ORG", "EMAIL"];
const query = `<a:addressbook-query xmlns:d="DAV:" xmlns:a="urn:ietf:params:xml:ns:carddav"><d:prop><d:getetag/><a:address-data>${fields.map((name) => `<a:prop name="${name}"/>`).join("")}</a:address-data></d:prop><a:filter test="anyof">${conditions.map((name) => `<a:prop-filter name="${name}"/>`).join("")}</a:filter></a:addressbook-query>`;

async function findContact({ text }: { text: string }, account: OpenAccount, { signal }: AccountTalk): Promise<CallToolResult> {
  if (!wantedWords(text).length) throw new UserError("invalid", "Say whom to look for.");
  const dav = account.dav("contacts");
  const books = await collectionsOf(dav, "contacts");
  if (!books.length) throw new UserError("unavailable", "This account has no address book.");
  if (books.length > mostBooks) throw new UserError("refused", `This account has more than ${mostBooks} address books, which is more than can be looked through.`);
  const found: { book: string; contact: Contact }[] = [], problems: string[] = [];
  let more = false, unread = 0;
  for (const book of books) {
    signal.throwIfAborted();
    // One address book that fails does not take the others along.
    try {
      const read = await inThread("contacts", await report(dav, book, query, "Contacts"), { search: text });
      found.push(...read.contacts.map((contact) => ({ book: book.name, contact })));
      more ||= read.more;
      unread += read.unread;
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error)) throw error;
      problems.push(`${line(book.name)} could not be read. ${error.message}`);
    }
  }
  if (problems.length === books.length) throw new UserError("unavailable", problems.join("\n"));
  const rows = found.sort((one, other) => byName(one.contact, other.contact)).slice(0, mostContacts).map(({ book, contact: { name, company, mails, phones, birthday } }) => [
    `- ${line(name)}`,
    ...(company ? [`  company: ${line(company)}`] : []), ...(mails.length ? [`  mail: ${line(mails.join(", "))}`] : []), ...(phones.length ? [`  phone: ${line(phones.join(", "))}`] : []),
    ...(birthday ? [`  birthday: ${line(birthday)}`] : []), ...(books.length > 1 ? [`  address book: ${line(book)}`] : []),
  ].join("\n"));
  const said = [
    ...(rows.length ? rows : ["No contact was found for that."]),
    ...(more || found.length > mostContacts ? [`There are more than ${mostContacts} matches. Ask for more of the name.`] : []),
    ...(unread ? [unread === 1 ? "One contact could not be read." : `${unread} contacts could not be read.`] : []), ...problems,
  ].join("\n");
  return { content: [{ type: "text", text: said }] };
}

export const contactTools: AccountTool[] = [{
  name: "find_contact", description: "Finds people in the user's contacts by name, address or company.", part: "contacts", looks: true, quiet: true, asksItself: false,
  parameters: z.object({ text: z.string().trim().min(1).max(200).describe("Name, mail address or company, or a part of it.") }), run: findContact,
}];
