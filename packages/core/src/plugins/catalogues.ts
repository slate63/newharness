/** Lists of plugins: one file in a repository, which people add themselves. Reading one fetches nothing else and installs nothing. */
import type { Catalogue, CatalogueEntry } from "@newharness/protocol";
import { notFound, UserError } from "../errors.ts";
import { gitHosts } from "../git-hosts/index.ts";
import type { Services } from "../server/services.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";
import { addTheFile, commitAt, longestFetchMs, placeAt } from "./fetch.ts";

const files = [".agents/plugins/marketplace.json", ".claude-plugin/marketplace.json"];
const mostBytes = 2_000_000, mostEntries = 500, mostLists = 20, readAgainMs = 3_600_000;
const byProgram = "This plugin is installed by running a program, which this app does not do.";
const unclear = "This list names a place for it that this app cannot read.";
type Body = Pick<Catalogue, "title" | "readAt" | "problem"> & { entries: CatalogueEntry[] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const line = (value: unknown, most: number): string => (typeof value === "string" ? value.replace(/[\s\p{C}]+/gu, " ").trim().slice(0, most) : "");
const pathOf = (value: unknown): string | undefined => {
  const steps = typeof value === "string" ? value.split("/").filter((step) => step !== "" && step !== ".") : undefined;
  return steps?.every((step) => step !== ".." && !/[\\\p{C}]/u.test(step)) ? steps.map(encodeURIComponent).join("/") : undefined;
};
/** An address that `placeAt` understands. A branch with a slash in its name cannot be told from a folder. */
function addressOf(repository: string, ref: unknown, folder: string | undefined, list: string): string | undefined {
  const url = URL.parse(repository.replace(/\.git$/, ""));
  // Without encryption a list leads only to where it lies itself.
  if (!url || !(url.protocol === "https:" || url.origin === URL.parse(list)?.origin) || folder === undefined || (ref !== undefined && ref !== null && typeof ref !== "string")) return undefined;
  const base = `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  if (!folder) return ref ? `${base}#${encodeURIComponent(ref)}` : base;
  return ref?.includes("/") ? undefined : `${base}/tree/${encodeURIComponent(ref || "HEAD")}/${folder}`;
}
/** Reads such a file. `repository` is the one it lies in, for the plugins that lie there too. */
export function readList(text: string, repository: string, ref: string | null): Pick<Body, "title" | "entries"> {
  let parsed: unknown;
  try { parsed = JSON.parse(text.replace(/^\uFEFF/, "")); } catch { throw new UserError("invalid", "The list of plugins in this repository could not be read."); }
  if (!isRecord(parsed) || !Array.isArray(parsed.plugins)) throw new UserError("invalid", "The list of plugins in this repository could not be read.");
  if (parsed.plugins.length > mostEntries) throw new UserError("invalid", `This list has more than ${mostEntries} plugins, which is too many to show.`);
  const { metadata } = parsed, root = isRecord(metadata) ? line(metadata.pluginRoot, 300) : "";
  const entries = parsed.plugins.filter(isRecord).map((entry): CatalogueEntry => {
    const { source } = entry, kind = isRecord(source) ? String(source.source ?? source.type ?? "") : "";
    const needs = Array.isArray(entry.dependencies) ? entry.dependencies.map((each) => line(isRecord(each) ? each.name : each, 60)).filter(Boolean).slice(0, 10) : [];
    const about = [line(entry.description, 500), needs.length ? `It needs: ${needs.join(", ")}.` : ""].filter(Boolean).join(" ");
    const its = { name: line(entry.name, 80) || "?", about };
    if (kind === "npm" || kind === "command") return { ...its, url: null, why: byProgram };
    let url: string | undefined;
    if (typeof source === "string") url = /^https:\/\//.test(source) ? addressOf(source, undefined, "", repository) : addressOf(repository, ref ?? undefined, pathOf(source.includes("/") || !root ? source : `${root}/${source}`), repository);
    else if (isRecord(source)) {
      const at = source.sha ?? source.commit ?? source.ref;
      const address = kind === "github" ? `https://github.com/${line(source.repo, 200)}` : line(source.url ?? "", 1000).replace(/^(?!https?:)([\w.-]+\/[\w.-]+)$/, "https://github.com/$1");
      url = kind === "local" ? addressOf(repository, ref ?? undefined, pathOf(source.path), repository) : address ? addressOf(address, at, source.path === undefined ? "" : pathOf(source.path), repository) : undefined;
    }
    return url ? { ...its, url, why: "" } : { ...its, url: null, why: unclear };
  });
  return { title: line(parsed.title ?? (isRecord(parsed.interface) ? parsed.interface.displayName : undefined) ?? parsed.name, 80), entries };
}

export class Catalogues {
  readonly #s: Services;
  constructor(services: Services) { this.#s = services; }
  #shown({ id, url, body }: Record<string, unknown>): Catalogue & Pick<Body, "entries"> { return { id: String(id), url: String(url), ...(JSON.parse(String(body)) as Body) }; }
  #get(space: UserSpace, id: string) { const row = space.db.get("SELECT * FROM catalogues WHERE id = ?", id); if (!row) throw notFound("list"); return this.#shown(row); }
  list(space: UserSpace): Catalogue[] { return space.db.all("SELECT * FROM catalogues ORDER BY url").map((row) => { const { entries: _entries, ...shown } = this.#shown(row); return shown; }); }

  async #fetch(space: UserSpace, address: string): Promise<Pick<Body, "title" | "entries">> {
    const place = placeAt(this.#s, address), signal = AbortSignal.timeout(longestFetchMs);
    if (place.kind !== "repository") throw new UserError("invalid", addTheFile);
    const { repository, ref } = place, commit = await commitAt(this.#s, space, place, signal);
    for (const path of files) {
      const found = await gitHosts(this.#s).file(space, repository, commit, path, { mostBytes, purpose: "plugin", signal });
      if (found) return readList(Buffer.from(found).toString("utf8"), `${repository.address}/${repository.path}`, ref);
    }
    throw new UserError("not-found", "There is no list of plugins in this repository.");
  }
  #write(space: UserSpace, id: string, body: Body): void {
    const text = JSON.stringify(body);
    space.db.run("UPDATE catalogues SET version = version + 1, hash = ?, updated_at = ?, body = ? WHERE id = ?", sha256(text), now(), text, id);
  }
  /** Adds one, once it could be read. */
  async save(space: UserSpace, address: string): Promise<Catalogue> {
    const url = address.trim(), there = this.list(space);
    const known = there.find((each) => each.url === url);
    if (!known && there.length >= mostLists) throw new UserError("refused", `There can be ${mostLists} lists. Remove one first.`);
    const { title, entries } = await this.#fetch(space, url);
    const text = JSON.stringify({ title: title || url, readAt: now(), problem: "", entries } satisfies Body);
    space.db.run("INSERT INTO catalogues (id, version, hash, updated_at, url, body) VALUES (?, 1, ?, ?, ?, ?) ON CONFLICT (url) DO UPDATE SET version = catalogues.version + 1, hash = excluded.hash, updated_at = excluded.updated_at, body = excluded.body", newId(), sha256(text), now(), url, text);
    return this.list(space).find((each) => each.url === url) as Catalogue;
  }
  /** What the list says. It is read again at most once an hour. When that fails, the last one still counts. */
  async read(space: UserSpace, id: string): Promise<CatalogueEntry[]> {
    const has = this.#get(space, id);
    if (has.readAt && Date.now() - Date.parse(has.readAt) < readAgainMs) return has.entries;
    let next: Body;
    try { const { title, entries } = await this.#fetch(space, has.url); next = { title: title || has.url, readAt: now(), problem: "", entries }; } catch (error) {
      if (!(error instanceof UserError)) throw error;
      next = { title: has.title, readAt: now(), problem: error.message, entries: has.entries };
    }
    this.#write(space, id, next);
    return next.entries;
  }
  delete(space: UserSpace, id: string): void { this.#get(space, id); space.db.run("DELETE FROM catalogues WHERE id = ?", id); }
}
