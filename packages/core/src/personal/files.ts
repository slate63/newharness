import type { CallToolResult } from "@modelcontextprotocol/server";
import { AccountError, type Dav, type DavAnswer, type DavEntry, entriesBody, longestList, readEntries } from "@newharness/runtime";
import { z } from "zod";
import { sizeInWords } from "../connectors/results.ts";
import type { AccountTalk, AccountTool, OpenAccount } from "./account-server.ts";

const mostListed = 500;
const largestFile = 25_000_000;

const path = z.string().max(2000);
const text = (said: string): CallToolResult => ({ content: [{ type: "text", text: said }] });

/** A place below the address of the account: as it is said, and as it stands in an address. */
type Place = { shown: string; address: string };
function placeOf(given: string): Place {
  const parts = given.split("/").filter(Boolean);
  for (const part of parts) {
    // A server, or something before it, may decode a name once more than it should.
    let plain = part;
    for (let before = ""; before !== plain;) { before = plain; plain = plain.replace(/%(25|2e|2f|5c)/gi, (_, code: string) => String.fromCharCode(Number.parseInt(code, 16))); }
    if (plain === "." || plain === ".." || /[/\\\p{Cc}]/u.test(plain) || !part.isWellFormed()) throw new AccountError("invalid", "That path cannot be used. Give the names of the folders and the file with / between them, as list_files shows them.");
  }
  return { shown: parts.join("/"), address: parts.map(encodeURIComponent).join("/") };
}
function named(given: string): Place {
  const place = placeOf(given);
  if (!place.address) throw new AccountError("invalid", "The path is empty. Name a file or a folder.");
  return place;
}

/** What it means when a server does not do what it was asked. */
function failed({ status }: DavAnswer, { shown }: Place): AccountError {
  if (status === 401) return new AccountError("password", "Files: the password was refused. Use an app password, not your usual one.");
  if (status === 403) return new AccountError("refused", `The file server does not allow this for ${shown || "this folder"}.`);
  if (status === 404 || status === 410) return new AccountError("gone", `There is no ${shown || "such folder"} in these files. Look with list_files.`);
  if (status === 409) return new AccountError("gone", `The folder for ${shown} is not there. Make it first with make_folder.`);
  if (status === 412) return isTaken(shown);
  if (status === 423) return new AccountError("refused", `${shown} is locked, perhaps because somebody has it open.`);
  if (status === 507) return new AccountError("refused", "The file server has no room left.");
  return new AccountError("refused", `The file server answered ${status}, so this was not done.`);
}
const isTaken = (shown: string) => new AccountError("refused", `There is already something at ${shown}. Nothing was changed.`);

const ask = async (dav: Dav, { address }: Place, depth: "0" | "1") => await dav.request("PROPFIND", address, { headers: { depth, "content-type": "application/xml; charset=utf-8" }, body: entriesBody, limitBytes: longestList });
/** What is at a place. Undefined when nothing is. */
async function look(dav: Dav, place: Place): Promise<DavEntry | undefined> {
  const answer = await ask(dav, place, "0");
  if (answer.status === 404) return undefined;
  const [entry] = answer.status === 207 ? await readEntries(answer) : [];
  if (!entry) throw failed(answer, place);
  return entry;
}
async function mustBe(dav: Dav, place: Place): Promise<DavEntry> {
  const entry = await look(dav, place);
  if (!entry) throw new AccountError("gone", `There is no ${place.shown} in these files. Look with list_files.`);
  return entry;
}

const decoded = (part: string): string => { try { return decodeURIComponent(part); } catch { return part; } };
const partsOf = (url: URL | null): string[] => url?.pathname.split("/").filter(Boolean).map(decoded) ?? [];
/** Where the files of the account begin. */
function homeOf({ transport }: OpenAccount): URL {
  const home = new URL(transport.files?.url ?? "");
  if (!home.pathname.endsWith("/")) home.pathname += "/";
  return home;
}

async function list({ path: given = "" }: { path?: string }, account: OpenAccount): Promise<CallToolResult> {
  const place = placeOf(given), dav = account.dav("files");
  const folder = { ...place, address: place.address && `${place.address}/` };
  const answer = await ask(dav, folder, "1").catch((error: unknown) => {
    throw error instanceof AccountError && error.code === "limit" ? new AccountError("limit", "This folder holds too many names to be listed.") : error;
  });
  if (answer.status !== 207) throw failed(answer, place);
  const at = new URL(folder.address, homeOf(account)), above = partsOf(at);
  const entries = await readEntries(answer);
  const inside = entries.flatMap((entry) => {
    const parts = partsOf(URL.parse(entry.href, at));
    // The folder itself is in its list too. Whatever lies elsewhere could not be fetched by its name.
    return parts.length === above.length + 1 && above.every((part, index) => part === parts[index]) ? [{ ...entry, name: parts.at(-1) as string }] : [];
  });
  if (!inside.length) {
    const [only] = entries;
    if (entries.length === 1 && only && !only.isFolder) throw new AccountError("invalid", `${place.shown} is a file. Fetch it with get_file.`);
    if (entries.length !== 1) throw new AccountError("refused", "The file server gave a list that cannot be read.");
    return text(`${place.shown || "The folder"} is empty.`);
  }
  inside.sort((a, b) => Number(b.isFolder) - Number(a.isFolder) || a.name.localeCompare(b.name, "en"));
  const lines = inside.slice(0, mostListed).map(({ name, isFolder, bytes, changed }) => {
    const shown = `${place.shown && `${place.shown}/`}${name}`.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ");
    const facts = isFolder ? [] : [bytes === null ? "" : sizeInWords(bytes), changed?.toISOString().slice(0, 10) ?? ""].filter(Boolean);
    return `${shown}${isFolder ? "/" : ""}${facts.length ? ` (${facts.join(", ")})` : ""}`;
  });
  if (inside.length > mostListed) lines.push(`There are ${inside.length - mostListed} more. Only ${mostListed} names are listed.`);
  return text(lines.join("\n"));
}

async function get({ path: given }: { path: string }, account: OpenAccount, { signal }: AccountTalk): Promise<CallToolResult> {
  const place = named(given), dav = account.dav("files");
  const { isFolder, bytes } = await mustBe(dav, place);
  // Many servers answer with a page about a folder, which is not what was asked for.
  if (isFolder) throw new AccountError("invalid", `${place.shown} is a folder. List it with list_files.`);
  const tooLarge = () => new AccountError("limit", `${place.shown} is larger than 25 MB, so it was not fetched.`);
  if (bytes !== null && bytes > largestFile) throw tooLarge();
  signal.throwIfAborted();
  const answer = await dav.request("GET", place.address, { limitBytes: largestFile }).catch((error: unknown) => { throw error instanceof AccountError && error.code === "limit" ? tooLarge() : error; });
  if (answer.status !== 200) throw failed(answer, place);
  return { content: [{ type: "resource", resource: { uri: `files:/${place.address}`, blob: answer.body.toString("base64"), mimeType: answer.headers.get("content-type") ?? "application/octet-stream" } }] };
}

type Handed = { path: string; file: { name: string; mediaType: string; data: string }; replace?: boolean };
/** The card came before this: whoever hands over a file is asked each time. */
async function put({ path: given, file, replace = false }: Handed, account: OpenAccount, { signal }: AccountTalk): Promise<CallToolResult> {
  const place = named(given), dav = account.dav("files");
  const there = await look(dav, place);
  if (there?.isFolder) throw new AccountError("invalid", `${place.shown} is a folder. Give the path with the name of the file at its end.`);
  if (there && !replace) throw new AccountError("refused", `There is already a file at ${place.shown}. It was not changed. Choose another name, or call this again with replace set to true if the user wants it replaced.`);
  signal.throwIfAborted();
  const answer = await dav.request("PUT", place.address, { headers: { "content-type": file.mediaType, ...(!replace && { "if-none-match": "*" }) }, body: Buffer.from(file.data, "base64") });
  if (![200, 201, 204].includes(answer.status)) throw failed(answer, place);
  return text(there ? `Replaced ${place.shown}.` : `Stored as ${place.shown}.`);
}

async function makeFolder({ path: given }: { path: string }, account: OpenAccount): Promise<CallToolResult> {
  const place = named(given);
  const answer = await account.dav("files").request("MKCOL", `${place.address}/`);
  if (answer.status === 405) throw isTaken(place.shown);
  if (answer.status !== 201) throw failed(answer, place);
  return text(`Made the folder ${place.shown}.`);
}

async function move({ from, to }: { from: string; to: string }, account: OpenAccount, { signal }: AccountTalk): Promise<CallToolResult> {
  const [source, target] = [named(from), named(to)], dav = account.dav("files");
  const { isFolder } = await mustBe(dav, source);
  if (await look(dav, target)) throw isTaken(target.shown);
  signal.throwIfAborted();
  // Some servers know a folder only by the slash at its end.
  const end = isFolder ? "/" : "";
  const answer = await dav.request("MOVE", `${source.address}${end}`, { headers: { destination: new URL(`${target.address}${end}`, homeOf(account)).href, overwrite: "F" } });
  // 207 says that a part of a folder stayed behind.
  if (answer.status === 207) throw new AccountError("refused", `Not all of ${source.shown} could be moved. Look at both places with list_files.`);
  if (answer.status !== 201 && answer.status !== 204) throw failed(answer, target);
  return text(`Moved ${source.shown} to ${target.shown}.`);
}

const looking = { part: "files", looks: true, quiet: true, asksItself: false } as const;
const changing = { part: "files", looks: false, quiet: false, asksItself: false } as const;
export const fileTools: AccountTool[] = [
  { ...looking, name: "list_files", description: "Lists a folder of the user's files.", parameters: z.object({ path: path.optional().describe("The folder, like Documents/2026. Left out: the topmost one") }), run: list },
  { ...looking, name: "get_file", description: "Fetches a file, so that it can be read.", parameters: z.object({ path: path.describe("As list_files shows it") }), run: get },
  {
    ...changing, name: "put_file", description: "Stores a file in the user's files. With replace it takes the place of the file that is there.",
    parameters: z.object({
      path: path.describe("Where to, with the name of the file"),
      file: z.object({ name: z.string(), mediaType: z.string(), data: z.string() }).meta({ "x-nh-file": true }),
      replace: z.boolean().optional().describe("Only when the user wants the file there replaced"),
    }), run: put,
  },
  { ...changing, name: "make_folder", description: "Makes a folder in the user's files.", parameters: z.object({ path }), run: makeFolder },
  { ...changing, name: "move_file", description: "Moves or renames a file or folder in the user's files. It never replaces another.", parameters: z.object({ from: path, to: path.describe("The whole new path, with the name") }), run: move },
];
