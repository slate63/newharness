import { isUtf8 } from "node:buffer";
import { mkdirSync } from "node:fs";
import { posix } from "node:path";
import { UserError } from "../errors.ts";
import { mediaType } from "../knowledge/extract.ts";
import { pictureOf } from "../pictures/header.ts";
import { newKey, sha256 } from "../storage/ids.ts";
import { openFiles } from "../workspace/files.ts";
import { FileTooLarge, type Workspace } from "../workspace/workspace.ts";
import { sizeInWords } from "./results.ts";

const mostFiles = 10;
const largestFile = 25_000_000;
const largestTogether = 50_000_000;

export type GivenFile = { path: string; name: string; bytes: number; mediaType: string; sha256: string };
/** In the call itself, or for a program in its home folder: where that is here, and what the program calls it. */
export type GivingPlace = "base64" | { folder: string; inside: string };

type Schema = Record<string, unknown>;
type Args = Record<string, unknown>;
const isObject = (value: unknown): value is Schema => typeof value === "object" && value !== null && !Array.isArray(value);
const own = (value: unknown, key: string): unknown => (isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined);

/** What a reference inside the definition leads to. Nothing is ever looked up elsewhere. */
function referred(root: unknown, reference: unknown): unknown {
  if (typeof reference !== "string" || !reference.startsWith("#")) return undefined;
  let steps: string[];
  try { steps = decodeURIComponent(reference.slice(1)).split("/").slice(1); } catch { return undefined; }
  return walk(root, steps);
}
const walk = (root: unknown, steps: readonly string[]): unknown => steps.reduce<unknown>((at, step) => (Array.isArray(at) ? at[Number(step)] : own(at, step.replace(/~1/g, "/").replace(/~0/g, "~"))), root);
/** What stands at a JSON pointer, like `/upload/url`. */
export const atPointer = (root: unknown, pointer: string): unknown => walk(root, pointer.split("/").slice(1));
/** Everything the definition says of one value, with all references and choices. It is written by the MCP server, so it can go in circles. */
function allOf(root: unknown, schemas: readonly unknown[]): Schema[] {
  const found = new Set<Schema>();
  const waiting = [...schemas];
  while (waiting.length) {
    const schema = waiting.pop();
    if (!isObject(schema) || found.has(schema)) continue;
    found.add(schema);
    waiting.push(referred(root, schema.$ref), schema.if, schema.then, schema.else);
    for (const several of [schema.allOf, schema.anyOf, schema.oneOf]) if (Array.isArray(several)) waiting.push(...several);
  }
  return [...found];
}
/** What the definition can say of a field, or of an entry of a list. */
const within = (schemas: readonly Schema[], key: string | number): unknown[] => schemas.flatMap((schema) => (typeof key === "number"
  ? [...[schema.prefixItems, schema.items].map((list) => (Array.isArray(list) ? list[key] : list)), schema.additionalItems]
  : [own(schema.properties, key) ?? schema.additionalProperties, ...Object.values(isObject(schema.patternProperties) ? schema.patternProperties : {})]));

export const markedPath = (value: unknown): string | undefined => (isObject(value) && Object.keys(value).length === 1 && typeof own(value, "file") === "string" ? (value.file as string) : undefined);

/** A copy of the arguments with something else for each file. An object that the tool itself describes with a field `file` is no file of ours. */
function replaced(root: unknown, args: Args, put: (path: string, schemas: readonly Schema[]) => unknown, /** Told of a field that is marked for a file and holds none. */ other?: () => void): Args {
  const visit = (value: unknown, schemas: readonly Schema[], top = false): unknown => {
    const path = top ? undefined : markedPath(value);
    if (path !== undefined && !schemas.some((schema) => own(schema.properties, "file") !== undefined)) return put(path, schemas);
    if (!top && value !== undefined && value !== null && isMarked(schemas)) other?.();
    if (Array.isArray(value)) return value.map((entry, index) => visit(entry, allOf(root, within(schemas, index))));
    if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, visit(entry, allOf(root, within(schemas, key)))]));
    return value;
  };
  return visit(args, allOf(root, [root]), true) as Args;
}

/** The paths of the files that these arguments name by `{"file": "<path>"}`, as they stand there. */
export function findMarkers(schema: unknown, args: Args): string[] {
  const paths: string[] = [];
  replaced(schema, args, (path) => { paths.push(path); return null; });
  return paths;
}

/** Whether a field that is only for a file holds something else, such as contents the model wrote out itself. No card would name those as a file. */
export function holdsNoFile(schema: unknown, args: Args): boolean {
  let found = false;
  replaced(schema, args, () => null, () => { found = true; });
  return found;
}

const says = (schemas: readonly Schema[], words: RegExp): boolean => schemas.some(({ description }) => typeof description === "string" && words.test(description));
const namesAddress = (schemas: readonly Schema[]): boolean => schemas.some(({ format }) => format === "data-url") || says(schemas, /\bdata:|\bdata[- ]url\b/i);
const isMarked = (schemas: readonly Schema[]): boolean => schemas.some((schema) => schema["x-nh-file"] === true);
/** A program can open a file by its path, so it gets that unless the field plainly wants what is in the file. */
const wantsPath = (schemas: readonly Schema[]): boolean => !isMarked(schemas)
  && (says(schemas, /\bpath\b/i) || !(namesAddress(schemas) || schemas.some(({ contentEncoding }) => contentEncoding === "base64") || says(schemas, /\bbase ?64\b/i)));

/** What stands in the call for a file. */
function formOf(schemas: readonly Schema[], place: GivingPlace, file: { name: string; mediaType: string; data: string; inside: string }): unknown {
  const { name, mediaType: type, data, inside } = file;
  if (isMarked(schemas)) return { name, mediaType: type, data };
  if (place !== "base64" && wantsPath(schemas)) return inside;
  return namesAddress(schemas) || schemas.some(({ format }) => format === "uri") ? `data:${type};base64,${data}` : data;
}

/** The arguments with something in the form of each file, to check them by before anything is read. */
export const standIns = (schema: unknown, args: Args, place: GivingPlace): Args => replaced(schema, args, (path, schemas) => {
  const name = posix.basename(path);
  return formOf(schemas, place, { name, mediaType: "text/plain", data: "AA==", inside: place === "base64" ? "" : `${place.inside}/received/${name}` });
});

/** The arguments with the files in them. All are read before a copy of any is made. */
export async function giveFiles(schema: unknown, args: Args, read: (path: string) => Promise<Buffer>, place: GivingPlace): Promise<{ args: Args; files: GivenFile[] }> {
  const files = new Map<string, { file: GivenFile; data: string; inside: string; content: Buffer }>();
  for (const path of new Set(findMarkers(schema, args))) {
    const content = await read(path);
    files.set(path, { file: factsOf(path, content), data: place === "base64" ? content.toString("base64") : "", inside: "", content });
  }
  if (place !== "base64") {
    // The program can write there too, so what it may have put in the way is not followed. A folder for each keeps the names as they are.
    mkdirSync(place.folder, { recursive: true, mode: 0o700 });
    const home = openFiles(place.folder, { caller: "unpack" });
    const byPath = new Set<string>();
    replaced(schema, args, (path, schemas) => { if (wantsPath(schemas)) byPath.add(path); return null; });
    for (const [path, entry] of files) {
      if (!byPath.has(path)) continue;
      const inner = `received/${newKey()}/${entry.file.name}`;
      await home.writeBytes(inner, entry.content, { base: null });
      entry.inside = `${place.inside}/${inner}`;
    }
  }
  const put = (path: string, schemas: readonly Schema[]) => {
    const entry = files.get(path);
    if (!entry) throw new Error("A file was not read.");
    return formOf(schemas, place, { ...entry.file, data: entry.data || entry.content.toString("base64"), inside: entry.inside });
  };
  return { args: replaced(schema, args, put), files: [...files.values()].map(({ file }) => file) };
}

const factsOf = (path: string, bytes: Buffer): GivenFile => ({ path, name: posix.basename(path), bytes: bytes.length, mediaType: typeOf(path, bytes), sha256: sha256(bytes) });
/** By the first bytes. The name decides only between kinds that begin alike. */
function typeOf(name: string, bytes: Buffer): string {
  const picture = pictureOf(bytes);
  if (picture) return picture.mediaType;
  if (bytes.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  const named = mediaType(name);
  if (bytes.subarray(0, 4).toString("latin1") === "PK\x03\x04") return named.startsWith("application/vnd.") ? named : "application/zip";
  if (!isUtf8(bytes) || bytes.includes(0)) return "application/octet-stream";
  return named.startsWith("text/") || named === "application/json" ? named : "text/plain";
}

type Reads = Pick<Workspace, "resolve" | "readBytes">;
/** Reads each file once for what the card says of it, by the paths as they were given. It goes by the conversation's own folders, like `read`. */
export async function lookAt(workspace: Reads, paths: readonly string[]): Promise<Map<string, GivenFile>> {
  if (paths.length > mostFiles) throw new UserError("invalid", `An MCP server can be given up to ${mostFiles} files in one call.`);
  const files = new Map<string, GivenFile>();
  let room = largestTogether;
  for (const given of paths) {
    const { path } = workspace.resolve(given);
    let file = [...files.values()].find((each) => each.path === path);
    try {
      file ??= factsOf(path, await workspace.readBytes(path, Math.min(largestFile, room)));
      if (file.bytes > room) throw new FileTooLarge(path, file.bytes);
    } catch (error) {
      if (!(error instanceof FileTooLarge)) throw error;
      throw new UserError("invalid", error.bytes > largestFile ? `${path} is ${sizeInWords(error.bytes)}. An MCP server can be given files up to 25 MB.` : "The files are larger than 50 MB together. An MCP server can be given no more in one call.");
    }
    room -= file.bytes;
    files.set(given, file);
  }
  return files;
}
/** Reads what the person agreed to, and nothing else: the bytes that are given are the ones that are compared. */
export function readAgain(workspace: Reads, files: ReadonlyMap<string, GivenFile>): (path: string) => Promise<Buffer> {
  const changed = () => new UserError("conflict", "The file was changed while the user was asked. Call the tool again.");
  return async (path) => {
    const file = files.get(path);
    if (!file) throw changed();
    let bytes: Buffer;
    try { bytes = await workspace.readBytes(file.path, file.bytes); } catch (error) { throw error instanceof FileTooLarge ? changed() : error; }
    if (sha256(bytes) !== file.sha256) throw changed();
    return bytes;
  };
}

const kinds: Record<string, string> = {
  "application/pdf": "PDF", "application/zip": "ZIP", "application/json": "JSON", "text/csv": "CSV", "text/html": "HTML", "text/markdown": "Markdown", "text/plain": "text", "image/svg+xml": "SVG", "application/octet-stream": "unknown kind",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "Word", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "Excel", "application/vnd.openxmlformats-officedocument.presentationml.presentation": "PowerPoint",
};
/** One file as a card names it. The name has been made fit for a card by the caller. */
export const fileInWords = (name: string, { bytes, mediaType: type }: GivenFile): string => `${name}, ${sizeInWords(bytes)}, ${kinds[type] ?? type.slice(type.indexOf("/") + 1).toUpperCase()}`;

/** Whether some field of the tool is for the content of a file, by its name or its words. */
export function takesFile(root: unknown): boolean {
  const seen = new Set<Schema>();
  const waiting: [string, unknown][] = [["", root]];
  while (waiting.length) {
    const [name, given] = waiting.pop() as [string, unknown];
    if (!isObject(given)) continue;
    const schemas = allOf(root, [given]);
    if (schemas.some((schema) => schema["x-nh-file"] === true)) return true;
    const isText = schemas.every(({ type }) => type === undefined || !["boolean", "number", "integer"].includes(String(type)));
    const words = [name.replace(/[_-]/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2"), ...schemas.map(({ description }) => (typeof description === "string" ? description : ""))].join("\n");
    if (name && isText && /base ?64|file content/i.test(words)) return true;
    for (const schema of schemas) {
      if (seen.has(schema)) continue;
      seen.add(schema);
      if (isObject(schema.properties)) waiting.push(...Object.entries(schema.properties));
      for (const entries of [schema.items, schema.prefixItems, schema.additionalProperties].flat()) waiting.push([name, entries]);
    }
  }
  return false;
}
