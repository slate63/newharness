import { type AccountTransport, accountHosts, serviceAddress } from "@newharness/protocol";
import { hostAndPort, portOf } from "../connectors/config.ts";
import type { ServiceEntry } from "../connectors/services.ts";
import { UserError } from "../errors.ts";
import { checkAccount, isFingerprint, needsPassword } from "./account-rules.ts";
import type { AccountDefinition } from "./account-server.ts";
import type { Granted } from "./nextcloud.ts";

const invalid = (text: string) => new UserError("invalid", text);
/** A mail server as people write it: its name, with a port or without. */
function mailServer(typed: string, port: number, title: string): string {
  const entry = hostAndPort(typed)[1] === undefined ? `${typed}:${port}` : typed;
  const [host, number = 0] = hostAndPort(entry);
  if (!/^[a-z0-9_.-]+$/i.test(host) || number < 1 || number > 65_535) throw invalid(`${title} is not valid. Use its name, with the port if it is another than usual, like imap.example.com:993.`);
  return `${host.toLowerCase()}:${number}`;
}
function place(typed: string, title: string): { url: string } {
  const url = serviceAddress("https://{host}/", typed);
  if (!url) throw invalid(`${title} is not valid. Use something like https://cloud.example.com/caldav/ada.`);
  return { url: url.href };
}
/** A calendar link as providers give it. Some begin with webcal, which means the same. */
function readCalendarLink(typed: string, { name, account }: ServiceEntry): URL {
  const url = URL.parse(typed.replace(/^webcals?:\/\//i, "https://"));
  if (url?.protocol !== "https:" || url.username || url.password) throw invalid("The address of the calendar has to start with https://.");
  if (account?.linkHosts && !account.linkHosts.includes(`${url.hostname}:${portOf(url)}`)) throw invalid(`That is not the address of a calendar at ${name}.`);
  return url;
}

/** The account that a person described, all of it from the list but for what the list asks for. No value is ever quoted. */
export function accountFrom(entry: ServiceEntry, way: ServiceEntry["ways"][number], given: Record<string, string>, nextcloud?: { base: URL } & Granted): AccountDefinition {
  const { id, account: preset } = entry;
  if (Object.keys(given).some((name) => name !== "certificate" && !way.wanted.some((each) => each.name === name))) throw invalid("A value was given that this way of connecting does not use.");
  const titles = new Map(way.wanted.map(({ name, title }) => [name, title]));
  const value = (name: string): string => {
    const text = (given[name] ?? "").trim() || (way.wanted.find((each) => each.name === name)?.initial ?? "");
    if (/[\p{Cc}\u2028\u2029]/u.test(text)) throw invalid(`${titles.get(name) ?? "A value"} is not valid. It cannot contain a line break.`);
    return text;
  };
  for (const { name, title, required } of way.wanted) if (required && !value(name)) throw invalid(`${title} is missing.`);

  const user = nextcloud?.user ?? value("user");
  // Pages show app passwords in groups with spaces between them. There are none in the password itself.
  const password = nextcloud?.password ?? (preset ? value("password").replace(/\s+/g, "") : value("password"));
  // A colon ends the name in the sign-in of a calendar or file server.
  if (/[\s:]/.test(user) || user.length > 300) throw invalid("The user name is not valid. It cannot contain a space or a colon.");

  const typedSmtp = value("smtp"), typedImap = value("imap"), security = value("smtp_security");
  if (security && security !== "tls" && security !== "starttls") throw invalid("The encryption for sending has to be tls or starttls.");
  if (typedSmtp && !typedImap) throw invalid("To send mail, the server for incoming mail is needed too.");
  const smtpSecurity = preset?.smtpSecurity ?? ((security || (hostAndPort(typedSmtp)[1] === 587 ? "starttls" : "tls")) as "tls" | "starttls");
  const imap = preset?.imap ?? (typedImap ? mailServer(typedImap, 993, "The server for incoming mail") : undefined);
  const smtp = preset?.smtp ?? (typedSmtp ? mailServer(typedSmtp, smtpSecurity === "tls" ? 465 : 587, "The server for outgoing mail") : null);
  const from = value("from") || user;
  if (imap && !/^[^\s@<>,;:"\\]+@[^\s@<>,;:"\\]+$/.test(from)) throw invalid("Your mail address is missing or not valid. Use something like ada@example.com.");

  const link = value("calendar_link") ? readCalendarLink(value("calendar_link"), entry) : undefined;
  const own = (part: "calendar" | "contacts" | "files", title: string, path: string) => {
    if (nextcloud) return { url: new URL(`remote.php/dav/${path}/${encodeURIComponent(nextcloud.user)}/`, nextcloud.base).href };
    const fixed = preset?.[part];
    return fixed ? { url: fixed } : value(part) ? place(value(part), title) : null;
  };
  const calendar = own("calendar", "The address of the calendars", "calendars");
  if (calendar && link) throw invalid("Give the address of the calendars or a calendar link, not both.");
  const transport: AccountTransport = {
    type: "account", provider: id, user,
    mail: imap ? { imap, smtp, smtpSecurity, from, ...(preset?.user === "before-at" && { user: user.split("@")[0] as string }) } : null,
    calendar: link ? { url: `${link.origin}/`, link: true } : calendar, contacts: own("contacts", "The address of the contacts", "addressbooks/users"), files: own("files", "The address of the files", "files"),
    certificate: value("certificate") || null,
  };
  if (transport.certificate !== null && !isFingerprint(transport.certificate)) throw invalid("That is not the SHA-256 of a certificate.");
  checkAccount(transport);
  if (needsPassword(transport) && !user) throw invalid("The user name is missing.");
  if (needsPassword(transport) && !password) throw invalid("The password is missing.");
  return { transport, password: needsPassword(transport) ? password : "", hosts: [...accountHosts(transport), ...furtherHosts(entry, transport)], ...(link && { calendarLink: link.href }) };
}
/** Where a provider keeps the calendars and address books of one person, which only its server can tell. */
export const furtherHosts = ({ account }: ServiceEntry, { calendar, contacts, files }: AccountTransport): string[] => ((calendar && !calendar.link) || contacts || files ? account?.hosts ?? [] : []);
