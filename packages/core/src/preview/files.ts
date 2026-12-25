import type { IncomingMessage, ServerResponse } from "node:http";
import { extname } from "node:path";
import { Readable, type Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { UserError } from "../errors.ts";
import type { Upgrade } from "../feature.ts";
import type { Route } from "../server/http.ts";
import type { Services } from "../server/services.ts";
import { originsOf } from "../web/origin.ts";
import { pageScriptsAllowed, previewHeaders } from "../web/policies.ts";
import type { WorkspaceFiles } from "../workspace/files.ts";
import { ended, type HeldPreview, isSitePath, type Previews } from "./previews.ts";

/** A larger file is not answered. */
const largestFile = 50 * 1024 * 1024;
/** Text above this is passed on as it is. */
const largestRewritten = 20 * 1024 * 1024;
const piece = 1024 * 1024;
const gone = "This file is no longer there.";
const notAlone = "Open this from the workspace.";
/** The line that stands above a preview of files. The interface shows it above the frame; a page shown without its scripts carries it itself, because nothing else can say it when the page is opened alone. */
export const filesWarning = "This page is made from files in the workspace. Never type a password here.";
const warningLine = `<div role="note" style="all:initial!important;display:block!important;position:static!important;padding:8px 12px!important;font:14px/1.4 system-ui,sans-serif!important;color:#000!important;background:#ffd84d!important;border-bottom:1px solid #000!important">${filesWarning}</div>`;
/** What may stand before the first element of a page. Looked for in its first bytes only. */
const beginning = /^(?:\xef\xbb\xbf)?(?:\s|<!--(?:(?!-->)[\s\S])*-->)*<!doctype[^>]*>/i;

const text = "; charset=utf-8";
const siteTypes: Record<string, string> = {
  ".html": `text/html${text}`, ".htm": `text/html${text}`, ".css": `text/css${text}`, ".js": `text/javascript${text}`, ".mjs": `text/javascript${text}`, ".json": `application/json${text}`,
  ".map": `application/json${text}`, ".webmanifest": `application/manifest+json${text}`, ".txt": `text/plain${text}`, ".md": `text/plain${text}`, ".csv": `text/csv${text}`, ".xml": `application/xml${text}`,
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif", ".ico": "image/x-icon",
  ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf", ".wasm": "application/wasm", ".pdf": "application/pdf",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav",
};
/** Kinds that a browser would show as a page with marks of their own, without the line above. They are given as a download when opened as a document, and work as before inside a page. */
const neverPages = new Set([".svg", ".xml"]);

/** What makes the addresses in a page fit below the preview's own address. `prefix` is `/preview/<token>`, `folder` the page's own folder below it, "" for the top. */
export type Rewriters = { html: (prefix: string, folder: string) => Transform; css: (prefix: string) => Transform; script: (prefix: string) => Transform };

/** The bytes of a file in pieces, so that a large one is never held whole. With `lead`, that text follows the page's first line. */
async function* contentOf(files: WorkspaceFiles, path: string, bytes: number, lead?: string): AsyncGenerator<Buffer> {
  let from = 0;
  if (lead !== undefined) {
    const first = await files.readPart(path, 0, Math.min(piece, bytes));
    const at = beginning.exec(first.subarray(0, 4096).toString("latin1"))?.[0].length ?? 0;
    if (at) yield first.subarray(0, at);
    yield Buffer.from(lead);
    if (first.length > at) yield first.subarray(at);
    if (!first.length) return;
    from = first.length;
  }
  while (from < bytes) {
    const part = await files.readPart(path, from, Math.min(piece, bytes - from));
    // It became shorter meanwhile.
    if (!part.length) return;
    yield part;
    from += part.length;
  }
}

/** The path below the site's folder that an address names, as steps. Undefined for one that names nothing a site gives out. */
function stepsOf(rest: string): string[] | undefined {
  const raw = rest === "" ? [] : rest.replace(/\/$/, "").split("/");
  try {
    const steps = raw.map((step) => decodeURIComponent(step));
    return isSitePath(steps) ? steps : undefined;
  } catch { return undefined; }
}

/**
 * `/preview/<token>/…`: the files below the folder of a previewed page, for reading. The address is the permission, so nobody is asked who they are,
 * and every answer carries the headers that keep the page in its frame. Only regular files are given out: no listing, no link, no name with a dot in front.
 */
export const previewRoute = (s: Pick<Services, "config" | "spaces">, all: Previews, rewriters?: Rewriters): Route => async (request, response, url) => {
  if (!url.pathname.startsWith("/preview/")) return false;
  const origins = originsOf(s.config, request);
  const plain = { "content-type": "text/plain; charset=utf-8" };
  // With a second host name, only that one has previews.
  if (origins.panelOrigin !== origins.origin && request.headers.host !== new URL(origins.panelOrigin).host) { response.writeHead(404).end(); return true; }
  const [token = "", ...below] = url.pathname.slice("/preview/".length).split("/");
  const held = all.take(token);
  if (!held) {
    response.writeHead(404, { ...plain, "content-security-policy": "sandbox; default-src 'none'", "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" }).end(`${ended}\n`);
    return true;
  }
  const scripts = pageScriptsAllowed(String(request.headers["user-agent"] ?? ""));
  const headers = previewHeaders({ ...origins, token, scripts, forms: false });
  const say = (status: number, words: string, more: Record<string, string> = {}) => { response.writeHead(status, { ...headers, ...plain, ...more }).end(request.method === "HEAD" ? undefined : `${words}\n`); return true; };
  // A page is only for the frame of the interface: opened by itself it would stand without the line above it and without the frame's limits.
  if (request.headers["sec-fetch-mode"] === "navigate" && request.headers["sec-fetch-dest"] !== "iframe") return say(403, notAlone);
  if (request.method !== "GET" && request.method !== "HEAD") return say(405, "A preview of files can only be read.", { allow: "GET, HEAD" });
  const steps = stepsOf(below.join("/"));
  const found = steps && (await fileAt(s, all, held, steps));
  if (!found) return say(404, gone);
  // Unread, its links could open connections, and only a browser that may run scripts can be told to stop those.
  if (!scripts && /\.html?$/i.test(found.path) && found.bytes > largestRewritten) return say(413, "This page is too large to show in this browser.");
  await send(request, response, found, { headers, scripts, prefix: `/preview/${token}`, rewriters });
  return true;
};

type Found = { files: WorkspaceFiles; path: string; bytes: number; /** The folder of the file below the site's own, "" for the top. */ folder: string };
/** The regular file that a path of the site names: itself, or the `index.html` of a folder. Undefined when there is none, when it is too large, and when the person may no longer read the workspace. */
async function fileAt(s: Pick<Services, "spaces">, all: Previews, held: HeldPreview, steps: readonly string[]): Promise<Found | undefined> {
  try {
    const files = all.files(s.spaces.get(held.userId), held.workspaceId);
    const below = (served: readonly string[]) => [held.folder, ...served].filter(Boolean).join("/");
    let served = steps;
    let stat = await files.stat(below(served));
    if (stat?.kind === "folder") { served = [...steps, "index.html"]; stat = await files.stat(below(served)); }
    if (stat?.kind !== "file" || stat.bytes > largestFile) return undefined;
    return { files, path: below(served), bytes: stat.bytes, folder: served.slice(0, -1).join("/") };
  } catch (error) {
    // A link on the way, a name that is no path, a workspace that is gone or no longer this person's.
    if (error instanceof UserError) return undefined;
    throw error;
  }
}

async function send(request: IncomingMessage, response: ServerResponse, { files, path, bytes, folder }: Found, how: { headers: Record<string, string>; scripts: boolean; prefix: string; rewriters: Rewriters | undefined }): Promise<void> {
  const kind = extname(path).toLowerCase();
  const isPage = kind === ".html" || kind === ".htm";
  const { rewriters, prefix } = how;
  const rewriter = !rewriters || bytes > largestRewritten ? undefined : isPage ? rewriters.html(prefix, folder) : kind === ".css" ? rewriters.css(prefix) : kind === ".js" || kind === ".mjs" ? rewriters.script(prefix) : undefined;
  const lead = isPage && !how.scripts ? warningLine : undefined;
  const whole = !rewriter && lead === undefined;
  response.writeHead(200, {
    ...how.headers, "content-type": siteTypes[kind] ?? "application/octet-stream",
    ...(neverPages.has(kind) ? { "content-disposition": "attachment" } : {}), ...(whole && request.method === "HEAD" ? { "content-length": String(bytes) } : {}),
  });
  if (request.method === "HEAD") return void response.end();
  const source = Readable.from(contentOf(files, path, bytes, lead), { objectMode: false });
  // The browser left, or the file went away while it was sent. Either way there is nobody to tell.
  try { await (rewriter ? pipeline(source, rewriter, response) : pipeline(source, response)); } catch { response.destroy(); }
}

/** A site of plain files has nothing that a WebSocket could reach, so every upgrade below `/preview/` ends here and never reaches the interface's own connection. */
export const previewUpgrade = (): Upgrade => (request, socket) => {
  if (!(request.url ?? "").startsWith("/preview/")) return false;
  socket.end("HTTP/1.1 404 Not Found\r\nconnection: close\r\ncontent-length: 0\r\n\r\n");
  return true;
};
