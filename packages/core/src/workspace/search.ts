import { join, matchesGlob } from "node:path";
import { Worker } from "node:worker_threads";
import { UserError } from "../errors.ts";
import type { SearchHits } from "./workspace.ts";

/** Folders that some storage systems make beside a person's own: small pictures, deleted files and older versions. */
export const madeByStorage: readonly string[] = ["@eaDir", "#recycle", "#snapshot"];
/**
 * "stamps" gives every wanted file as a `FileStamp` in JSON, and folders that could not be opened without a stamp.
 * `folder` is relative to `root`, a folder on this machine; "" is the root itself. `passedOver` names folders that are not looked into. With `file`, `folder` is
 * one file, and only it is searched. `leftOut` is a regular expression for the folded names of files that are only counted. Or the names are known already.
 */
export type SearchAsk = { mode: "names" | "content" | "stamps"; pattern: string; limit: number } & ({ root: string; folder: string; passedOver?: readonly string[]; file?: boolean; leftOut?: string } | { names: string[] });
export type FileStamp = [path: string, stamp: string | null];
export type SearchCut = "" | "time" | "files";
/** What the thread sends: each hit as soon as it is found, then one of the others. */
export type SearchMessage = { hit: string } | { leftOut: string } | { hits: string[] } | { done: SearchCut } | { wrong: true };

/** Why a search did not look at everything, in words, or "". */
export const cutInWords = (cut: SearchCut, stopped: boolean): string =>
  cut === "time" ? "[Stopped after 10 seconds. Give a path or a simpler pattern.]" : cut === "files" ? "[Only the first 50,000 files were searched. Give a path.]" : stopped ? "[Stopped before everything was searched.]" : "";

const longestMs = 10_000;
const mostAtOnce = 2;
let running = 0;
const waiting: (() => void)[] = [];
/** Starts what waits, as far as there is room. */
function next(): void { while (running < mostAtOnce && waiting.length) { running++; waiting.shift()?.(); } }

export const isGlob = (pattern: string): boolean => pattern !== "*" && /[*?[{]/.test(pattern);
/** Whether a name is wanted. A glob can take for ever, so it is tried only in the thread. */
export function nameTest(pattern: string): (name: string) => boolean {
  if (!pattern || pattern === "*") return () => true;
  if (isGlob(pattern)) {
    const glob = pattern.includes("/") ? pattern.replace(/^\.?\//, "") : `**/${pattern}`;
    return (name) => matchesGlob(name, glob);
  }
  const wanted = pattern.toLowerCase();
  return (name) => name.toLowerCase().includes(wanted);
}

/**
 * Searches in a thread of its own, because a pattern can take for ever and would hold up everyone on the
 * server. The thread is ended after 10 seconds, or at once by `signal`; what it found until then is given.
 * `cut` says why the search ended early, and `leftOut` how many files it passed over by their names, where that was asked for.
 */
export function searchInWorker(ask: SearchAsk, signal: AbortSignal): Promise<SearchHits & { cut: SearchCut; leftOut?: number }> {
  return new Promise((resolve, reject) => {
    const hits: string[] = [];
    let leftOut = 0;
    const finish = (cut: SearchCut) => resolve({ hits: hits.slice(0, ask.limit), more: hits.length > ask.limit, cut, ...(leftOut ? { leftOut } : {}) });
    if (signal.aborted) return finish("");
    const start = () => {
      signal.removeEventListener("abort", leave);
      let worker: Worker;
      try { worker = new Worker(join(import.meta.dirname, "search-worker.ts"), { workerData: ask, resourceLimits: { maxOldGenerationSizeMb: 512 } }); }
      catch (error) { running--; reject(error); return; }
      const end = () => { clearTimeout(timer); signal.removeEventListener("abort", stop); void worker.terminate(); };
      const stop = () => { end(); finish(""); };
      const fail = () => { end(); reject(new UserError("invalid", "This search could not be finished. Give a path or a simpler pattern.")); };
      const timer = setTimeout(() => { end(); finish("time"); }, longestMs);
      signal.addEventListener("abort", stop, { once: true });
      worker.on("message", (message: SearchMessage) => {
        if ("hit" in message) { hits.push(message.hit); return; }
        if ("leftOut" in message) { leftOut++; return; }
        if ("hits" in message) { for (const each of message.hits) hits.push(each); return; }
        end();
        if ("done" in message) finish(message.done);
        else reject(new UserError("invalid", "That pattern is not a valid regular expression."));
      });
      // Too much memory, or a pattern too large to be tried.
      worker.once("error", fail);
      // Only a thread that is really gone makes room for the next.
      worker.once("exit", () => { fail(); running--; next(); });
    };
    const leave = () => { waiting.splice(waiting.indexOf(start), 1); finish(""); };
    signal.addEventListener("abort", leave, { once: true });
    waiting.push(start);
    next();
  });
}
