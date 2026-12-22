import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, renameSync, rmSync, statfsSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import type { Download } from "@newharness/protocol";
import type { CatalogueEntry, Fetch } from "@newharness/runtime";
import { UserError } from "../errors.ts";
import type { Database } from "../storage/database.ts";
import { newId } from "../storage/ids.ts";

/** Where model files come from. The download screen names it before anything is fetched. */
export const downloadHosts = ["huggingface.co", "*.huggingface.co", "*.hf.co"];

type Active = { download: Download; abort: AbortController };

export class Downloads {
  readonly #db: Database;
  readonly #folder: string;
  readonly #fetch: Fetch;
  readonly #changed: (download: Download) => void;
  readonly #active = new Map<string, Active>();
  /** Told when the set of running downloads changes, so the network route is open only while one runs. */
  onActivity: () => Promise<void> = async () => {};
  onInstalled: () => void = () => {};

  constructor(db: Database, folder: string, fetch: Fetch, changed: (download: Download) => void) {
    this.#db = db;
    this.#folder = folder;
    this.#fetch = fetch;
    this.#changed = changed;
    for (const download of this.list()) if (download.state === "running" || download.state === "checking") this.#save({ ...download, state: "paused", problem: "The server restarted. Resume to continue." });
  }
  get running(): boolean { return this.#active.size > 0; }
  list(): Download[] { return this.#db.all("SELECT body FROM downloads ORDER BY id").map((row) => JSON.parse(String(row.body)) as Download); }
  #save(download: Download): void {
    this.#db.run("INSERT INTO downloads VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body = excluded.body", download.id, JSON.stringify(download));
    this.#changed(download);
  }
  #partial(file: string): string { return join(this.#folder, `${file}.part`); }

  start(entry: CatalogueEntry, token?: string): Download {
    if (existsSync(join(this.#folder, entry.file))) throw new UserError("conflict", `${entry.file} is already in the models volume.`);
    const previous = this.list().find((download) => download.file === entry.file);
    if (previous && this.#active.has(previous.id)) return previous;
    mkdirSync(this.#folder, { recursive: true });
    const received = existsSync(this.#partial(entry.file)) ? statSync(this.#partial(entry.file)).size : 0;
    const disk = statfsSync(this.#folder);
    const free = disk.bavail * disk.bsize;
    if (free < entry.bytes - received + 1e9) throw new UserError("unavailable", `The models volume has ${(free / 1e9).toFixed(1)} GB free; ${entry.name} needs ${((entry.bytes - received + 1e9) / 1e9).toFixed(1)} GB. Free some space first.`);
    const download: Download = { id: previous?.id ?? newId(), file: entry.file, bytes: entry.bytes, received, state: "running", problem: null };
    const active = { download, abort: new AbortController() };
    this.#active.set(download.id, active);
    this.#save(download);
    void this.#run(active, entry, token).finally(() => { this.#active.delete(download.id); void this.onActivity(); });
    return download;
  }

  async #run(active: Active, entry: CatalogueEntry, token?: string): Promise<void> {
    const { signal } = active.abort;
    const update = (change: Partial<Download>) => { active.download = { ...active.download, ...change }; this.#save(active.download); };
    const partial = this.#partial(entry.file);
    try {
      await this.onActivity();
      let url = `https://huggingface.co/${entry.repository}/resolve/main/${entry.file}`;
      for (let attempt = 0; active.download.received < entry.bytes; attempt++) {
        if (attempt > 20) throw new Error("the connection kept dropping");
        try {
          let response: Response | undefined;
          for (let hop = 0; hop < 6; hop++) {
            const own = new URL(url).hostname === "huggingface.co";
            response = await this.#fetch(url, { signal, headers: { range: `bytes=${active.download.received}-`, ...(token && own ? { authorization: `Bearer ${token}` } : {}) } });
            const next = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
            if (!next) break;
            await response.body?.cancel();
            url = new URL(next, url).href;
          }
          if (response?.status === 401 || response?.status === 403) throw new UserError("refused", "The publisher requires you to accept its terms. Do that on the model's page, then paste an access token.");
          if (!response?.body || (response.status !== 206 && response.status !== 200)) throw new Error(`the download host answered ${response?.status}`);
          if (response.status === 200) active.download.received = 0;
          const file = await open(partial, active.download.received ? "r+" : "w");
          let shown = Date.now();
          try {
            for await (const chunk of response.body) {
              await file.write(chunk, 0, chunk.length, active.download.received);
              active.download.received += chunk.length;
              if (Date.now() - shown > 700) { shown = Date.now(); this.#changed(active.download); }
            }
          } finally { await file.close(); }
        } catch (error) {
          if (signal.aborted || error instanceof UserError || attempt >= 20) throw error;
          url = `https://huggingface.co/${entry.repository}/resolve/main/${entry.file}`;
          await new Promise((resolve) => setTimeout(resolve, Math.min(15_000, 500 * 2 ** attempt)));
        }
      }
      update({ state: "checking" });
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(partial)) hash.update(chunk as Buffer);
      if (hash.digest("hex") !== entry.sha256) {
        rmSync(partial, { force: true });
        update({ state: "failed", received: 0, problem: "The file does not match the published checksum, so it was deleted. Try again; if it repeats, the file at the source has changed." });
        return;
      }
      renameSync(partial, join(this.#folder, entry.file));
      update({ state: "done" });
      this.onInstalled();
    } catch (error) {
      if (signal.aborted) { if (signal.reason !== "removed") update({ state: "paused" }); return; }
      update({ state: "failed", problem: `The download stopped: ${error instanceof Error ? error.message : String(error)}. What arrived is kept; try again to continue.` });
    }
  }

  cancel(id: string, remove: boolean): void {
    const active = this.#active.get(id);
    const download = this.list().find((entry) => entry.id === id);
    active?.abort.abort(remove ? "removed" : "paused");
    if (!remove || !download) return;
    rmSync(this.#partial(download.file), { force: true });
    this.#db.run("DELETE FROM downloads WHERE id = ?", id);
  }
}
