import { type AccountPart, type Connector, type Service, serviceAddress } from "@newharness/protocol";
import { strings } from "../strings.ts";

const words = strings.services;
/** Pure work on accounts: what the server will make of the fields of the page. */

type Values = Record<string, string>;
export const wantedOf = (service: Service): Service["ways"][number]["wanted"] => service.ways[0]?.wanted ?? [];
/** The person agrees on a page of their own server, which then gives a password. */
export const signsInThere = (service: Service): boolean => wantedOf(service).some(({ name }) => name === "waitId");
/** The provider has no servers in the list, so the person names them. */
export const namesServers = (service: Service): boolean => service.hosts.length === 0;

const placeOf = (url: URL): string => `${url.hostname}:${url.port || (url.protocol === "https:" ? 443 : 80)}`;
const mailPlace = (typed: string, port: number): string[] => (/^[a-z0-9_.-]+(:\d{1,5})?$/i.test(typed) ? [`${typed.toLowerCase()}${typed.includes(":") ? "" : `:${port}`}`] : []);

/** Every server the account will reach, with its port, and those of them that are reached without encryption. What is no address yet is left out. */
export function placesOf(service: Service, address: string, values: Values): { hosts: string[]; open: string[] } {
  if (!service.asksAddress && !namesServers(service)) return { hosts: service.hosts, open: [] };
  const value = (name: string): string => (values[name] ?? "").trim();
  const urls = service.asksAddress
    ? [address.trim() ? serviceAddress(service.address, address) : undefined]
    : ["calendar", "contacts", "files"].map((name) => (value(name) ? serviceAddress("https://{host}/", value(name)) : undefined));
  const link = value("calendar_link").replace(/^webcals?:\/\//i, "https://");
  const known = [...urls, /^https:/i.test(link) && URL.canParse(link) ? new URL(link) : undefined].filter((url) => url !== undefined);
  const mail = [...mailPlace(value("imap"), 993), ...mailPlace(value("smtp"), value("smtp_security") === "starttls" ? 587 : 465)];
  return { hosts: [...new Set([...mail, ...known.map(placeOf)])], open: [...new Set(known.filter((url) => url.protocol === "http:").map(placeOf))] };
}

/** Why it cannot be connected yet, or null. Whether what was typed is right is for the server to say. */
export function missingFrom(service: Service, values: Values): string | null {
  const wanted = wantedOf(service);
  const has = (name: string): boolean => Boolean((values[name] ?? "").trim());
  const missing = (name: string): string => words.missing(wanted.find((each) => each.name === name)?.title ?? name);
  const required = wanted.find((each) => each.required && each.name !== "waitId" && !has(each.name));
  if (required) return words.missing(required.title);
  if (!namesServers(service)) return null;
  if (has("smtp") && !has("imap")) return words.account.needsIncoming;
  if (has("calendar") && has("calendar_link")) return words.account.notBoth;
  if (!["imap", "calendar", "contacts", "files"].some(has)) return has("calendar_link") ? null : words.account.noServer;
  if (!has("user")) return missing("user");
  if (!has("password")) return missing("password");
  return has("imap") && !(has("from") ? values.from : values.user)?.includes("@") ? words.account.needsAddress : null;
}

/** Whether less was connected than the person wanted. Mail that can be read and not sent counts as working. */
export function isPartial(service: Service, values: Values, { transport }: Pick<Connector, "transport">, parts: AccountPart[]): boolean {
  const wantsToSend = !namesServers(service) || Boolean(values.smtp?.trim());
  return parts.some(({ works }) => !works) || (transport.type === "account" && transport.mail !== null && transport.mail.smtp === null && wantsToSend);
}

/** The SHA-256 of a certificate, four pairs at a time, so that two of them can be compared by eye. */
export const inGroups = (sha256: string): string[] => (sha256.replace(/[^0-9a-f]/gi, "").toUpperCase().match(/.{1,8}/g) ?? []).map((group) => (group.match(/../g) ?? []).join(":"));
