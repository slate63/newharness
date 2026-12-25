import { randomBytes } from "node:crypto";
import { createReadStream, existsSync, statSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import type { PanelType } from "@newharness/protocol";
import type { Entry } from "../items/page-data.ts";
import type { Route } from "../server/http.ts";
import type { Services } from "../server/services.ts";
import { originsOf } from "../web/origin.ts";
import { pageScriptsAllowed, panelHeaders } from "../web/policies.ts";

const life = 10 * 60_000;
/** What the address is for. */
export type FrameMode = "show" | "point" | "print" | "present";
/** What a page kept, for its script. `keeps`: whether what is entered from now on is kept too. */
export type Entered = { values: Entry[]; revision: number; keeps: boolean };
type Shown = { type: PanelType; title: string; language: string; content: string; entered?: Entered };
/** `load` is asked each time the address is opened, and answers nothing when there is nothing to see any more. With `scripts: false` a page's own script never runs; otherwise the browser decides. */
type Frame = { theme: "light" | "dark"; mode: FrameMode; scripts?: boolean; /** Asked before `load`, for a frame that strangers open: whether there is room for one more answer. */ admits?: (response: ServerResponse) => boolean; load: () => Shown | undefined; expires: number };
const cannotStop = "This browser cannot stop a page's script from sending data away, so the page is shown without it.";
export const scriptsOffReason = `${cannotStop} Chrome, Edge and other Chromium browsers (version 161 or later) can.`;
/** For the person whose item it is, who can ask for something else instead. */
export const askForSheetReason = `${cannotStop} A sheet works in every browser.`;

/** Addresses for the isolated frame. A frame's request carries no session, so the address itself is the permission: unguessable and short-lived. No text is held here. */
export class PanelFrames {
  readonly #open = new Map<string, Frame>();
  issue(frame: Omit<Frame, "expires">): string {
    const at = Date.now();
    for (const [key, entry] of this.#open) if (entry.expires < at) this.#open.delete(key);
    while (this.#open.size > 500) this.#open.delete(this.#open.keys().next().value as string);
    const token = randomBytes(24).toString("base64url");
    this.#open.set(token, { ...frame, expires: at + life });
    return token;
  }
  drop(token: string): void { this.#open.delete(token); }
  take(token: string): Frame | undefined { const frame = this.#open.get(token); return frame && frame.expires > Date.now() ? frame : undefined; }
}

/** Opened again after a while, this is all that a tab of its own shows. */
const expired = "This view has expired. Open it again from the app.\n";
const json = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028|\u2029/g, " ");
function viewerPage({ type, title, language, content }: Shown, { theme, mode }: Pick<Frame, "theme" | "mode">, origin: string): string {
  return `<!doctype html><html lang="en" data-theme="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Item</title><link rel="stylesheet" href="${origin}/panel-lib/viewer.css" crossorigin></head><body><script type="application/json" id="item">${json({ type, title, language, content, theme, mode })}</script><script type="module" src="${origin}/panel-lib/viewer.js" crossorigin></script></body></html>`;
}
/** What may stand before the first line of a page. Written so that a text of many such pieces is read only once. */
const beginning = /^(?:\s|<!--(?:(?!-->)[\s\S])*-->)*<!doctype[^>]*>/i;
/** A model's page with files of the app before everything else in it, so that they run before its own script. */
function pageAfter(files: string, content: string): string {
  const at = files ? (beginning.exec(content)?.[0].length ?? 0) : 0;
  return `${content.slice(0, at)}${files}${content.slice(at)}`;
}
/** Says which part was tapped. It hears of a tap before the page does. */
const pointFile = (origin: string): string => `<script src="${origin}/panel-lib/point.js"></script>`;
/** Stands in for `localStorage`, which a page without an origin does not have. Without `entered` it forgets everything on a reload. */
const storageFile = (entered: Entered | undefined, origin: string): string =>
  `<script type="application/json">${json(entered ?? { values: [], revision: 0, keeps: false })}</script><script src="${origin}/panel-lib/page-storage.js"></script>`;
const libraryTypes: Record<string, string> = { ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf" };

/** `/panel/<token>` and `/panel-lib/`: the only paths a frame may load. */
export const panelRoutes = (s: Services, frames: PanelFrames): Route => async (request, response, url) => {
  const { webDir } = s.config;
  const { origin, panelOrigin } = originsOf(s.config, request);
  const panelHost = new URL(panelOrigin).host;
  const separate = panelOrigin !== origin;
  const isPreview = url.pathname.startsWith("/preview/");
  const ours = isPreview || url.pathname.startsWith("/panel/") || url.pathname.startsWith("/panel-lib/");
  // With a second host name, that host serves nothing else, and the main one serves no items and no previews.
  if (separate && (request.headers.host === panelHost) !== ours) { response.writeHead(404).end(); return true; }
  // A preview is answered by its own feature, whatever the method.
  if (!ours || isPreview) return false;
  if (request.method !== "GET") { response.writeHead(405).end(); return true; }
  if (url.pathname.startsWith("/panel-lib/")) {
    const root = join(webDir, "panel-lib");
    const file = normalize(join(webDir, decodeURIComponent(url.pathname)));
    if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) { response.writeHead(404).end(); return true; }
    response.writeHead(200, {
      "content-type": libraryTypes[extname(file)] ?? "application/octet-stream", "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin", "x-content-type-options": "nosniff", "cache-control": "no-cache",
    });
    createReadStream(file).pipe(response);
    return true;
  }
  const frame = frames.take(url.pathname.slice("/panel/".length));
  const shown = frame && (frame.admits?.(response) ?? true) ? frame.load() : undefined;
  // The source of a page is never the document of a tab of its own.
  if (!frame || !shown || (frame.mode === "present" && shown.type !== "slides")) { response.writeHead(404, { "content-type": "text/plain", "content-security-policy": "sandbox; default-src 'none'" }).end(expired); return true; }
  // Nothing around a tab stops a page from leading itself to another host. So a page that is printed is data for the viewer too.
  const isPage = shown.type === "html" && frame.mode !== "print";
  const isPointed = isPage && frame.mode === "point";
  const scripts = frame.mode === "print" ? "print" : !isPage ? "viewer" : frame.scripts !== false && pageScriptsAllowed(String(request.headers["user-agent"] ?? "")) ? "page" : isPointed ? "point" : "none";
  response.writeHead(200, { ...panelHeaders({ origin, panelOrigin, scripts }), "content-type": "text/html; charset=utf-8" });
  response.end(isPage ? pageAfter(`${isPointed ? pointFile(panelOrigin) : ""}${scripts === "page" ? storageFile(shown.entered, panelOrigin) : ""}`, shown.content) : viewerPage(shown, frame, panelOrigin));
  return true;
};
