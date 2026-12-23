import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createSecureServer } from "node:https";
import type { AddressInfo } from "node:net";
import type { Certificate } from "./sealed.ts";

export type DavServer = {
  port: number;
  /** Every request, with the sign-in that came with it. */
  asked: { method: string; path: string; signIn: string | null; body: string }[];
  /** What a path answers with, before anything else is looked at. Gives false to leave the request to the usual answers. */
  answer: (request: IncomingMessage, response: ServerResponse) => boolean;
  /** Where the collections of the person lie. Another server's address when it moved them there. */
  home: string;
  collections: { href: string; name: string; kind: "calendar" | "addressbook"; holds?: string }[];
  /** The other things on the server, by path. */
  files: Map<string, Buffer>;
  close: () => Promise<void>;
};

/** A small CalDAV, CardDAV and WebDAV server for tests on 127.0.0.1. Without a certificate it speaks plain HTTP. */
export async function startDavServer(options: { certificate?: Certificate; user?: string; password?: string } = {}): Promise<DavServer> {
  const right = `Basic ${Buffer.from(`${options.user ?? "ada"}:${options.password ?? "secret"}`).toString("base64")}`;
  const state: DavServer = {
    port: 0, asked: [], answer: () => false, home: "/home/ada/", collections: [], files: new Map(),
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
  const talk = async (request: IncomingMessage, response: ServerResponse) => {
    const pieces: Buffer[] = [];
    for await (const piece of request) pieces.push(piece as Buffer);
    const [body, path, method] = [Buffer.concat(pieces), request.url ?? "/", request.method ?? "GET"];
    state.asked.push({ method, path, signIn: request.headers.authorization ?? null, body: body.toString() });
    if (state.answer(request, response)) return;
    if (request.headers.authorization !== right) { response.writeHead(401, { "www-authenticate": 'Basic realm="dav"' }).end(); return; }
    if (method === "PROPFIND") { response.writeHead(207, { "content-type": "application/xml; charset=utf-8" }).end(found(path, body.toString(), state)); return; }
    if (method === "PUT") { state.files.set(path, body); response.writeHead(201, { etag: '"1"' }).end(); return; }
    const file = state.files.get(path);
    response.writeHead(file ? 200 : 404).end(file);
  };
  const handle = (request: IncomingMessage, response: ServerResponse) => { talk(request, response).catch(() => response.destroy()); };
  const server: Server = options.certificate ? createSecureServer({ key: options.certificate.key, cert: options.certificate.cert }, handle) : createServer(handle);
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  state.port = (server.address() as AddressInfo).port;
  return state;
}

const answerFor = (href: string, properties: string) => `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${properties}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;

function found(path: string, wanted: string, { home, collections }: DavServer): string {
  const inside = wanted.includes("current-user-principal") ? answerFor(path, "<d:current-user-principal><d:href>/people/ada/</d:href></d:current-user-principal>")
    : wanted.includes("calendar-home-set") ? answerFor(path, `<c:calendar-home-set><d:href>${home}</d:href></c:calendar-home-set>`)
    : wanted.includes("addressbook-home-set") ? answerFor(path, `<a:addressbook-home-set><d:href>${home}</d:href></a:addressbook-home-set>`)
    : [answerFor(path, "<d:resourcetype><d:collection/></d:resourcetype>"), ...collections.map(({ href, name, kind, holds }) => answerFor(href, `<d:displayname>${name}</d:displayname><d:resourcetype><d:collection/>${kind === "calendar" ? "<c:calendar/>" : "<a:addressbook/>"}</d:resourcetype>${holds ? `<c:supported-calendar-component-set><c:comp name="${holds}"/></c:supported-calendar-component-set>` : ""}`))].join("");
  return `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="urn:ietf:params:xml:ns:carddav">${inside}</d:multistatus>`;
}
