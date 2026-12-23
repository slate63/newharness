/**
 * What another app on the device shares with this one. The worker takes it and sends the browser to a page with a mark in its address; only the page
 * that holds the mark can take it. It lies in a cache of its own meanwhile. No address leads there: the worker answers for none of these.
 */

export const sharedCache = "shared";
/** The name of the mark in the page's address. */
export const sharedMark = "shared";
/** How long it waits for its page, in milliseconds. */
export const keptFor = 10 * 60_000;
const maxFiles = 20;
const maxBytes = 100 * 1024 * 1024;
/** A longer address is no use to anyone, and could carry a whole text. */
const longestLink = 2_000;

export type Shared = { files: File[]; link: string };
type Note = { at: number } & ({ tooMuch: true } | { tooMuch?: never; link: string; files: { name: string; type: string }[] });

/**
 * Whether another site's page sent this. One that hides where it is looks the same as the device itself, so the page checks once more that it is
 * the installed app.
 */
export function fromElsewhere({ headers, referrer }: Pick<Request, "headers" | "referrer">, own: string): boolean {
  const from = [headers.get("origin") ?? "null", URL.canParse(referrer) ? new URL(referrer).origin : "null"];
  return from.some((origin) => origin !== "null" && origin !== own);
}

/** The link as the browser would write it, or nothing for words that are more than a link or that hide where it leads. */
function linkIn(words: string): string {
  if (/\s/.test(words) || !URL.canParse(words)) return "";
  const { protocol, username, password, href } = new URL(words);
  return ["https:", "http:"].includes(protocol) && !username && !password && href.length <= longestLink ? href : "";
}

/** The files to attach and the link for the message box, or null when it is too much. All other words become a file, because the person did not write them. */
export function sortOut(form: FormData): Shared | null {
  const [title, text, url] = ["title", "text", "url"].map((name) => { const value = form.get(name); return typeof value === "string" ? value.trim() : ""; }) as [string, string, string];
  // A form without files sends an empty one that has no name.
  const files = form.getAll("files").filter((each): each is File => typeof each !== "string" && (each.name !== "" || each.size > 0));
  // Android puts a link where the text belongs.
  const link = linkIn(url) || linkIn(text);
  const others = [text, url].filter((words) => words && (!link || linkIn(words) !== link));
  // The title of a page or a picture alone says nothing that is not there already.
  if (title && (others.length || (!link && !files.length))) others.unshift(title);
  if (others.length) files.push(new File([[...new Set(others)].join("\n\n")], "Shared text.txt", { type: "text/plain" }));
  return files.length > maxFiles || files.reduce((sum, { size }) => sum + size, 0) > maxBytes ? null : { files, link };
}

const placeOf = (id: string): string => `/share/${encodeURIComponent(id)}`;

/** Keeps it for the page and returns the mark. Only the last thing shared waits, so that nobody can fill the device. */
export async function keepShared(form: FormData, now: number): Promise<string> {
  const id = crypto.randomUUID();
  const sorted = sortOut(form);
  await caches.delete(sharedCache);
  const cache = await caches.open(sharedCache);
  const note: Note = sorted ? { at: now, link: sorted.link, files: sorted.files.map(({ name, type }) => ({ name, type })) } : { at: now, tooMuch: true };
  // The note comes first, or `dropOld` could take files that are still coming for what is left of old ones.
  await cache.put(placeOf(id), new Response(JSON.stringify(note)));
  for (const [index, file] of (sorted?.files ?? []).entries()) await cache.put(`${placeOf(id)}/${index}`, new Response(file));
  return id;
}

/** Looking for something must not make the cache, or it would be there after signing out. */
const opened = async (): Promise<Cache | null> => ((await caches.has(sharedCache)) ? caches.open(sharedCache) : null);
const noteIn = async (cache: Cache | null, address: string): Promise<Note | null> => { const found = await cache?.match(address); return found ? await found.json() as Note : null; };
/** What is left of its time. Nothing also when the clock was set back, because then nobody knows. */
const leftOf = ({ at }: Note, now: number): number => (now < at ? 0 : Math.max(0, at + keptFor - now));

/** How long it still waits, in milliseconds. */
export async function waitsFor(id: string, now: number): Promise<number> {
  const note = await noteIn(await opened(), placeOf(id));
  return note ? leftOf(note, now) : 0;
}

/** Takes it out, so that nothing stays behind. Null when there is nothing any more. */
export async function takeKept(id: string, now: number): Promise<Shared | "too-much" | null> {
  const cache = await opened();
  const note = await noteIn(cache, placeOf(id));
  if (!cache || !note) return null;
  try {
    if (leftOf(note, now) === 0) return null;
    if (note.tooMuch) return "too-much";
    const files = await Promise.all(note.files.map(async ({ name, type }, index) => {
      const found = await cache.match(`${placeOf(id)}/${index}`);
      if (!found) throw new Error("A shared file is gone.");
      return new File([await found.arrayBuffer()], name, { type });
    }));
    return { files, link: note.link };
  } finally { await caches.delete(sharedCache); }
}

/** Deletes what waits for this mark, or whatever waits. */
export async function dropShared(id?: string): Promise<void> {
  if (id === undefined || await noteIn(await opened(), placeOf(id))) await caches.delete(sharedCache);
}

/** Deletes what nobody took in time. */
export async function dropOld(now: number): Promise<void> {
  const cache = await opened();
  if (!cache) return;
  const notes = await Promise.all((await cache.keys()).map(({ url }) => new URL(url).pathname).filter((path) => path.split("/").length === 3).map((path) => noteIn(cache, path)));
  if (!notes.some((note) => note && leftOf(note, now) > 0)) await caches.delete(sharedCache);
}
