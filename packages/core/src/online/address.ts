import { domainToASCII } from "node:url";

const longest = 2000;

/** An address that could be a page of the web. Whether its site may be opened is asked elsewhere. */
export function readAddress(text: string): { ok: true; url: URL } | { ok: false; problem: string } {
  if (text.length > longest) return { ok: false, problem: "This address is too long." };
  if (!URL.canParse(text)) return { ok: false, problem: "This is not an address of a web page." };
  const url = new URL(text);
  if (!/^https?:$/.test(url.protocol)) return { ok: false, problem: "This is not an address of a web page." };
  if (url.username || url.password) return { ok: false, problem: "An address with a user name or password in it is not opened." };
  // A default port is left out by `URL`, and what remains may still be the one of the other kind.
  if (!["", "80", "443"].includes(url.port)) return { ok: false, problem: "Web pages are opened only on the ports 80 and 443." };
  return url.href.length > longest ? { ok: false, problem: "This address is too long." } : { ok: true, url };
}

/** A host as it is looked up: in small letters, without foreign letters and without a final dot. */
const plain = (host: string) => (domainToASCII(host) || host.toLowerCase()).replace(/\.$/, "");

/** Whether a host is one of the sites or lies below one. */
export const blocks = (sites: readonly string[], host: string): boolean => {
  const name = `.${plain(host)}`;
  return sites.some((site) => { const blocked = plain(site.trim().replace(/^\*?\./, "")); return blocked !== "" && name.endsWith(`.${blocked}`); });
};
