/** Addresses of web pages in a form to compare, and those a person wrote. Used by the core and by the interface, so nothing here may need Node. */
import type { ConversationEvent } from "./entities.ts";

const readable = (address: string): URL | undefined => {
  if (!URL.canParse(address)) return undefined;
  const url = new URL(address);
  return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url : undefined;
};

/** The same for two addresses that lead to one page: with `http` or `https`, with or without a final slash or a part of the page. The query counts to the character. */
export function comparable(address: string): string {
  const url = readable(address);
  return url ? `https://${url.host}${url.pathname.replace(/\/$/, "")}${url.search}` : address;
}

const longest = 2000;
/** White space, quotes, angle brackets and the punctuation of Chinese and Japanese end an address. */
const outside = String.raw`\s<>"\x60“”„«»。，、；：！？（）「」『』《》【】`;
/** What an address goes on with. In a link of Markdown whose text is an address too, the first ends where the second begins. */
const more = String.raw`(?:(?!\]\()[^${outside}])`;
const label = String.raw`[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?`;
/** With its beginning, or a name such as `example.org/page` that does not stand inside a longer word, a path or a mail address. No look behind, which older browsers do not know. */
const written = new RegExp(String.raw`https?://${more}+|(?:^|[^\p{L}\p{N}_@.:/\\-])((?:${label}\.)+\p{L}{2,}(?![\p{L}\p{N}_@\\-]|\.[\p{L}\p{N}])(?::\d+)?(?:[/?#]${more}*)?)`, "giu");
/** A name alone that ends like this is a file somebody talks about, although a few of these are endings of sites too. */
const file = /^[^/?#:]+\.(?:md|txt|pdf|docx?|xlsx?|pptx?|csv|json|ya?ml|toml|xml|html?|css|[cm]?[jt]sx?|py|rb|rs|go|sh|pl|sql|log|zip|gz|tar|png|jpe?g|gif|svg|mov|mp[34])(?::\d+)?$/i;

const pairs: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
/** Without the punctuation of the sentence. A closing bracket stays when it was opened inside the address. */
function withoutPunctuation(address: string): string {
  const count = (sign: string) => address.split(sign).length - 1;
  const extra = new Map(Object.entries(pairs).map(([close, open]) => [close, count(close) - count(open)]));
  let end = address.length;
  for (; end > 0; end--) {
    const last = address.charAt(end - 1), unopened = extra.get(last);
    if (unopened === undefined ? !/[.,;:!?'’*~|…]/.test(last) : unopened <= 0) break;
    if (unopened !== undefined) extra.set(last, unopened - 1);
  }
  return address.slice(0, end);
}

/** The addresses in a text as they were written, each once. One without `https://` gets it. */
export function typedAddresses(text: string): string[] {
  const found = new Set<string>();
  for (const [whole, name] of text.matchAll(written)) {
    const match = name ?? whole;
    // Much longer than any that is opened, punctuation included.
    if (match.length > 2 * longest) continue;
    const plain = withoutPunctuation(match);
    if (file.test(plain)) continue;
    const address = /^https?:\/\//i.test(plain) ? plain : `https://${plain}`;
    if (address.length <= longest && readable(address)) found.add(address);
  }
  return [...found];
}

/**
 * Up to where the messages of a conversation are copies from a chat that somebody shared: the `seq` of the notice `shared-from`, or -1 without one.
 * Messages before it were not written by this person. Give it all events, not one branch, because a branch can leave before the notice.
 */
export const copiedUpTo = (events: readonly ConversationEvent[]): number =>
  events.reduce((last, event) => (event.kind === "notice" && event.body.label === "shared-from" ? Math.max(last, event.seq) : last), -1);

/**
 * Where a service of the list is, from what a person typed: a name, with a scheme, a port or a folder when it is not where such a service usually is.
 * `usual` is its usual address with `{host}` in the place of the host. Undefined when what was typed is no address. The core connects to exactly what the interface showed.
 */
export function serviceAddress(usual: string, typed: string): URL | undefined {
  const text = typed.trim();
  const place = new URL(usual.replace("{host}", "usual.invalid"));
  const [, scheme, rest = ""] = /^([a-z][a-z0-9+.-]*:\/\/)?(.*)$/is.exec(text) ?? [];
  const full = `${scheme ?? `${place.protocol}//`}${rest}`;
  if (!URL.canParse(full)) return undefined;
  const url = new URL(full);
  if (!/^https?:$/.test(url.protocol) || !/^([a-z0-9_.-]+|\[[0-9a-f:.]+\])$/i.test(url.hostname) || url.username || url.password || /[\s?#$]/.test(rest)) return undefined;
  // With another scheme it is not at its usual port either.
  if (!/^[^/]*:\d+(\/|$)/.test(rest) && url.protocol === place.protocol) url.port = place.port;
  const folder = url.pathname.replace(/\/+$/, "");
  url.pathname = folder.endsWith(place.pathname) ? folder : folder + place.pathname;
  return url;
}
