import type { FileHandle } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { Readable } from "node:stream";
import { pictureLimits } from "@newharness/protocol";
import { openBelow } from "../archive/walk.ts";
import { UserError } from "../errors.ts";
import type { Route } from "../server/http.ts";
import type { Caller, Services } from "../server/services.ts";
import { sendDownload } from "../server/tickets.ts";
import { sha256 } from "../storage/ids.ts";
import { pictureIn } from "./header.ts";
import { viewOf } from "./pictures.ts";

export const picturePath = "/api/picture";
const pieceBytes = 65_536;

/** Whatever the picture is, opened by itself it is saved and not shown, and nothing in it runs. */
const guarded = {
  "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox", "cross-origin-resource-policy": "same-origin",
};

type Found = { name: string; file: FileHandle; /** Of an incognito conversation. */ hidden: boolean };
/** Looks only in what belongs to the person who asks, anew each time. Undefined when the address names nothing whole. */
async function find(s: Services, { space }: Caller, asked: URLSearchParams): Promise<Found | undefined> {
  const [conversation, attachment, made, workspace, path] = ["conversation", "attachment", "file", "workspace", "path"].map((name) => asked.get(name));
  const gone = () => new UserError("not-found", "This picture is no longer there.");
  /** The smaller copy, where it is preferred and there is one. */
  const smaller = async (conversationId: string, id: string) => {
    const view = asked.get("view") === "1" ? viewOf(space, conversationId, id) : undefined;
    return view && openBelow(dirname(view.path), basename(view.path));
  };
  if (conversation && attachment) {
    const { incognito } = space.conversation(conversation);
    const { name } = space.storeFor(conversation).attachment(conversation, attachment);
    const view = await smaller(conversation, attachment);
    if (view) return { name, file: view, hidden: incognito };
    const found = await s.attachments.open(space, conversation, attachment);
    if (!found) throw gone();
    return { ...found, hidden: incognito };
  }
  if (conversation && made) {
    const { incognito } = space.conversation(conversation);
    const { name } = s.spaces.made.get(space, conversation, made);
    const view = await smaller(conversation, made);
    if (view) return { name, file: view, hidden: incognito };
    const found = await s.spaces.made.open(space, conversation, made);
    if (!found) throw gone();
    return { name, file: found.file, hidden: incognito };
  }
  if (workspace && typeof path === "string") {
    const file = await s.workspaceManager.open(space, workspace, path);
    if (!file) throw gone();
    return { name: path.split("/").at(-1) || "picture", file, hidden: false };
  }
  return undefined;
}

/** What was looked at goes first, so that what is sent begins with the very bytes that decided its type. */
async function* sent(file: FileHandle, start: Buffer, bytes: number): AsyncGenerator<Buffer> {
  yield start;
  for (let at = start.length; at < bytes;) {
    const piece = Buffer.alloc(Math.min(pieceBytes, bytes - at));
    const { bytesRead } = await file.read(piece, 0, piece.length, at);
    if (!bytesRead) return;
    yield piece.subarray(0, bytesRead);
    at += bytesRead;
  }
}

/** `GET /api/picture`: a picture for the page to show. Its bytes and its name may come from a model, a repository or a stranger. */
export const pictureRoute = (s: Services): Route => async (request, response, url, signedIn) => {
  if (request.method !== "GET" || url.pathname !== picturePath) return false;
  const refuse = (status: number, problem: string) => { response.writeHead(status, { ...guarded, "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify({ problem })); return true; };
  const caller = signedIn();
  if (!caller) return refuse(401, "Sign in first.");
  let found: Found | undefined;
  try { found = await find(s, caller, url.searchParams); } catch (error) {
    if (!(error instanceof UserError)) throw error;
    return refuse(error.code === "unavailable" ? 503 : 404, error.message);
  }
  if (!found) return refuse(400, "Name the picture: conversation with attachment or file, or workspace with path.");
  const { name, file, hidden } = found;
  // Everything from here on is about this one opened file, whatever has its name by now.
  try {
    // Before anything is read: were it changed meanwhile, the page would otherwise keep the old bytes under the mark of the new ones.
    const stat = await file.stat({ bigint: true });
    const { start, picture } = await pictureIn(file);
    if (!picture) return refuse(415, "This is not a picture that can be shown.");
    const bytes = Number(stat.size);
    const { width, height, mediaType } = picture;
    if (bytes > pictureLimits.bytes || width * height > pictureLimits.points) return refuse(413, `Too large to show here: ${width.toLocaleString("en-US")} × ${height.toLocaleString("en-US")}. Download it.`);
    const etag = `"${sha256([stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":"))}"`;
    const headers = { ...guarded, ...(hidden ? { "cache-control": "no-store" } : { "cache-control": "private, no-cache", etag }) };
    // A proxy in between may have marked it as weak.
    if (!hidden && (request.headers["if-none-match"] ?? "").split(",").some((known) => known.trim().replace(/^W\//, "") === etag)) { response.writeHead(304, headers).end(); return true; }
    await sendDownload({ name, mediaType, headers, open: () => ({ body: Readable.from(sent(file, start.subarray(0, bytes), bytes)), bytes }) }, response);
    return true;
  } finally { await file.close(); }
};
