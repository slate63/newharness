import { safeLink } from "../markdown/parse.ts";

/** What the frame can be asked to make: a picture, a drawing, a web page of a document, or pictures of all diagrams in it. */
const kinds = ["png", "svg", "page", "diagrams"] as const;
export type Made = (typeof kinds)[number];
export type FrameRequest = { type: "make"; request: string; what: Made };
export const mostDiagrams = 40;

/**
 * The things an isolated frame may say. Anything else is ignored. A problem with a `request` is only about what was to be made.
 * `marked` gives the place of the blocks that are marked in the text it draws, and `from` and `to` are the same when none is any more.
 * `pointed` gives the part of a page that was tapped, and nothing when the person left with Escape.
 * `stored` says which state of what is kept the page began with, and `save` what it wants kept.
 */
export type FrameMessage = { type: "ready" } | { type: "problem"; message: string; request?: string } | { type: "made"; request: string; files: ArrayBuffer[] } | { type: "link"; address: string } | { type: "scroll"; at: number }
  | { type: "marked"; from: number; to: number } | { type: "pointed"; part: string } | { type: "stored"; revision: number } | { type: "save"; changes: EntryChange[] };

/** What was entered in a page: a name and its value, or null when it was taken away. Always pairs, so that a name like `__proto__` is one like any other. */
export type EntryChange = [name: string, value: string | null];
/** What the page around it tells a frame whose item was changed in another one. */
export type FrameNews = { type: "data"; changes: EntryChange[] };
export const mostChanges = 200;

/** Of a part of a page. The server takes no more. */
export const longestPart = 4000;

const longestAddress = 2000;

export function readFrameMessage(data: unknown): FrameMessage | null {
  if (typeof data !== "object" || data === null || !("type" in data)) return null;
  if (data.type === "ready") return { type: "ready" };
  if (data.type === "link") return "address" in data ? readLink(data.address) : null;
  if (data.type === "scroll") return "at" in data && Number.isSafeInteger(data.at) && Number(data.at) >= 0 ? { type: "scroll", at: Number(data.at) } : null;
  if (data.type === "marked") return "from" in data && "to" in data ? readMarked(data.from, data.to) : null;
  if (data.type === "pointed") return "part" in data && typeof data.part === "string" && data.part.length <= longestPart && data.part.isWellFormed() ? { type: "pointed", part: data.part } : null;
  if (data.type === "stored") return "revision" in data && Number.isSafeInteger(data.revision) ? { type: "stored", revision: Number(data.revision) } : null;
  if (data.type === "save") { const changes = "changes" in data ? readChanges(data.changes) : null; return changes && { type: "save", changes }; }
  if (data.type === "made") return readMade(data);
  if (data.type !== "problem" || !("message" in data) || typeof data.message !== "string") return null;
  return { type: "problem", message: data.message.slice(0, 500), ...("request" in data && { request: String(data.request).slice(0, longestRequest) }) };
}

/** Read on both sides. */
export function readChanges(sent: unknown): EntryChange[] | null {
  if (!Array.isArray(sent) || sent.length > mostChanges) return null;
  const changes: EntryChange[] = [];
  for (const pair of sent as unknown[]) {
    if (!Array.isArray(pair) || pair.length !== 2) return null;
    const [name, value] = pair as unknown[];
    if (typeof name !== "string" || name.length > 200 || (value !== null && (typeof value !== "string" || value.length > 100_000))) return null;
    changes.push([name, value]);
  }
  return changes;
}

function readMarked(from: unknown, to: unknown): FrameMessage | null {
  const areFit = typeof from === "number" && typeof to === "number" && Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= 0 && from <= to;
  return areFit ? { type: "marked", from, to } : null;
}

const longestRequest = 100;
function readMade(data: object): FrameMessage | null {
  if (!("request" in data && typeof data.request === "string" && data.request.length <= longestRequest && "files" in data && Array.isArray(data.files))) return null;
  const files: unknown[] = data.files;
  const areFiles = files.length <= mostDiagrams && files.every((file) => file instanceof ArrayBuffer);
  // Anything else is an answer too, so that nobody waits for a better one.
  return areFiles ? { type: "made", request: data.request, files: files as ArrayBuffer[] } : { type: "problem", message: "", request: data.request };
}

/** What the page asks of the frame. Read inside the frame. */
export function readFrameRequest(data: unknown): FrameRequest | null {
  if (typeof data !== "object" || data === null || !("type" in data && data.type === "make" && "request" in data && typeof data.request === "string" && "what" in data)) return null;
  const what = kinds.find((kind) => kind === data.what);
  return what ? { type: "make", request: data.request, what } : null;
}

/**
 * What a page in a preview says of itself: what went wrong in it, the words that can be seen, and where it stands. Whatever it says is only shown
 * and passed on. Nothing here is believed, because the page can send the same without our script.
 */
export type PreviewMessage = { entries?: { level: "error" | "warning" | "info"; text: string }[]; text?: string; path?: string };
const levels = ["error", "warning", "info"] as const;
export function readPreviewMessage(data: unknown): PreviewMessage | null {
  if (typeof data !== "object" || data === null || !("nh" in data) || data.nh !== "preview") return null;
  const entries = "entries" in data && Array.isArray(data.entries) ? (data.entries as unknown[]).slice(0, 50).flatMap((entry) => {
    if (typeof entry !== "object" || entry === null || !("level" in entry && "text" in entry) || typeof entry.text !== "string") return [];
    const level = levels.find((each) => each === entry.level);
    return level ? [{ level, text: entry.text.slice(0, 2000) }] : [];
  }) : [];
  return {
    ...(entries.length > 0 && { entries }),
    ...("text" in data && typeof data.text === "string" && { text: data.text.slice(-20_000) }),
    ...("path" in data && typeof data.path === "string" && { path: data.path.slice(0, 2000) }),
  };
}

/** Only a page of the web. The frame is not believed, whatever drew the link in it. */
function readLink(sent: unknown): FrameMessage | null {
  const address = typeof sent === "string" && sent.length <= longestAddress ? safeLink(sent) : null;
  return address !== null && /^https?:/.test(address) ? { type: "link", address } : null;
}
