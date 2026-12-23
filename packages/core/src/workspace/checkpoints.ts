import { existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { FileChange } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import { temporaryGlob } from "./files.ts";
import { runConfined } from "./programs.ts";

const largestTotal = 2 * 1024 ** 3;
/** Hooks, filters and helpers named in a repository's own config never run. */
const git = ["git", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "core.autocrlf=false", "-c", "core.safecrlf=false", "-c", "core.attributesFile=/dev/null", "-c", "gc.auto=0", "-c", "core.quotepath=false"];
const quote = (text: string) => `'${text.replace(/'/g, "'\\''")}'`;

/** A snapshot's id, or why there is none. */
export type Taken = { snapshot: string } | { missed: "too-large" | "failed"; reason: string };
class SnapshotError extends UserError {
  readonly reason: string;
  constructor(reason: string) { super("unavailable", `The workspace could not be snapshotted: ${reason}`); this.reason = reason; }
}

/** Snapshots of a workspace in a git store of their own, outside the workspace, honouring its ignore rules. */
export class Checkpoints {
  /** One git command at a time for each store: pruning must not see a snapshot half written. */
  static readonly #turns = new Map<string, Promise<unknown>>();
  readonly #workspace: string;
  readonly #store: string;
  constructor(workspaceFolder: string, storeFolder: string) { this.#workspace = workspaceFolder; this.#store = storeFolder; }

  #run(script: string, writable: boolean, maxBytes = 64 * 1024 * 1024): Promise<string> {
    const turn = (Checkpoints.#turns.get(this.#store) ?? Promise.resolve()).catch(() => undefined).then(() => this.#runNow(script, writable, maxBytes));
    Checkpoints.#turns.set(this.#store, turn);
    const done = () => { if (Checkpoints.#turns.get(this.#store) === turn) Checkpoints.#turns.delete(this.#store); };
    turn.then(done, done);
    return turn;
  }
  /** A file that is being written may be gone before git has read it, and git then takes nothing at all. So such names are left out. */
  async #runNow(script: string, writable: boolean, maxBytes: number): Promise<string> {
    mkdirSync(this.#store, { recursive: true, mode: 0o700 });
    const result = await runConfined(
      [{ host: this.#workspace, inside: "/workspace", writable }, { host: this.#store, inside: "/shadow", writable: true }],
      ["/bin/bash", "-c", `set -eo pipefail; g() { ${git.map(quote).join(" ")} --git-dir=/shadow/store --work-tree=/workspace "$@"; }; [ -d /shadow/store ] || g init -q; mkdir -p /shadow/store/info; echo ${quote(temporaryGlob)} > /shadow/store/info/exclude; ${script}`],
      { timeoutMs: 300_000, maxBytes });
    if (result.exitCode !== 0) throw new SnapshotError(result.output.trim().slice(-400) || (result.timedOut ? "it took too long" : "git gave no reason"));
    return result.output;
  }
  async take(): Promise<Taken> {
    const script = `total=$( (g ls-files -z --others --exclude-standard; g ls-files -z) | xargs -0 -r stat -c %s -- 2>/dev/null | awk '{s+=$1} END {print s+0}'); [ "$total" -lt ${largestTotal} ] || { echo OVER; exit 0; }; g add -A . >/dev/null 2>&1 || true; tree=$(g write-tree 2>/dev/null) || { rm -f /shadow/store/index; g add -A . >/dev/null 2>&1 || true; tree=$(g write-tree); }; id=$(g commit-tree "$tree" -m checkpoint); g update-ref refs/checkpoints/$id $id; echo $id`;
    let last: string;
    try { last = (await this.#run(script, false)).trim().split("\n").at(-1) ?? ""; } catch (error) {
      return { missed: "failed", reason: error instanceof SnapshotError ? error.reason : error instanceof Error ? error.message : String(error) };
    }
    if (last === "OVER") return { missed: "too-large", reason: "The workspace is larger than 2 GB." };
    return /^[0-9a-f]{40}$/.test(last) ? { snapshot: last } : { missed: "failed", reason: "git named no snapshot" };
  }
  /** Everything that differs between a snapshot and the files now. */
  async changes(snapshot: string): Promise<FileChange[]> {
    if (!existsSync(join(this.#store, "store"))) return [];
    const output = await this.#run(`g add -A . >/dev/null 2>&1 || true; g diff --cached --no-renames --no-ext-diff --no-textconv --numstat -z ${snapshot}; printf '\\n====\\n'; g diff --cached --no-renames --no-ext-diff --no-textconv --no-color ${snapshot}`, false);
    const split = output.indexOf("\n====\n");
    const patches = new Map(output.slice(split + 6).split(/^(?=diff --git )/m).filter(Boolean).map((patch) => {
      const path = /^\+\+\+ b\/(.*?)\t?$/m.exec(patch)?.[1] ?? /^--- a\/(.*?)\t?$/m.exec(patch)?.[1] ?? /^diff --git a\/(.*) b\/\1$/m.exec(patch)?.[1] ?? "";
      return [path, patch] as const;
    }));
    return output.slice(0, split).split("\0").filter(Boolean).map((line) => {
      const [added = "0", removed = "0", path = ""] = line.split("\t");
      const patch = patches.get(path) ?? "";
      const binary = added === "-";
      return { path, binary, added: Number(added) || 0, removed: Number(removed) || 0, status: /^new file mode/m.test(patch) ? "added" as const : /^deleted file mode/m.test(patch) ? "deleted" as const : "modified" as const, diff: binary ? "" : patch.slice(0, 400_000) };
    });
  }
  /** Puts every file the snapshots cover back as it was, removing ones made since. Ignored files are left alone. */
  async restore(snapshot: string): Promise<void> { await this.#run(`g add -A . >/dev/null 2>&1 || true; g read-tree -u --reset ${snapshot}`, true); }
  async restoreFile(snapshot: string, path: string): Promise<void> {
    await this.#run(`if g cat-file -e ${snapshot}:${quote(path)} 2>/dev/null; then g checkout -q ${snapshot} -- ${quote(`:(literal)${path}`)}; else rm -f -- ${quote(`/workspace/${path}`)}; fi`, true);
  }
  /** Forgets snapshots that are too old, and frees their space. Each stands alone, so the others are untouched. */
  async forget(snapshots: string[]): Promise<void> {
    if (!this.exists) return;
    await this.#run(`${snapshots.filter((id) => /^[0-9a-f]{40}$/.test(id)).map((id) => `g update-ref -d refs/checkpoints/${id}`).join("; ") || "true"}; g prune --expire=now`, false);
  }
  get exists(): boolean { return statSync(join(this.#store, "store"), { throwIfNoEntry: false }) !== undefined; }
}
