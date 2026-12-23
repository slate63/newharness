import { safeLink } from "../markdown/parse.ts";

/** The four things an isolated frame may say. Anything else is ignored. */
export type FrameMessage = { type: "ready" } | { type: "problem"; message: string } | { type: "link"; address: string } | { type: "scroll"; at: number };

const longestAddress = 2000;

export function readFrameMessage(data: unknown): FrameMessage | null {
  if (typeof data !== "object" || data === null || !("type" in data)) return null;
  if (data.type === "ready") return { type: "ready" };
  if (data.type === "link") return "address" in data ? readLink(data.address) : null;
  if (data.type === "scroll") return "at" in data && Number.isSafeInteger(data.at) && Number(data.at) >= 0 ? { type: "scroll", at: Number(data.at) } : null;
  return data.type === "problem" && "message" in data && typeof data.message === "string" ? { type: "problem", message: data.message.slice(0, 500) } : null;
}

/** Only a page of the web. The frame is not believed, whatever drew the link in it. */
function readLink(sent: unknown): FrameMessage | null {
  const address = typeof sent === "string" && sent.length <= longestAddress ? safeLink(sent) : null;
  return address !== null && /^https?:/.test(address) ? { type: "link", address } : null;
}
