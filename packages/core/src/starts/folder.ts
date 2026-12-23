import type { Start } from "@newharness/protocol";
import { notFound, UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import { sha256 } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";
import { workFiles } from "../workfiles/workfiles.ts";
import { type FileStamp, madeByStorage, searchInWorker } from "../workspace/search.ts";
import type { Looked, News, WatchSource } from "./watcher.ts";

type State = {
  /** Size and time of each file, as they were when work last started. */
  files: [path: string, stamp: string][];
  /** What has changed since, as a hash, and when it was first seen like that. */
  open?: { mark: string; since: number };
};
type Change = { path: string; stamp: string | null; event: string };
type Needs = Pick<Services, "spaces" | "workspaceManager">;

const mostFiles = 20_000, mostNamed = 200;
const tooMany = "That is too many files to watch. Choose a smaller pattern.";

const whenOf = ({ when }: Pick<Start, "when">) => { if (when.kind !== "files") throw new Error("Not a folder."); return when; };

/** Every file that fits the pattern, and the folders that could not be read. */
async function filesIn(host: string, pattern: string, signal: AbortSignal): Promise<{ files: Map<string, string>; closed: string[] }> {
  const { hits, more, cut } = await searchInWorker({ mode: "stamps", pattern, limit: mostFiles, root: host, folder: "", passedOver: madeByStorage }, signal);
  // An end before the last file would look as if the others were gone.
  if (signal.aborted) throw new UserError("unavailable", "The server is stopping.");
  if (cut === "time") throw new UserError("unavailable", "Looking through this folder takes too long.");
  if (more || cut === "files") throw new UserError("invalid", tooMany);
  const stamps = hits.map((hit) => JSON.parse(hit) as FileStamp), closed = stamps.flatMap(([path, stamp]) => (stamp === null ? [path] : []));
  if (closed.includes("")) throw new UserError("unavailable", "The server cannot read this folder.");
  return { files: new Map(stamps.flatMap(([path, stamp]) => (stamp === null ? [] : [[path, stamp] as const]))), closed };
}

/**
 * Leaves out what the app itself wrote, or its work would start itself. In a folder that others write to as well, that is what a file tool of anybody's
 * assistant left there; commands only read there. Into a workspace that the server keeps, only the person and the app write, and commands and git leave
 * no word of what they did: there only what the person changed counts.
 */
async function byOthers({ spaces, workspaceManager: manager }: Needs, space: UserSpace, id: string, changes: readonly Change[]): Promise<Change[]> {
  if (!changes.length) return [];
  const paths = changes.map(({ path }) => path), work = workFiles({ spaces }), offered = manager.offeredName(space, id);
  const people = offered === undefined ? [] : (manager.offered?.people(offered) ?? []);
  const places = offered === undefined ? [{ space, id }] : people.flatMap((person) => { const theirs = spaces.get(person), its = manager.offeredId(theirs, offered); return its === undefined ? [] : [{ space: theirs, id: its }]; });
  const known = places.map((place) => work.lastOf(place.space, place.id, paths)), files = manager.files(space, id);
  const left: Change[] = [];
  for (const change of changes) {
    const wanted = offered === undefined ? "person" : "assistant";
    const last = known.flatMap((each) => { const row = each.get(change.path); return row?.by === wanted ? [row.after] : []; });
    const now = last.length && change.stamp !== null ? await files.hash(`/workspace/${change.path}`) : null;
    if (last.includes(now) === (offered === undefined)) left.push(change);
  }
  return left;
}

const newsOf = (changes: readonly Change[], since: number): News[] => {
  const news = changes.slice(0, mostNamed).map(({ path, stamp, event }) => ({ key: sha256(`${path}\n${stamp}\n${since}`), event, title: path, author: "", address: "", text: "" }));
  const more = changes.length - news.length;
  return more > 0 ? [...news, { key: sha256(`more\n${since}`), event: "File changed", title: `${more} more files`, author: "", address: "", text: "" }] : news;
};

/** Compares the files of a workspace with how they were. `closing` ends what runs when the server stops. */
export function folderSource(services: Needs, closing: AbortSignal): WatchSource {
  const { workspaceManager: manager } = services;
  return {
    host: () => null,
    async refuse(space, start) {
      const { workspaceId, pattern } = whenOf(start);
      if (!manager.has(space, workspaceId)) throw notFound("workspace");
      await filesIn(manager.rootFor(space, workspaceId).host, pattern, closing);
    },
    async look(space, start, kept): Promise<Looked> {
      const { workspaceId, pattern, settleSeconds } = whenOf(start), state = kept as State | null;
      const same = { state, private: true, news: [] };
      if (!manager.has(space, workspaceId)) return { ...same, gone: "Its workspace was deleted." };
      let host: string;
      // Its disk can be away, or the folder is not offered to this person now.
      try { ({ host } = manager.rootFor(space, workspaceId)); } catch (error) { if (error instanceof UserError) return { ...same, held: error.message }; throw error; }
      const { files, closed } = await filesIn(host, pattern, closing);
      if (!state) return { ...same, state: { files: [...files] } satisfies State };
      const before = new Map(state.files);
      // What lies in a folder that cannot be read now has not gone.
      for (const [path, stamp] of before) if (closed.some((folder) => path.startsWith(`${folder}/`))) files.set(path, stamp);
      const changes: Change[] = [
        ...[...files].flatMap(([path, stamp]) => (before.get(path) === stamp ? [] : [{ path, stamp, event: before.has(path) ? "File changed" : "File added" }])),
        ...[...before.keys()].flatMap((path) => (files.has(path) ? [] : [{ path, stamp: null, event: "File deleted" }])),
      ];
      if (!changes.length) return state.open ? { ...same, state: { files: state.files } satisfies State } : same;
      const others = await byOthers(services, space, workspaceId, changes);
      if (!others.length) return { ...same, state: { files: [...files] } satisfies State };
      // The app's own changes are taken in at once. The others wait until nothing has changed for a while.
      const waiting = new Set(others.map(({ path }) => path));
      const taken = [...[...files].filter(([path]) => !waiting.has(path)), ...[...before].filter(([path]) => waiting.has(path))];
      const mark = sha256(JSON.stringify(others)), now = Date.now(), since = state.open?.mark === mark ? state.open.since : now;
      if (now - since < settleSeconds * 1000) return state.open?.mark === mark && others.length === changes.length ? same : { ...same, state: { files: taken, open: { mark, since } } satisfies State };
      return { state: { files: [...files] } satisfies State, private: true, news: newsOf(others, now) };
    },
  };
}
