import { type SearchProvider, ServerSettings, WebSettings } from "@newharness/protocol";
import type { z } from "zod";
import { UserError } from "../errors.ts";
import { hostPort, normaliseAddress } from "../models/connections.ts";
import { looksPrivate } from "../server/model-handlers.ts";
import type { Services } from "../server/services.ts";
import { SERVER_OWNER } from "../storage/secrets.ts";
import { readServerValue, writeServerSettings, writeServerValue } from "../storage/settings.ts";

/** What is stored. The key is a secret, and the count has a table. */
const StoredWebSettings = WebSettings.omit({ hasKey: true, usedThisMonth: true });
export type StoredWebSettings = z.infer<typeof StoredWebSettings>;
export type WebSettingsChange = { [Name in keyof StoredWebSettings]?: StoredWebSettings[Name] | undefined } & { key?: string | undefined; allowPrivate?: boolean | undefined };

const row = "web", secretName = "web-search";
const defaults: StoredWebSettings = { pages: false, provider: "none", address: "", country: "", language: "en", searchesPerMonth: 1000, searchesPerPersonPerDay: 200, blockedSites: [] };
/** What stands in a sentence for a service. */
export const serviceNames: Record<Exclude<SearchProvider, "none">, string> = { brave: "Brave", tavily: "Tavily", searxng: "SearXNG", wikipedia: "Wikipedia" };

export const readWebSettings = ({ db }: Pick<Services, "db">): StoredWebSettings => StoredWebSettings.parse({ ...defaults, ...readServerValue<Partial<StoredWebSettings>>(db, row, {}) });
export const readSearchKey = ({ secrets }: Pick<Services, "secrets">): string => secrets.get(SERVER_OWNER, secretName) ?? "";

/** The name of a site, also when it was entered as an address or with a star. */
function siteOf(entry: string): string {
  const text = entry.replace(/^https?:\/\//i, "").replace(/^\*?\./, "");
  const site = URL.canParse(`http://${text}`) ? new URL(`http://${text}`).hostname.replace(/\.$/, "") : "";
  if (!site || site.includes("*")) throw new UserError("invalid", `"${entry}" is not a site. Use a name such as example.org.`);
  return site;
}

/**
 * Saves a change of the administrator's and writes it to the audit log. Everything is checked before anything is written.
 * The network helper has to be told afterwards.
 */
export function saveWebSettings(s: Services, username: string, { key: given, allowPrivate, ...change }: WebSettingsChange): StoredWebSettings {
  const old = readWebSettings(s);
  const next: StoredWebSettings = { ...old, ...Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined)) };
  if (next.provider !== "none") {
    if (change.pages === false && change.provider === undefined) throw new UserError("invalid", "A search service needs pages to be opened. Choose no service as well to switch the web off.");
    next.pages = true;
  }
  const key = given?.trim();
  // The value is not repeated in the message: it may be shown or logged.
  if (key && !/^[\x20-\x7e]*$/.test(key)) throw new UserError("invalid", "The key has a line break or a character that keys cannot have. Copy it again, in one piece.");
  next.blockedSites = [...new Set(next.blockedSites.map((site) => site.trim()).filter(Boolean).map(siteOf))];

  let opens: string | undefined;
  if (next.address.trim()) {
    const url = normaliseAddress(next.address);
    next.address = url.href.replace(/\/$/, "");
    const { allowedPrivate } = s.settings();
    if (next.provider === "searxng" && looksPrivate(url.hostname) && ![url.hostname, hostPort(url)].some((entry) => allowedPrivate.includes(entry))) {
      if (!allowPrivate) throw new UserError("refused", `${url.hostname} is a private address. Tick "allow this private address" to let the server reach it.`);
      opens = hostPort(url);
      if (!ServerSettings.shape.allowedPrivate.safeParse([...allowedPrivate, opens]).success) throw new UserError("invalid", "The list of allowed private addresses is full, or this address is too long for it. Remove one you no longer need first.");
    }
  } else if (next.provider === "searxng") throw new UserError("invalid", "Enter the address of your SearXNG server.");
  const settings = StoredWebSettings.parse(next);

  // First of all, so that a key never comes together with a service it was not entered for.
  if (settings.provider !== old.provider || key === "") s.secrets.delete(SERVER_OWNER, secretName);
  writeServerValue(s.db, row, settings);
  if (key && settings.provider !== "none") s.secrets.set(SERVER_OWNER, secretName, key);
  if (opens) {
    writeServerSettings(s.db, { allowedPrivate: [...s.settings().allowedPrivate, opens] });
    s.accounts.audit(username, "allowed a private address", opens);
  }
  s.accounts.audit(username, "changed the web settings", settings.provider !== "none" ? `Search too, ${serviceNames[settings.provider]}` : settings.pages ? "Open pages people name" : "Off");
  return settings;
}
