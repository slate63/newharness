import type { Dav, DavAnswer } from "@newharness/runtime";
import { UserError } from "../errors.ts";
import { sha256 } from "../storage/ids.ts";

/** What calendars and address books share: collections with small files in them, each with a version. */

export type Collection = { url: string; name: string };
/** The collections of a person, each with a name of its own. */
export async function collectionsOf(dav: Dav, kind: "calendar" | "contacts"): Promise<Collection[]> {
  const seen = new Map<string, number>();
  return (await dav.collections(kind)).map(({ url, name }) => {
    const count = (seen.get(name.toLowerCase()) ?? 0) + 1;
    seen.set(name.toLowerCase(), count);
    return { url: url.endsWith("/") ? url : `${url}/`, name: count > 1 ? `${name} (${count})` : name };
  });
}

/** The whole answer to a REPORT, for `inThread`. */
export async function report(dav: Dav, { url }: Collection, body: string, part: string): Promise<string> {
  const answer = await dav.request("REPORT", url, { headers: { depth: "1", "content-type": "application/xml; charset=utf-8" }, body: `<?xml version="1.0" encoding="utf-8"?>${body}` });
  check(answer, part);
  return answer.body.toString();
}

/** Says what went wrong, when something did. `gone` is what to say of a thing that is no longer there. */
export function check({ status }: DavAnswer, part: string, { gone, changed }: { gone?: string; changed?: string } = {}): void {
  if (status >= 200 && status < 300) return;
  if (status === 401) throw new UserError("refused", `${part}: the password was refused. Use an app password, not your usual one.`);
  if ((status === 404 || status === 410) && gone) throw new UserError("not-found", gone);
  if (status === 412 && changed) throw new UserError("conflict", changed);
  if (status === 403 || status === 405) throw new UserError("refused", `${part}: the server does not allow this. Perhaps it can only be read.`);
  if (status === 507) throw new UserError("unavailable", `${part}: there is no room left on the server.`);
  throw new UserError("unavailable", `${part}: the server answered ${status}.`);
}

/** The same version is written with and without its quotes. */
const mark = (version: string): string => sha256(version.replace(/^W\//, "").replace(/^"|"$/g, "")).slice(0, 8);
/** An id for the model: where a thing lies, and a mark of the version it was seen in. */
export function idOf(collection: Collection, address: string, version: string | null, home: string): string {
  const url = new URL(address, collection.url);
  return `${url.origin === new URL(home).origin ? url.pathname : url.href}${version ? `#${mark(version)}` : ""}`;
}
export type Place = { url: string; collection: Collection; /** Null when the id names no version. */ seen: string | null };
/**
 * Where an id leads. The model writes it, so it counts only for a file that lies directly in one of the person's own collections: at the same server
 * there are other things, and the sign-in could delete a whole calendar.
 */
export function placeOf(collections: readonly Collection[], id: string, home: string): Place | null {
  const at = id.lastIndexOf("#");
  const url = URL.parse(at < 0 ? id : id.slice(0, at), home);
  if (!url || url.search || url.hash || url.username || url.password) return null;
  const collection = collections.find((each) => url.href.startsWith(each.url) && /^(?:(?!%2f|%5c)[^/\\])+$/i.test(url.href.slice(each.url.length)));
  return collection ? { url: url.href, collection, seen: at < 0 ? null : id.slice(at + 1) } : null;
}
export const isSeen = ({ seen }: Place, version: string): boolean => seen === null || seen === mark(version);
