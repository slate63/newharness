import type { Params, SearchProvider, WebSettings } from "@newharness/protocol";
import { strings } from "../strings.ts";
import { formatNumber } from "../ui/format.ts";

export type WebLevel = keyof typeof strings.web.levels;
export type WebService = Exclude<SearchProvider, "none">;
/** The settings of the web as they stand in the fields. */
export type WebForm = {
  level: WebLevel; service: WebService | null; address: string; key: string; allowPrivate: boolean;
  country: string; language: string; perMonth: string; perDay: string; /** One site on each line. */ blocked: string;
};
type WebChange = Params<"web.saveSettings">;

const words = strings.web.problems;
const mostSites = 500, longestSite = 300;
export const takesKey = (service: WebService | null): boolean => service === "brave" || service === "tavily";

export function formOf({ pages, provider, address, country, language, searchesPerMonth, searchesPerPersonPerDay, blockedSites }: WebSettings): WebForm {
  return {
    level: provider !== "none" ? "search" : pages ? "pages" : "off", service: provider === "none" ? null : provider, address, key: "", allowPrivate: false,
    country, language, perMonth: String(searchesPerMonth), perDay: String(searchesPerPersonPerDay), blocked: blockedSites.join("\n"),
  };
}

const linesOf = (text: string): string[] => text.split("\n").map((line) => line.trim()).filter(Boolean);
const lettersOf = (text: string): string => text.trim().toLowerCase();

/** What saving would send: only what is shown and differs. The key is left out while nothing is typed, because an empty one removes the saved one. */
export function webChange(form: WebForm, saved: WebSettings): WebChange {
  const { level, service } = form, was = formOf(saved);
  const change: WebChange = {};
  if (level !== "search") {
    if (level !== was.level) Object.assign(change, { provider: "none", pages: level === "pages" });
  } else if (service && service !== was.service) change.provider = service;
  if (level === "off") return change;
  const language = lettersOf(form.language), blockedSites = linesOf(form.blocked);
  if (language !== saved.language) change.language = language;
  if (blockedSites.join("\n") !== was.blocked) change.blockedSites = blockedSites;
  if (level === "pages") return change;
  const country = lettersOf(form.country), address = form.address.trim(), key = form.key.trim();
  if (country !== saved.country) change.country = country;
  if (Number(form.perMonth) !== saved.searchesPerMonth) change.searchesPerMonth = Number(form.perMonth);
  if (Number(form.perDay) !== saved.searchesPerPersonPerDay) change.searchesPerPersonPerDay = Number(form.perDay);
  if (takesKey(service) && key) change.key = key;
  if (service === "searxng") {
    if (address !== saved.address) change.address = address;
    if (form.allowPrivate) change.allowPrivate = true;
  }
  return change;
}

/** As the server reads it: the part before the name may be left out. */
function urlOf(address: string): URL | null {
  const text = address.trim();
  const full = /^https?:\/\//i.test(text) ? text : `http://${text}`;
  return text && URL.canParse(full) ? new URL(full) : null;
}
/** Addresses first, then names. A name such as 10.example.org is not an address. */
const privateHosts = [/^(0|10|127|169\.254|172\.(1[6-9]|2\d|3[01])|192\.168|198\.1[89]|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.[\d.]+$/, /^\[(::1?\]|f[cd]|fe[89a-f])/, /^[^.:]+$/, /\.(local|internal|lan|home|localhost)$/i];

/**
 * The host the administrator has to allow first: one that is plainly private and not listed yet. Null when none is.
 * This only asks in time. The server decides, and refuses what is missed here.
 */
export function hostToAllow(address: string, allowedPrivate: readonly string[]): string | null {
  const url = urlOf(address);
  if (!url || !privateHosts.some((pattern) => pattern.test(url.hostname))) return null;
  const listed = [url.hostname, `${url.hostname}:${url.port || (url.protocol === "https:" ? 443 : 80)}`];
  return listed.some((entry) => allowedPrivate.includes(entry)) ? null : url.hostname;
}

/** Why the shown fields cannot be saved, by field. */
export function problemsOf(form: WebForm, saved: WebSettings, allowedPrivate: readonly string[]): Partial<Record<keyof WebForm, string>> {
  const { level, service } = form;
  const problems: Partial<Record<keyof WebForm, string>> = {};
  if (level === "off") return problems;
  if (level === "search") {
    if (!service) problems.service = words.service;
    // Tavily works without one.
    if (service === "brave" && !form.key.trim() && !(saved.hasKey && saved.provider === "brave")) problems.key = words.key;
    if (service === "searxng") {
      if (!urlOf(form.address)) problems.address = words.address;
      else if (!form.allowPrivate && hostToAllow(form.address, allowedPrivate)) problems.allowPrivate = words.tick;
    }
    if (!/^([a-z]{2})?$/.test(lettersOf(form.country))) problems.country = words.country;
  }
  if (!/^[a-z]{2,3}$/.test(lettersOf(form.language))) problems.language = words.language;
  if (level === "search") {
    for (const [name, least, most] of [["perMonth", 10, 1_000_000], ["perDay", 1, 10_000]] as const) {
      const value = Number(form[name]);
      if (!form[name].trim() || !Number.isInteger(value) || value < least || value > most) problems[name] = words.number(formatNumber(least), formatNumber(most));
    }
  }
  const sites = linesOf(form.blocked);
  if (sites.length > mostSites || sites.some((site) => site.length > longestSite)) problems.blocked = words.sites;
  return problems;
}
