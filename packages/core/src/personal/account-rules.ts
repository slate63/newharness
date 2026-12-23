import { type AccountTransport, accountHosts } from "@newharness/protocol";
import { isPrivateHost } from "../address/reach.ts";
import { hostAndPort } from "../connectors/config.ts";
import { UserError } from "../errors.ts";

/** Whether a host means something only at home. It is read as an address first, because a number like `134744072` looks like a name and is a public address. */
export function isAtHome(host: string): boolean {
  const url = URL.parse(`https://${host.includes(":") && !host.startsWith("[") ? `[${host}]` : host}`);
  return url !== null && isPrivateHost(url.hostname);
}

const isPort = (port: number | undefined) => port !== undefined && port > 0 && port < 65_536;
const fingerprint = /^(?:[0-9a-f]{2}:?){31}[0-9a-f]{2}$/i;

/** Refuses an account that would show its password to the network, or trust a certificate that nobody vouches for outside the home network. */
export function checkAccount({ mail, calendar, contacts, files, certificate }: AccountTransport): void {
  const places = [calendar, contacts, files].flatMap((each) => (each ? [each.url] : []));
  if (!mail && !places.length) throw new UserError("invalid", "This account has no server.");
  for (const text of places) {
    const url = URL.parse(text);
    // The address is shown and can be exported. What signs in does not belong there.
    if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) throw new UserError("invalid", "That address is not valid. Use something like https://cloud.example.com, without a name or password in it.");
    if (url.protocol === "http:" && !isAtHome(url.hostname)) throw new UserError("refused", `${url.hostname} is not in your home network, so the password is not sent there without encryption. Use an address that starts with https://.`);
  }
  for (const entry of [mail?.imap, mail?.smtp]) if (entry && !isPort(hostAndPort(entry)[1])) throw new UserError("invalid", "A mail server needs its name and port, like imap.example.com:993.");
  if (calendar?.link) {
    const url = new URL(calendar.url);
    if (url.protocol !== "https:" || url.href !== `${url.origin}/`) throw new UserError("invalid", "The address of a calendar link is a secret. Only its server is saved here, and it has to start with https://.");
  }
  if (certificate === null) return;
  if (!accountHosts({ mail, calendar, contacts, files } as AccountTransport).some((entry) => isAtHome(hostAndPort(entry)[0]))) throw new UserError("refused", "A certificate that nobody vouches for is accepted only from a server in your home network.");
}
/** A calendar that is only a link has no sign-in. An account with nothing else needs no password. */
export const needsPassword = ({ mail, calendar, contacts, files }: AccountTransport): boolean => Boolean(mail ?? contacts ?? files) || (calendar !== null && !calendar.link);
/** The secret address has to lie at the server that was agreed to. */
export function checkLink({ calendar }: AccountTransport, address: string): void {
  if (!calendar?.link || URL.parse(address)?.origin !== new URL(calendar.url).origin) throw new UserError("invalid", "The address of this calendar belongs to another server. Remove the account and add it again.");
}
/** A certificate as it is saved. Before that, an empty one asks a server at home to show its own. */
export const isFingerprint = (certificate: string): boolean => fingerprint.test(certificate);

/** Further hosts of an account have a port too: the password goes to exactly those places. */
export function checkFurtherHosts(hosts: readonly string[]): void {
  const wrong = hosts.find((entry) => !/^(?:\*\.)?[^\s/*]+:\d{1,5}$/.test(entry) || !isPort(hostAndPort(entry)[1]));
  if (wrong !== undefined) throw new UserError("invalid", "A server of an account needs its name and port, like imap.example.com:993.");
}
