import { UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import type { UserSpaces } from "../users/space.ts";

const mostAtOnce = 2;

/** Packing takes a processor and a disk for a long time, so few archives are made at once. A place is taken before the person gets a link, so that they read why there is none. */
export class ArchivePlaces {
  readonly #taken = new Map<string, symbol>();
  take(userId: string): { free: () => void } {
    if (this.#taken.has(userId)) throw new UserError("conflict", "Another download is being packed for you. Wait until it is done, or cancel it in your browser.");
    if (this.#taken.size >= mostAtOnce) throw new UserError("conflict", "The server is packing two downloads for other people. Try again in a few minutes.");
    const place = Symbol(userId);
    this.#taken.set(userId, place);
    return { free: () => { if (this.#taken.get(userId) === place) this.#taken.delete(userId); } };
  }
}

const known = new WeakMap<UserSpaces, { places: ArchivePlaces }>();
/** Those of this server. Several can run in one process. */
export function archivesOf({ spaces }: Pick<Services, "spaces">): { places: ArchivePlaces } {
  let archives = known.get(spaces);
  if (!archives) known.set(spaces, (archives = { places: new ArchivePlaces() }));
  return archives;
}
