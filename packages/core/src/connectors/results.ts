import { isUtf8 } from "node:buffer";
import { basename, extname } from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/client";
import type { MadeFile } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import { modelName } from "../files/made.ts";
import { pictureOf } from "../pictures/header.ts";
import type { ForModel } from "../pictures/pictures.ts";
import type { Services } from "../server/services.ts";
import { newKey } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";

const mostFiles = 10;
/** Pictures of one result that the model may be shown. */
const mostShown = 4;
export const largestFile = 25_000_000;
const largestTogether = 50_000_000;
/** These go to the page with the result, in one message that has a limit of its own. */
const mostLinks = 100;
const longestAddress = 4000;
const longestForUser = 100_000;
/** With the folder before it and a number behind it, it is still shorter than what `modelName` leaves as it is. */
const longestName = 100;

type Part = CallToolResult["content"][number];
/** What stands in the text for a part. What is said of a picture is known only once all files are kept. */
type Said = string | { line: string; picture: string };
/** A link that `read` can follow, by its key. */
type Link = { key: string; uri: string; title: string };
/** What a result holds beside its words: ids of files that were kept, those of them that the model is shown as pictures, links, and what only the user is shown. */
export type ToolFiles = { made?: string[]; /** Empty when a picture came and none is shown. */ toModel?: string[]; links?: Link[]; forUser?: string };
export type ResultPlaces = { keep: (name: string, bytes: Buffer) => Promise<MadeFile>; /** Whether the model is shown this picture. Null when the person has switched that off. */ show: ((fileId: string) => Promise<ForModel>) | null; /** Told why a file could not be stored. */ failed?: (error: unknown) => void };

/** Where the files of an answer go that this MCP server gave in this conversation. */
export function placesOf({ config, connectors, spaces }: Pick<Services, "config" | "connectors" | "spaces">, space: UserSpace, { conversationId, connectorId, from, signal }: { conversationId: string; connectorId: string; /** For the log. */ from: string; signal: AbortSignal }): ResultPlaces {
  return {
    keep: (name, bytes) => spaces.made.keep(space, conversationId, { name, bytes, eventId: null, place: "tool", from: connectorId }),
    show: connectors.showsPictures(space.id, connectorId) ? (fileId) => spaces.pictures.forModel(space, conversationId, fileId, signal) : null,
    failed: (error) => config.log(`${from}, a file it returned: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`),
  };
}

/** Whether the model is shown these pictures. All are asked about at once, because each can take a while. */
async function askedAbout(ids: string[], show: ResultPlaces["show"]): Promise<Map<string, ForModel>> {
  if (!show) return new Map();
  const first = await Promise.all(ids.map(async (id) => ({ id, answer: await show(id) })));
  // While one was waited for, the person can have switched off pictures, and then those that were ready before it stay away too.
  return new Map(await Promise.all(first.map(async ({ id, answer }) => [id, answer.ok ? await show(id) : answer] as const)));
}

/** The words of a result for the model. Files are kept, and a line stands where each of them was. */
export async function readResult(result: CallToolResult, tool: string, places: ResultPlaces): Promise<{ text: string } & ToolFiles> {
  const made = new Set<string>();
  /** The pictures that are not for the user alone. */
  const pictures = new Set<string>();
  const links: Link[] = [];
  const forUser: string[] = [];
  let tried = 0;
  let together = 0;

  const keep = async (givenName: string, base64: string, forModel: boolean): Promise<Said> => {
    const name = shortName(givenName);
    // Told from the length, so that nothing is unpacked that will not be kept.
    const size = Buffer.byteLength(base64, "base64");
    const notKept = (reason: string) => `[Not kept: ${modelName(name)}, ${sizeInWords(size)}. ${reason}]`;
    if (size > largestFile || together + size > largestTogether) return notKept("too large");
    if (tried >= mostFiles) return notKept("too many files");
    tried++;
    try {
      const file = await places.keep(name, Buffer.from(base64, "base64"));
      together += file.bytes;
      made.add(file.id);
      // A drawing in SVG is a text that can hold anything, so it is a file like any other.
      const isPicture = file.picture !== null && file.picture.mediaType !== "image/svg+xml";
      const line = `${isPicture ? "Picture" : "File"} kept: ${modelName(file.path)}, ${sizeInWords(file.bytes)}`;
      if (!isPicture || !forModel) return `[${line}]`;
      pictures.add(file.id);
      return { line, picture: file.id };
    } catch (error) {
      if (isFull(error)) return notKept("no room left");
      if (error instanceof UserError) throw error;
      // The tool has done its work by now. Called a failure, it might be asked to do it again.
      places.failed?.(error);
      return notKept("it could not be stored");
    }
  };
  const link = (uri: string, givenTitle: string): string => {
    // Cut first, because it can be as long as the whole answer.
    const title = givenTitle.slice(0, 200).toWellFormed();
    const reason = uri.length > longestAddress ? "too long" : links.length >= mostLinks ? "too many links" : undefined;
    if (reason) return `[Link not kept: ${modelName(title)}. ${reason}]`;
    let key = newKey();
    while (links.some((each) => each.key === key)) key = newKey();
    links.push({ key, uri, title });
    return `[Link: ${modelName(title)}. To see it, use read with /links/${key}]`;
  };
  const words = async (part: Part, forModel: boolean): Promise<Said> => {
    if (part.type === "text") return part.text;
    if (part.type === "resource_link") return link(part.uri, part.title ?? part.name);
    if (part.type !== "resource") return keep(`${tool}${endingOf(part.data, part.mimeType)}`, part.data, forModel);
    const { resource } = part;
    if ("text" in resource) return resource.text;
    const name = resourceName(resource.uri);
    return keep(extname(name) ? name : `${name}${endingOf(resource.blob, resource.mimeType)}`, resource.blob, forModel);
  };

  const given: Said[] = [];
  for (const part of result.content ?? []) {
    const { audience } = part.annotations ?? {};
    const forModel = !audience?.length || audience.includes("assistant");
    const said = await words(part, forModel);
    if (forModel) { given.push(said); continue; }
    given.push("[Shown to the user only]");
    // Files and links are shown as such. Only one that was left out has to be named.
    if (part.type === "text" || (part.type === "resource" && "text" in part.resource) || /^\[(Link n|N)ot kept/.test(String(said))) forUser.push(String(said));
  }
  const answers = await askedAbout([...pictures].slice(0, mostShown), places.show);
  const toModel = [...answers].flatMap(([id, answer]) => (answer.ok ? [id] : []));
  const parts = given.map((said) => {
    if (typeof said === "string") return said;
    const answer = answers.get(said.picture) ?? { ok: false, text: places.show ? `Not shown to you, because only the first ${mostShown} pictures of a result can be.` : "Not shown to you." };
    return `[${said.line}${answer.ok ? "" : `. ${answer.text}`}]`;
  });
  if (!parts.some((part) => part.trim()) && result.structuredContent !== undefined) parts.push(JSON.stringify(result.structuredContent));
  const shown = forUser.join("\n\n");
  return {
    text: parts.join("\n"), ...(made.size && { made: [...made] }), ...(pictures.size && { toModel }), ...(links.length && { links }),
    ...(shown && { forUser: shown.length > longestForUser ? `${shown.slice(0, longestForUser).toWellFormed()}\n…` : shown }),
  };
}

/** What an address calls its file: the last piece of its path. */
export function resourceName(uri: string): string {
  const last = uri.replace(/[?#].*$/s, "").split("/").findLast(Boolean) ?? "resource";
  try { return decodeURIComponent(last); } catch { return last; }
}

/** The ending stays, because it says what the file is. */
function shortName(given: string): string {
  const name = basename(given.replace(/\\/g, "/"));
  if (name.length <= longestName) return name;
  const ending = extname(name).length <= 20 ? extname(name) : "";
  return `${name.slice(0, longestName - ending.length).toWellFormed()}${ending}`;
}

const pictureEndings: Record<string, string> = { "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp", "image/avif": ".avif", "image/bmp": ".bmp", "image/svg+xml": ".svg" };
/** What cannot be told from the first bytes here, by what the server says of it. It decides only the name. */
const otherEndings: Record<string, string> = {
  "audio/mpeg": ".mp3", "audio/mp3": ".mp3", "audio/wav": ".wav", "audio/x-wav": ".wav", "audio/wave": ".wav", "audio/ogg": ".ogg", "audio/mp4": ".m4a", "audio/webm": ".webm", "audio/flac": ".flac",
  "application/pdf": ".pdf", "application/zip": ".zip", "application/json": ".json", "text/csv": ".csv", "text/markdown": ".md", "text/html": ".html", "video/mp4": ".mp4",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx", "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
};
function endingOf(base64: string, mimeType = ""): string {
  if (Buffer.byteLength(base64, "base64") > largestFile) return "";
  const bytes = Buffer.from(base64, "base64");
  return pictureEndings[pictureOf(bytes)?.mediaType ?? ""] ?? otherEndings[mimeType.split(";")[0]?.trim().toLowerCase() ?? ""] ?? (isUtf8(bytes) ? ".txt" : ".bin");
}

export function sizeInWords(bytes: number): string {
  if (bytes < 1000) return `${bytes} ${bytes === 1 ? "byte" : "bytes"}`;
  return bytes < 999_500 ? `${Math.round(bytes / 1000)} KB` : `${Number((bytes / 1_000_000).toFixed(1))} MB`;
}
/** The person has used up what they may, or the disk is full. */
const isFull = (error: unknown): boolean => (error instanceof UserError ? error.code === "refused" : ["ENOSPC", "EDQUOT"].includes((error as NodeJS.ErrnoException | undefined)?.code ?? ""));
