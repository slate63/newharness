import type { GitState } from "./git-work.ts";

type Known = { state: GitState | null; at: number; /** Something was changed since. */ stale: boolean; waiting: boolean };
/** Where the git of each workspace stood when it was last looked at. Looking starts a process, so a list shows what is known, and the look comes after it, one workspace after another. */
export class GitStates {
  readonly #known = new Map<string, Known>();
  readonly #everyMs: number;
  #last: Promise<unknown> = Promise.resolve();
  constructor(everyMs = 10_000) { this.#everyMs = everyMs; }

  /** Tells that files or branches changed. */
  changed(id: string): void { const known = this.#known.get(id); if (known) known.stale = true; }
  forget(id: string): void { this.#known.delete(id); }
  #keep(id: string, state: GitState | null): void { this.#known.set(id, { state, at: Date.now(), stale: false, waiting: this.#known.get(id)?.waiting ?? false }); }

  /** What is known now. `differs` is told when a look finds something else. */
  shown(id: string, look: () => Promise<GitState | null>, differs: () => void): GitState | null {
    let known = this.#known.get(id);
    if (!known) this.#known.set(id, known = { state: null, at: 0, stale: true, waiting: false });
    const rest = known.at + this.#everyMs - Date.now();
    if (!known.waiting && (known.stale || rest <= 0)) {
      known.waiting = true;
      setTimeout(() => { this.#last = this.#last.then(() => this.#look(id, look, differs)); }, Math.max(0, rest)).unref();
    }
    return known.state;
  }
  async #look(id: string, look: () => Promise<GitState | null>, differs: () => void): Promise<void> {
    const before = this.#known.get(id);
    // Deleted meanwhile.
    if (!before) return;
    before.waiting = false;
    before.stale = false;
    let state: GitState | null;
    // Busy, or its folder is away. Whoever asks next has it looked at again.
    try { state = await look(); } catch { before.at = Date.now(); before.stale = true; return; }
    const known = this.#known.get(id);
    if (!known) return;
    const { state: old } = known;
    known.state = state;
    known.at = Date.now();
    if (JSON.stringify(old) !== JSON.stringify(state)) differs();
  }
  /** For one workspace that somebody waits for: looks now, unless it was looked at a moment ago and nothing changed. */
  async now(id: string, look: () => Promise<GitState | null>): Promise<GitState | null> {
    const known = this.#known.get(id);
    if (known && !known.stale && known.at + this.#everyMs > Date.now()) return known.state;
    if (known) known.stale = false;
    try { const state = await look(); this.#keep(id, state); return state; } catch { if (known) known.stale = true; return known?.state ?? null; }
  }
}
