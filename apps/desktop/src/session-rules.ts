/** What the page in the window may reach and use. Nothing here needs Electron, so that it can be checked without it. */

/** Two addresses such as `http://192.0.2.10:8080`. They are the same unless the server shows its side panel at an address of its own. */
export type Origins = { server: string; panel: string };

/** The address of a server in its one spelling, or undefined for anything that is more or less than that. */
export function readAddress(text: string): string | undefined {
  const trimmed = text.trim();
  if (!URL.canParse(trimmed)) return undefined;
  const { protocol, username, password, hostname, pathname, search, hash, origin } = new URL(trimmed);
  if (!/^https?:$/.test(protocol) || username || password || pathname !== "/" || search || hash) return undefined;
  // The name goes into lists of rules, where a star would stand for every name.
  return /^(?:[a-z0-9._-]+|\[[0-9a-f:.]+\])$/.test(hostname) ? origin : undefined;
}

/** Whether an address belongs to the server's own page. */
export const isServer = ({ server }: Origins, url: string): boolean => URL.canParse(url) && /^https?:/.test(url) && new URL(url).origin === server;
export const isWebAddress = (url: string): boolean => URL.canParse(url) && /^https?:$/.test(new URL(url).protocol);

/** Whether the page may ask for this. `kind` is Electron's `resourceType`. */
export function mayRequest({ server, panel }: Origins, url: string, kind: string): boolean {
  if (!URL.canParse(url)) return false;
  const { protocol, origin, pathname } = new URL(url);
  // Made inside the page, so nobody is asked. As the window's page they would stand where the server's should.
  if (protocol === "data:" || protocol === "blob:") return kind !== "mainFrame";
  if (!/^(?:https?|wss?):$/.test(protocol)) return false;
  const asked = origin.replace(/^ws/, "http");
  if (asked === server) return true;
  if (asked !== panel || kind === "mainFrame") return false;
  if (pathname.startsWith("/panel/")) return kind === "subFrame";
  if (pathname.startsWith("/panel-lib/")) return kind !== "subFrame";
  // The files of a page that is previewed, and what a program behind it answers.
  return pathname.startsWith("/preview/");
}

/** The one thing a page may do beyond showing itself: put text on the clipboard. */
export const mayUse = ({ server }: Origins, permission: string, asker: string, isMainFrame: boolean): boolean =>
  permission === "clipboard-sanitized-write" && isMainFrame && URL.canParse(asker) && new URL(asker).origin === server;

/** Where the server shows its side panel, by the content policy that comes with its page. */
export function panelNamed(policy: string): string | undefined {
  const sources = /(?:^|[;,])\s*frame-src\s+([^;,]*)/i.exec(policy)?.[1]?.split(/\s+/) ?? [];
  const panel = sources.find((each) => each.endsWith("/panel/"));
  return panel === undefined ? undefined : readAddress(panel.slice(0, -"panel/".length));
}

const hostsOf = ({ server, panel }: Origins): URL[] => [...new Set([server, panel])].map((each) => new URL(each));

/**
 * For Chromium's switch `host-resolver-rules`: every name but the server's leads nowhere, and so does every numeric address. It holds for the whole
 * program and also for what never passes the filter of requests: looking up a name ahead of time, WebRTC, and Chromium's own services.
 */
export const resolverRules = (origins: Origins | undefined): string =>
  ["MAP * ^NOTFOUND", ...new Set((origins ? hostsOf(origins) : []).map(({ hostname }) => `EXCLUDE ${hostname.replace(/^\[|\]$/g, "")}`))].join(", ");

/**
 * Everything but the server's own ports is sent to a proxy that does not exist. The rules above know names and no ports, so without this a page could
 * reach other programs on the server's machine by ways that the filter of requests does not see, such as WebRTC over TCP.
 */
export const proxyRules = (origins: Origins): { mode: "fixed_servers"; proxyRules: string; proxyBypassRules: string } => ({
  mode: "fixed_servers", proxyRules: "http://nowhere.invalid:9",
  // Chromium leaves addresses of the computer itself out of any proxy unless the first entry says otherwise.
  proxyBypassRules: ["<-loopback>", ...hostsOf(origins).map(({ hostname, port, protocol }) => `${hostname}:${port || (protocol === "https:" ? 443 : 80)}`)].join(","),
});
