import type { Transform } from "node:stream";
import type { HowAsked, Longest } from "./rewrite.ts";

/** What stands above a page whose browser runs no scripts. The interface shows the same above the frame; the page carries it itself, because nothing else can say it when the page is opened alone. */
const warningLine = (words: string): string => `<div role="note" style="all:initial!important;display:block!important;position:static!important;padding:8px 12px!important;font:14px/1.4 system-ui,sans-serif!important;color:#000!important;background:#ffd84d!important;border-bottom:1px solid #000!important">${words}</div>`;
export const filesWarning = warningLine("This page is made from files in the workspace. Never type a password here.");
export const programWarning = warningLine("This page is made by a program in the workspace. Never type a password here.");
/** So much of a page is looked at for what may stand before that line. */
export const beginningBytes = 4096;
const beginning = /^(?:\xef\xbb\xbf)?(?:\s|<!--(?:(?!-->)[\s\S])*-->)*<!doctype[^>]*>/i;
/** Where the line goes: behind the first line of the page, or at its very beginning. */
export const placeOfWarning = (start: Buffer): number => beginning.exec(start.subarray(0, beginningBytes).toString("latin1"))?.[0].length ?? 0;

/** Text above this is passed on as it is. */
export const largestRewritten = 20 * 1024 * 1024;
/** What makes the addresses in a page fit below the preview's own address. `prefix` is `/preview/<token>`, `folder` the page's own folder below it, "" for the top. */
export type Rewriters = { html: (prefix: string, folder: string, how?: HowAsked) => Transform; css: (prefix: string, longest?: Longest) => Transform; script: (prefix: string, longest?: Longest) => Transform };

const text = "; charset=utf-8";
/** By the ending of a file's name. */
export const siteTypes: Record<string, string> = {
  ".html": `text/html${text}`, ".htm": `text/html${text}`, ".css": `text/css${text}`, ".js": `text/javascript${text}`, ".mjs": `text/javascript${text}`, ".json": `application/json${text}`,
  ".map": `application/json${text}`, ".webmanifest": `application/manifest+json${text}`, ".txt": `text/plain${text}`, ".md": `text/plain${text}`, ".csv": `text/csv${text}`, ".xml": `application/xml${text}`,
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif", ".ico": "image/x-icon",
  ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf", ".wasm": "application/wasm", ".pdf": "application/pdf",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav",
};
