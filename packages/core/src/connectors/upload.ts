import { randomUUID } from "node:crypto";
import type { CallToolResult } from "@modelcontextprotocol/client";
import type { Fetch } from "@newharness/runtime";
import { UserError } from "../errors.ts";
import { atPointer, type GivenFile } from "./give-files.ts";
import type { Upload } from "./services.ts";

/** One of the service's own tools did not work. Its words come from outside. */
export class UploadStopped extends Error {
  readonly words: string;
  constructor(message: string, { content = [] }: CallToolResult) {
    super(message);
    this.words = content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
  }
}

/** Where the file may go, by what the service said. Only a host of the recipe gets anything. */
function addressOf(value: unknown, hosts: readonly string[]): URL {
  const url = typeof value === "string" && URL.canParse(value) ? new URL(value) : undefined;
  if (!url) throw new UserError("refused", "The service named no upload address. Nothing was sent.");
  if (url.protocol !== "https:") throw new UserError("refused", "The service named an upload address without encryption. Nothing was sent.");
  if (url.username || url.password) throw new UserError("refused", "The service named an upload address that cannot be used. Nothing was sent.");
  if (!hosts.includes(url.host)) throw new UserError("refused", `The service named an upload address on ${url.host}, which was not agreed to. Nothing was sent.`);
  return url;
}

/** As a browser writes a name in a form. */
const inForm = (name: string): string => name.replace(/\r/g, "%0D").replace(/\n/g, "%0A").replace(/"/g, "%22");
function bodyOf(field: string | null, { name, mediaType }: GivenFile, bytes: Buffer): { type: string; body: Uint8Array<ArrayBuffer> } {
  if (field === null) return { type: mediaType, body: new Uint8Array(bytes) };
  const boundary = `newharness-${randomUUID()}`;
  const head = `--${boundary}\r\nContent-Disposition: form-data; name="${inForm(field)}"; filename="${inForm(name)}"\r\nContent-Type: ${mediaType}\r\n\r\n`;
  return { type: `multipart/form-data; boundary=${boundary}`, body: Buffer.concat([Buffer.from(head), bytes, Buffer.from(`\r\n--${boundary}--\r\n`)]) };
}

/** Brings a file to a service by its recipe and gives the reference for the tool. The address is a key by itself: it stands in no message, and nothing of the sign-in goes there. */
export async function carryOut(upload: Upload, file: GivenFile, bytes: Buffer, call: (tool: string, args: Record<string, unknown>) => Promise<CallToolResult>, fetch: Fetch): Promise<string> {
  const { start, finish } = upload;
  const begun = await call(start.tool, { [start.name]: file.name, [start.bytes]: file.bytes, ...(start.mediaType !== undefined && { [start.mediaType]: file.mediaType }) });
  if (begun.isError) throw new UploadStopped("The service gave no upload address. Nothing was sent.", begun);
  const address = addressOf(atPointer(begun.structuredContent, upload.address), upload.hosts);
  const reference = atPointer(begun.structuredContent, upload.reference);
  if (typeof reference !== "string" || !reference) throw new UserError("refused", "The service gave no reference for the file. Nothing was sent.");
  const { type, body } = bodyOf(upload.field, file, bytes);
  const response = await fetch(address.href, { method: upload.method, headers: { "content-type": type }, body });
  await response.body?.cancel();
  // A redirect counts as a refusal, because it could lead anywhere.
  if (!response.ok) throw new UserError("unavailable", `${address.host} did not take the file (status ${response.status}).`);
  if (finish) {
    const finished = await call(finish.tool, { [finish.reference]: reference });
    if (finished.isError) throw new UploadStopped("The file was sent, but the service did not accept it.", finished);
  }
  return reference;
}
