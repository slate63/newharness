import { safeLink } from "../markdown/parse.ts";

/** What the frame can be asked to make: a picture, a drawing, a web page of a document, or pictures of all diagrams in it. */
const kinds = ["png", "svg", "page", "diagrams"] as const;
export type Made = (typeof kinds)[number];
export type FrameRequest = { type: "make"; request: string; what: Made };
export const mostDiagrams = 40;

/** The five things an isolated frame may say. Anything else is ignored. A problem with a `request` is only about what was to be made. */
export type FrameMessage = { type: "ready" } | { type: "problem"; message: string; request?: string } | { type: "made"; request: string; files: ArrayBuffer[] } | { type: "link"; address: string } | { type: "scroll"; at: number };

const longestAddress = 2000;

export function readFrameMessage(data: unknown): FrameMessage | null {
  if (typeof data !== "object" || data === null || !("type" in data)) return null;
  if (data.type === "ready") return { type: "ready" };
  if (data.type === "link") return "address" in data ? readLink(data.address) : null;
  if (data.type === "scroll") return "at" in data && Number.isSafeInteger(data.at) && Number(data.at) >= 0 ? { type: "scroll", at: Number(data.at) } : null;
  if (data.type === "made") return readMade(data);
  if (data.type !== "problem" || !("message" in data) || typeof data.message !== "string") return null;
  return { type: "problem", message: data.message.slice(0, 500), ...("request" in data && { request: String(data.request).slice(0, longestRequest) }) };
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

/** Only a page of the web. The frame is not believed, whatever drew the link in it. */
function readLink(sent: unknown): FrameMessage | null {
  const address = typeof sent === "string" && sent.length <= longestAddress ? safeLink(sent) : null;
  return address !== null && /^https?:/.test(address) ? { type: "link", address } : null;
}
