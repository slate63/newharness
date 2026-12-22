import { existsSync, globSync, linkSync, mkdirSync, renameSync, rmSync, statfsSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { clearSlot, type ModelEndpoint } from "@newharness/runtime";
import { sha256 } from "../storage/ids.ts";

/** Who the model's one slot is working for. `folder` is where that conversation's state may be kept; none means never. */
export type SlotUse = { user: string; conversation: string | null; folder?: () => string | undefined };
type Held = SlotUse & { fetch: ModelEndpoint["fetch"]; model: string };
/** A person or a conversation that is gone has no folder; looking for one may then fail. */
const folderOf = (use: SlotUse): string | undefined => { try { return use.folder?.(); } catch { return undefined; } };

const suffix = ".prompt-state";

/**
 * Keeps what the bundled runtime has read of a conversation, so going back to it does not read it all again.
 * A state lies in its owner's own folder, beside the conversation, and is only ever put back for that conversation.
 */
export class PromptStates {
  /** The one folder the model program can reach. Files are here only while they are being saved or put back. */
  readonly exchange: string;
  readonly #usersDir: string;
  readonly #most: number;
  readonly #held = new Map<string, Held>();
  /** Backends that have served more than one person and may still hold the earlier one's text. */
  readonly #mixed = new Set<string>();
  /** Connections whose program said it cannot empty a slot. One person's connection never decides for another's to the same address. */
  readonly #cannotErase = new Set<string>();
  /** Raised when a person's states are cleared, so one being saved at that moment is dropped. */
  readonly #cleared = new Map<string, number>();
  #order = 0;

  constructor(options: { exchange: string; usersDir: string; mostBytes?: number }) {
    this.exchange = options.exchange;
    this.#usersDir = options.usersDir;
    this.#most = options.mostBytes ?? 20e9;
  }

  /** Called with the model's place in the queue held, before each request. */
  async enter(slot: string, endpoint: ModelEndpoint, use: SlotUse, changedUser: boolean): Promise<void> {
    if (endpoint.kind !== "bundled") {
      if (!changedUser) return;
      this.#mixed.add(slot);
      // Any address may be a llama.cpp server, whatever it was saved as, so it is asked. One saved as llama.cpp is always asked.
      const key = `${endpoint.connection ?? ""} ${endpoint.baseUrl}`;
      if (endpoint.kind !== "llamacpp" && this.#cannotErase.has(key)) return;
      if ((await clearSlot(endpoint)) === "unsupported") this.#cannotErase.add(key);
      return;
    }
    let held = this.#held.get(slot);
    // A model that was loaded again starts empty.
    if (held && (held.fetch !== endpoint.fetch || held.model !== endpoint.model)) held = undefined;
    if (held && held.user === use.user && held.conversation === use.conversation && use.conversation !== null) return;
    if (held) { await this.#save(held, endpoint); await clearSlot(endpoint); }
    this.#held.set(slot, { ...use, fetch: endpoint.fetch, model: endpoint.model });
    await this.#restore(use, endpoint);
  }
  /** Cached counts tell how much of a text a backend has seen before. On one that others use too, that could be their text. */
  showsCache(slot: string): boolean { return !this.#mixed.has(slot); }
  /** Before the program in a slot is replaced by one with another model. */
  async leave(slot: string, endpoint: ModelEndpoint): Promise<void> {
    const held = this.#held.get(slot);
    this.#held.delete(slot);
    if (held && held.fetch === endpoint.fetch) await this.#save(held, endpoint);
  }
  /** On the way down: what the slots hold now is kept too. */
  async close(endpoint: (slot: string) => ModelEndpoint | undefined): Promise<void> {
    for (const [slot, held] of this.#held) { const target = endpoint(slot); if (target && target.fetch === held.fetch) await this.#save(held, target); }
    this.#held.clear();
  }

  #file(folder: string, model: string): string { return join(folder, `${sha256(model).slice(0, 16)}${suffix}`); }
  async #slot(endpoint: ModelEndpoint, action: "save" | "restore", filename: string): Promise<boolean> {
    try {
      const response = await endpoint.fetch(`${endpoint.baseUrl}/slots/0?action=${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ filename }), signal: AbortSignal.timeout(60_000) });
      await response.arrayBuffer();
      return response.ok;
    } catch { return false; }
  }
  async #save(held: Held, endpoint: ModelEndpoint): Promise<void> {
    const folder = folderOf(held);
    if (!folder) return;
    const cleared = this.#cleared.get(held.user);
    const name = `${this.#order++}.bin`;
    const passing = join(this.exchange, name);
    try {
      const { bavail, bsize } = statfsSync(this.exchange);
      if (bavail * bsize < 5e9) return;
      if (!(await this.#slot(endpoint, "save", name)) || !existsSync(passing)) return;
      // The conversation may have been deleted while its state was being written.
      if (!folderOf(held) || this.#cleared.get(held.user) !== cleared) return;
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      renameSync(passing, this.#file(folder, held.model));
      this.#trim();
    } catch { /* a state that cannot be kept only costs time */ } finally { rmSync(passing, { force: true }); }
  }
  async #restore(use: SlotUse, endpoint: ModelEndpoint): Promise<void> {
    const folder = folderOf(use);
    const file = folder && this.#file(folder, endpoint.model);
    if (!file || !existsSync(file)) return;
    const name = `${this.#order++}.bin`;
    const passing = join(this.exchange, name);
    try {
      linkSync(file, passing);
      if (await this.#slot(endpoint, "restore", name)) utimesSync(file, new Date(), new Date());
      else { rmSync(file, { force: true }); await clearSlot(endpoint); }
    } catch { /* it is read again instead */ } finally { rmSync(passing, { force: true }); }
  }

  #files(userId = "*"): { path: string; bytes: number; used: number }[] {
    return globSync(`${userId}/conversations/*/*${suffix}`, { cwd: this.#usersDir }).flatMap((name) => {
      const path = join(this.#usersDir, name);
      const stat = statSync(path, { throwIfNoEntry: false });
      return stat ? [{ path, bytes: stat.size, used: stat.mtimeMs }] : [];
    });
  }
  #trim(): void {
    const files = this.#files().sort((a, b) => b.used - a.used);
    let total = 0;
    for (const file of files) if ((total += file.bytes) > this.#most) rmSync(file.path, { force: true });
  }
  bytes(userId: string): number { return this.#files(userId).reduce((sum, file) => sum + file.bytes, 0); }
  clear(userId: string): void {
    this.#cleared.set(userId, (this.#cleared.get(userId) ?? 0) + 1);
    for (const file of this.#files(userId)) rmSync(file.path, { force: true });
    // What the slot holds of theirs is not kept either.
    for (const [slot, held] of this.#held) if (held.user === userId) { const { folder: _folder, ...rest } = held; this.#held.set(slot, rest); }
  }
}
