import type { IncomingMessage } from "node:http";
import { type DavServer } from "./dav-server.ts";

export type DavObjects = {
  /** The files in the collections, by path, each with its version. */
  all: Map<string, { text: string; version: string }>;
  put: (path: string, text: string) => string;
  /** The requests that would have changed something. */
  writes: () => { method: string; path: string }[];
  /** The conditions that came with each write. */
  conditions: { method: string; ifMatch: string | undefined; ifNoneMatch: string | undefined }[];
};

const escaped = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("\r", "&#13;");

/**
 * Teaches the pretend server what calendars and address books do with single files: listing them for a REPORT, versions, and conditions.
 * It gives all files of a collection, whatever a filter asks for, as a careless server would.
 */
export function keepObjects(server: DavServer, { user = "ada", password = "secret" } = {}): DavObjects {
  let count = 0;
  const right = `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
  const objects: DavObjects = {
    all: new Map(), conditions: [],
    put: (path, text) => { const version = `"v${++count}"`; objects.all.set(path, { text, version }); return version; },
    writes: () => server.asked.filter(({ method }) => ["PUT", "DELETE", "MOVE", "POST"].includes(method)),
  };
  const header = (request: IncomingMessage, name: string) => request.headers[name] as string | undefined;
  server.answer = (request, response) => {
    const [method, path] = [request.method ?? "", request.url ?? ""];
    if (header(request, "authorization") !== right) return false;
    const now = objects.all.get(path);
    if (method === "REPORT") {
      const isContacts = server.asked.at(-1)?.body.includes("addressbook-query");
      const name = isContacts ? "a:address-data" : "c:calendar-data";
      const inside = [...objects.all].filter(([each]) => each.startsWith(path) && !each.slice(path.length).includes("/"));
      response.writeHead(207, { "content-type": "application/xml; charset=utf-8" }).end(`<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="urn:ietf:params:xml:ns:carddav">${inside.map(([href, { text, version }]) => `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:getetag>${escaped(version).replaceAll('"', "&quot;")}</d:getetag><${name}>${escaped(text)}</${name}></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`).join("")}</d:multistatus>`);
      return true;
    }
    if (method === "GET" && now) { response.writeHead(200, { etag: now.version, "content-type": "text/calendar" }).end(now.text); return true; }
    if (method !== "PUT" && method !== "DELETE") return false;
    const [ifMatch, ifNoneMatch] = [header(request, "if-match"), header(request, "if-none-match")];
    objects.conditions.push({ method, ifMatch, ifNoneMatch });
    if ((ifMatch !== undefined && ifMatch !== now?.version) || (ifNoneMatch === "*" && now)) { response.writeHead(412).end(); return true; }
    if (method === "DELETE") { response.writeHead(objects.all.delete(path) ? 204 : 404).end(); return true; }
    response.writeHead(now ? 204 : 201, { etag: objects.put(path, server.asked.at(-1)?.body ?? "") }).end();
    return true;
  };
  return objects;
}
