import type { IncomingMessage, ServerResponse } from "node:http";
import { extname } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { UserError } from "../errors.ts";
import type { Route } from "../server/http.ts";
import type { Services } from "../server/services.ts";
import { originsOf } from "../web/origin.ts";
import { pageScriptsAllowed, previewHeaders } from "../web/policies.ts";
import type { WorkspaceFiles } from "../workspace/files.ts";
import { filesWarning, largestRewritten, placeOfWarning, type Rewriters, siteTypes } from "./pages.ts";
import { ended, type HeldPreview, isSitePath, type Previews } from "./previews.ts";
import { answerFromProgram } from "./proxy.ts";
import { isAtOtherHost, wantedOf } from "./where.ts";

/** A larger file is not answered. */
const largestFile = 50 * 1024 * 1024;
const piece = 1024 * 1024;
const gone = "This file is no longer there.";
const notAlone = "Open this from the workspace.";
/** Kinds that a browser would show as a page with marks of their own, without the line above. They are given as a download when opened as a document, and work as before inside a page. */
const neverPages = new Set([".svg", ".xml"]);

/** The bytes of a file in pieces, so that a large one is never held whole. With `lead`, that text follows the page's first line. */
async function* contentOf(files: WorkspaceFiles, path: string, bytes: number, lead?: string): AsyncGenerator<Buffer> {
  let from = 0;
  if (lead !== undefined) {
    const first = await files.readPart(path, 0, Math.min(piece, bytes));
    const at = placeOfWarning(first);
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
 * `/preview/<token>/…`: what the program of a preview answers, or the files below the folder of a previewed page, for reading. The address is the permission,
 * so nobody is asked who they are, and every answer carries the headers that keep the page in its frame. Of files only regular ones are given out: no listing, no link, no name with a dot in front.
 */
export const previewRoute = (s: Pick<Services, "config" | "spaces">, all: Previews, rewriters?: Rewriters): Route => async (request, response, url) => {
  if (!url.pathname.startsWith("/preview/")) return false;
  const origins = originsOf(s.config, request);
  const plain = { "content-type": "text/plain; charset=utf-8" };
  if (isAtOtherHost(s.config, request)) { response.writeHead(404).end(); return true; }
  const { token, ...wanted } = wantedOf(url);
  const held = all.take(token);
  if (!held) {
    response.writeHead(404, { ...plain, "content-security-policy": "sandbox; default-src 'none'", "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" }).end(`${ended}\n`);
    return true;
  }
  const scripts = pageScriptsAllowed(String(request.headers["user-agent"] ?? ""));
  const headers = previewHeaders({ ...origins, token, scripts, forms: held.program !== null });
  const say = (status: number, words: string, more: Record<string, string> = {}) => { response.writeHead(status, { ...headers, ...plain, ...more }).end(request.method === "HEAD" ? undefined : `${words}\n`); return true; };
  // A page is only for the frame of the interface: opened by itself it would stand without the line above it and without the frame's limits.
  if (request.headers["sec-fetch-mode"] === "navigate" && request.headers["sec-fetch-dest"] !== "iframe") return say(403, notAlone);
  if (held.program) {
    await answerFromProgram({ request, response, shown: held.program, port: wanted.port ?? held.program.port, path: wanted.path, prefix: wanted.prefix, headers, scripts, rewriters });
    return true;
  }
  if (request.method !== "GET" && request.method !== "HEAD") return say(405, "A preview of files can only be read.", { allow: "GET, HEAD" });
  const steps = stepsOf(url.pathname.slice(`/preview/${token}/`.length));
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
  const rewriter = !rewriters || bytes > largestRewritten ? undefined : isPage ? rewriters.html(prefix, folder, { scripts: how.scripts }) : kind === ".css" ? rewriters.css(prefix) : kind === ".js" || kind === ".mjs" ? rewriters.script(prefix) : undefined;
  const lead = isPage && !how.scripts ? filesWarning : undefined;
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
