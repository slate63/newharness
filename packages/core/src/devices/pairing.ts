import { randomBytes } from "node:crypto";
import type { User } from "@newharness/protocol";
import type { DeviceKind } from "@newharness/protocol/holder";
import type { Services } from "../server/services.ts";
import { sha256 } from "../storage/ids.ts";
import { readServerSettings } from "../storage/settings.ts";

const validFor = 60 * 60_000;
const mostAtOnce = 5;

/** Why this person may not add computers. Undefined when they may. */
export function whyNoComputers({ db }: Pick<Services, "db">, { role }: Pick<User, "role">): string | undefined {
  const { computers } = readServerSettings(db);
  if (computers === "everyone" || (computers === "administrators" && role === "administrator")) return undefined;
  return computers === "nobody" ? "Nobody may add computers on this server." : "Only administrators may add computers on this server.";
}

/** A code somebody was given. `usedBy` is the key of the computer that came with it. */
export type JoinCode = { userId: string; sessionId: string; kind: DeviceKind; address: string; until: number; usedBy: string | undefined };

/** The codes that computers join with. Only their hashes are kept, and only in memory: after a restart a person makes a new one. */
export class Pairing {
  readonly #codes = new Map<string, JoinCode>();

  #tidy(): void { for (const [hash, { until }] of this.#codes) if (until <= Date.now()) this.#codes.delete(hash); }
  make(given: Pick<JoinCode, "userId" | "sessionId" | "kind" | "address">): { code: string; expiresAt: string } {
    this.#tidy();
    const theirs = [...this.#codes].filter(([, { userId }]) => userId === given.userId);
    for (const [hash] of theirs.slice(0, Math.max(0, theirs.length + 1 - mostAtOnce))) this.#codes.delete(hash);
    const code = randomBytes(32).toString("base64url");
    const until = Date.now() + validFor;
    this.#codes.set(sha256(code), { ...given, until, usedBy: undefined });
    return { code, expiresAt: new Date(until).toISOString() };
  }
  /** The code is used up with this. Only the same computer can come with it again: the answer to its first try may have been lost. */
  take(code: string, kind: DeviceKind, key: string): JoinCode | undefined {
    this.#tidy();
    const found = this.#codes.get(sha256(code));
    if (!found || found.kind !== kind || (found.usedBy ?? key) !== key) return undefined;
    const before = { ...found };
    found.usedBy = key;
    return before;
  }
  /** Whoever is to be kept out could have made one. */
  forget(userId: string): void { for (const [hash, code] of this.#codes) if (code.userId === userId) this.#codes.delete(hash); }
}
