import { type Service, serverSlug, serviceAddress } from "@newharness/protocol";
import { strings } from "../strings.ts";
import { signsInThere, wantedOf } from "./account.ts";

const words = strings.services;
/** Pure work on the list of services. */

export type Way = Service["ways"][number]["way"];
const categories = Object.keys(words.categories) as Service["category"][];

/** Every word has to be in its name, in what it does or in the name of its group. */
export function matches({ name, summary, category }: Service, query: string): boolean {
  const text = `${name} ${summary} ${words.categories[category]}`.toLowerCase();
  return query.toLowerCase().split(/\s+/).every((word) => text.includes(word));
}

export const groupsOf = (list: Service[]): { category: Service["category"]; list: Service[] }[] =>
  categories.map((category) => ({ category, list: list.filter((each) => each.category === category) })).filter((group) => group.list.length > 0);

/** What a person needs for it, in a few words. An account does not always take an app password. */
export function needOf(service: Service): string {
  const way = service.ways[0]?.way;
  if (way !== "app-password") return way ? words.needs[way] : "";
  return signsInThere(service) ? words.needs.register : wantedOf(service).some(({ name }) => name === "password") ? words.needs[way] : words.account.needsLink;
}

/** Every host that is contacted, exactly as the server reads what was typed. Null while the address is missing or no address. */
export function contacted({ address, asksAddress, hosts }: Service, typed: string): string[] | null {
  if (!asksAddress) return hosts;
  const host = typed.trim() ? serviceAddress(address, typed)?.host : undefined;
  return host === undefined ? null : hosts.map((each) => (each === "{host}" ? host : each));
}

/** The name, or the same with the next number that none of the taken ones has. */
export function freeName(name: string, taken: readonly string[]): string {
  const used = new Set(taken.map(serverSlug));
  const [, base = name, last = "1"] = /^(.*?)(?: (\d{1,3}))?$/.exec(name) ?? [];
  let free = name;
  for (let number = Number(last) + 1; used.has(serverSlug(free)); number++) free = `${base.slice(0, 59 - String(number).length).trimEnd()} ${number}`;
  return free;
}
