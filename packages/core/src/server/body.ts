import type { IncomingMessage } from "node:http";
import { UserError } from "../errors.ts";

/** How long the rest of a refused body is thrown away before the connection is cut. */
const discardFor = 10_000;

/** Throws the rest of a body away. Cutting the connection at once would often lose the answer that says why it was refused. */
export function discard(request: IncomingMessage): void {
  const timer = setTimeout(() => request.destroy(), discardFor).unref();
  request.once("close", () => clearTimeout(timer));
  request.resume();
}

/** Reads a whole body, or gives nothing when it is larger than the limit. The connection stays open for the answer. */
export async function takeBody(request: IncomingMessage, limit: number): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  if (Number(request.headers["content-length"] ?? 0) > limit) return void discard(request);
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += (chunk as Buffer).length;
    if (size > limit) return void discard(request);
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

export async function readBody(request: IncomingMessage, limit: number): Promise<Buffer> {
  const body = await takeBody(request, limit);
  if (!body) throw new UserError("invalid", "That is too large.");
  return body;
}
