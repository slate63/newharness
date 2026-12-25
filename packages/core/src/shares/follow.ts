import type { SharedCopy } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import { looksSecret } from "../memory/memories.ts";
import type { Services } from "../server/services.ts";
import { copyOf, packed, textsOf } from "./copy.ts";
import type { ShareStore, StoredShare } from "./store.ts";

/** A copy is renewed at most this often, however fast its source changes. */
const pause = 10_000;

/**
 * Whether the new copy holds something that looks like a password or key and that the last one did not. A line that was there before was agreed to.
 * Each new line is also read together with the one before it, because a name and its password often stand below each other.
 */
export function bringsSecret(last: SharedCopy, next: SharedCopy): boolean {
  const known = new Set(textsOf(last).flatMap((text) => text.split("\n")));
  return textsOf(next).some((text) => {
    const lines = text.split("\n");
    return lines.some((line, index) => !known.has(line) && (looksSecret(line) || (index > 0 && looksSecret(`${lines[index - 1]}\n${line}`))));
  });
}
/** Whether both show the same, whenever they were made. */
const isSame = (last: SharedCopy, next: SharedCopy): boolean =>
  last.title === next.title && last.webText === next.webText && JSON.stringify([last.messages, last.items]) === JSON.stringify([next.messages, next.items]);

type Needs = Pick<Services, "panel" | "accounts" | "spaces" | "disk" | "config">;
/** Renews the copies that follow their source. What the others see is replaced as a whole, or stays as it was. */
export class Following {
  readonly #s: Needs;
  readonly #store: ShareStore;
  readonly #tell: (share: StoredShare) => void;
  readonly #waiting = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #last = new Map<string, number>();
  #closed = false;
  constructor(services: Needs, store: ShareStore, tell: (share: StoredShare) => void) { this.#s = services; this.#store = store; this.#tell = tell; }

  /** The source of these shares may have changed. The last change is always taken in, at the latest after the pause. */
  changed(shares: readonly StoredShare[]): void {
    for (const { id, follows } of shares) {
      if (!follows || this.#closed || this.#waiting.has(id)) continue;
      const wait = Math.max(0, (this.#last.get(id) ?? 0) + pause - Date.now());
      const timer = setTimeout(() => {
        this.#waiting.delete(id);
        this.#last.set(id, Date.now());
        this.#renew(id).catch((error: unknown) => { this.#s.config.log(`Shares, a copy that follows: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`); });
      }, wait);
      timer.unref();
      this.#waiting.set(id, timer);
    }
  }
  close(): void {
    this.#closed = true;
    for (const timer of this.#waiting.values()) clearTimeout(timer);
    this.#waiting.clear();
  }

  /** The share as it is now, if it still follows. It may have been withdrawn or changed at any moment. */
  #still(id: string): StoredShare | undefined {
    const share = this.#store.get(id);
    if (!share) this.#last.delete(id);
    return share?.follows ? share : undefined;
  }
  async #renew(id: string): Promise<void> {
    const share = this.#still(id);
    if (!share) return;
    let next: SharedCopy;
    let text: string;
    try {
      next = copyOf(this.#s, this.#s.spaces.get(share.ownerId), share.conversationId, share.itemId ?? undefined);
      text = packed(next);
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      // Its source is gone, and with it the share.
      if (error.code !== "not-found") this.#stop(share, error.message.startsWith("This chat has") ? "it is too long now." : "it is larger than 3 MB now.");
      return;
    }
    const last = this.#store.read(share);
    if (isSame(last, next)) return;
    if (bringsSecret(last, next)) { this.#stop(share, "something in it looks like a password or key."); return; }
    let release: () => void;
    try { release = await this.#s.disk.ensureRoom(share.ownerId, Buffer.byteLength(text)); } catch (error) {
      if (!(error instanceof UserError)) throw error;
      const now = this.#still(id);
      if (now) this.#stop(now, "your storage is full.");
      return;
    }
    try {
      const now = this.#still(id);
      if (now && !this.#closed) this.#tell(this.#store.change(now, { title: next.title }, undefined, text));
    } finally { release(); }
  }
  /** The last copy stays as it is. Its owner reads why in the list of what they share. */
  #stop(share: StoredShare, why: string): void {
    this.#store.stopFollowing(share.id, `This share stopped following: ${why}`);
    this.#tell(share);
  }
}
