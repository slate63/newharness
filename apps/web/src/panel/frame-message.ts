/** The two things an isolated frame may say. Anything else is ignored. */
export type FrameMessage = { type: "ready" } | { type: "problem"; message: string };

export function readFrameMessage(data: unknown): FrameMessage | null {
  if (typeof data !== "object" || data === null || !("type" in data)) return null;
  if (data.type === "ready") return { type: "ready" };
  return data.type === "problem" && "message" in data && typeof data.message === "string" ? { type: "problem", message: data.message.slice(0, 500) } : null;
}
