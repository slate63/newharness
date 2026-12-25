import { buffer } from "node:stream/consumers";
import type { Offer, OfferedFile } from "@newharness/protocol";
import { unzipSync } from "fflate";
import { type ArchiveEntry, writeArchive } from "../archive/archive.ts";
import { notFound, UserError } from "../errors.ts";
import { withoutConnection } from "../helpers/file.ts";
import { type FoundFile, helpersOf, holdsHidden } from "../helpers/own.ts";
import { memoryChanged } from "../server/knowledge-handlers.ts";
import type { Services } from "../server/services.ts";
import type { Row } from "../storage/database.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import { smallDiff } from "../tools/files.ts";
import type { UserSpace } from "../users/space.ts";

const mostOffers = 100;
const largestSkill = 5 * 1024 * 1024;
/** What all offers of one person may take together. */
const mostBytes = 50 * 1024 * 1024;
const unpackedMost = 50 * 1024 * 1024;
/** How much of the files of a skill is sent to be looked at. */
const mostShown = 2_000_000;
const mostOfFile = 200_000;
/** Looking for more lines that differ can take very long. The whole text is shown then. */
const mostLines = 2000;

type Kind = Offer["kind"];
type Held = { id: string; kind: Kind; name: string; about: string; by: string; ownerId: string; forAll: boolean; hash: string; updatedAt: string };
const held = (row: Row): Held => ({
  id: String(row.id), kind: row.kind as Kind, name: String(row.name), about: String(row.about), by: String(row.username), ownerId: String(row.owner_id), forAll: row.for_all === 1, hash: String(row.hash), updatedAt: String(row.updated_at),
});
const gone = (): UserError => new UserError("not-found", "This is not offered any more.");
const facts = "o.id, o.kind, o.name, o.about, o.owner_id, o.for_all, o.hash, o.updated_at, u.username";
const hiddenSigns = "This file holds characters that cannot be seen. Look at it closely before you add it.";

async function pack(folder: string, files: readonly { path: string; bytes: Uint8Array }[]): Promise<Uint8Array> {
  async function* entries(): AsyncGenerator<ArchiveEntry> { for (const { path, bytes } of files) yield { path: `${folder}/${path}`, bytes }; }
  return buffer(writeArchive(entries(), new AbortController().signal));
}
/** The server packed it, so its paths and sizes are known to be good. It is measured all the same. */
function unpack(content: Uint8Array): Map<string, Uint8Array> {
  let total = 0;
  const files = unzipSync(content, { filter: ({ originalSize }) => { total += originalSize; if (total > unpackedMost) throw new UserError("invalid", "This skill is too large."); return true; } });
  return new Map(Object.entries(files).map(([path, bytes]) => [path.slice(path.indexOf("/") + 1), bytes]));
}
const textIn = (bytes: Uint8Array): string | null => (bytes.length > mostOfFile || bytes.subarray(0, 4000).includes(0) ? null : Buffer.from(bytes).toString("utf8"));
const difference = (path: string, before: string | undefined, after: string): string => (before === undefined || before === after ? "" : (smallDiff(path, before, after, mostLines) ?? ""));
const equal = (one: Uint8Array, other: Uint8Array): boolean => Buffer.compare(one, other) === 0;

/**
 * Copies of helpers and skills that people offer to others here. They lie in the server's own tables, so nobody's request opens what belongs to
 * somebody else. What a person adds is a copy again: it stays when the offer ends, and changes only when they take the newer one.
 */
export class Offers {
  readonly #s: Services;
  constructor(services: Services) { this.#s = services; }

  /** An account that is switched off offers nothing. What is for everybody counts as long as an administrator offers it, and all else only while sharing is allowed. */
  #where(): string { return `u.disabled = 0${this.#s.settings().sharing === "off" ? " AND o.for_all = 1 AND u.role = 'administrator'" : ""}`; }
  #ofOthers(viewerId: string): Held[] { return this.#s.db.all(`SELECT ${facts} FROM offers o JOIN users u ON u.id = o.owner_id WHERE o.owner_id <> ? AND ${this.#where()} ORDER BY o.name, o.id`, viewerId).map(held); }
  #ofOwner(ownerId: string): Held[] { return this.#s.db.all(`SELECT ${facts} FROM offers o JOIN users u ON u.id = o.owner_id WHERE o.owner_id = ? ORDER BY o.name, o.id`, ownerId).map(held); }
  /** One that this person may see now. The same words whether it ended or was never for them. */
  #seen(viewerId: string, id: string): Held {
    const row = this.#s.db.get(`SELECT ${facts} FROM offers o JOIN users u ON u.id = o.owner_id WHERE o.id = ? AND (o.owner_id = ? OR (${this.#where()}))`, id, viewerId);
    if (!row) throw gone();
    return held(row);
  }
  #content(id: string): { content: Uint8Array; hash: string } {
    const row = this.#s.db.get("SELECT content, hash FROM offers WHERE id = ?", id);
    if (!row) throw gone();
    return { content: row.content as unknown as Uint8Array, hash: String(row.hash) };
  }
  #hasCopy(space: UserSpace, { id, kind }: Pick<Held, "id" | "kind">): boolean {
    return space.db.get(kind === "helper" ? "SELECT 1 AS one FROM helpers WHERE offer_id = ? LIMIT 1" : "SELECT 1 AS one FROM skills WHERE offer_id = ? LIMIT 1", id) !== undefined;
  }
  #shown(space: UserSpace, offer: Held): Offer {
    const { ownerId, ...rest } = offer;
    const mine = ownerId === space.id;
    return { ...rest, mine, added: !mine && this.#hasCopy(space, offer) };
  }

  /** The content that is offered to this person now, by its hash. Undefined when it is not. */
  hashFor(viewerId: string, id: string): string | undefined {
    const row = this.#s.db.get(`SELECT o.hash FROM offers o JOIN users u ON u.id = o.owner_id WHERE o.id = ? AND o.owner_id <> ? AND ${this.#where()}`, id, viewerId);
    return row && String(row.hash);
  }
  /** The helpers that administrators offer to everybody, except the person's own. They are listed without being added, and are off until the person agrees to them. */
  forAll(viewerId: string): FoundFile[] {
    return this.#s.db.all(
      "SELECT o.id, o.name, o.content FROM offers o JOIN users u ON u.id = o.owner_id WHERE o.kind = 'helper' AND o.for_all = 1 AND u.role = 'administrator' AND u.disabled = 0 AND o.owner_id <> ? ORDER BY o.name, o.id", viewerId,
    ).map((row) => ({ placeId: String(row.id), file: `${String(row.name)}.md`, bytes: row.content as unknown as Uint8Array }));
  }
  list(space: UserSpace): Offer[] { return [...this.#ofOwner(space.id), ...this.#ofOthers(space.id)].map((offer) => this.#shown(space, offer)); }

  read(space: UserSpace, id: string): { text: string; diff: string; files: OfferedFile[]; warnings: string[]; hash: string } {
    const offer = this.#seen(space.id, id);
    const { content, hash } = this.#content(id);
    const mine = offer.ownerId === space.id;
    if (offer.kind === "helper") {
      const { text, warnings } = withoutConnection(Buffer.from(content).toString("utf8"));
      const before = mine ? undefined : helpersOf(this.#s).copyOf(space, id)?.text;
      return { text, diff: difference(`${offer.name}.md`, before, text), files: [], warnings: [...warnings, ...(holdsHidden(text) ? [hiddenSigns] : [])], hash };
    }
    const now = unpack(content);
    const library = this.#s.skills.library(space);
    const copy = mine ? undefined : library.copyOf(id);
    const old = new Map(copy ? library.files(copy.id).map(({ path, bytes }) => [path, bytes]) : []);
    let room = mostShown;
    const shown = (bytes: Uint8Array | undefined): string | null => {
      const text = bytes ? textIn(bytes) : null;
      if (text === null || text.length > room) return null;
      room -= text.length;
      return text;
    };
    const [main, mainBefore] = [now.get("SKILL.md"), old.get("SKILL.md")];
    const text = main ? Buffer.from(main).toString("utf8") : "";
    const files = [...new Set([...now.keys(), ...old.keys()])].filter((path) => path !== "SKILL.md").sort().map((path): OfferedFile => {
      const [next, before] = [now.get(path), old.get(path)];
      const change = !next ? "removed" : !before ? "new" : equal(next, before) ? "same" : "changed";
      const text = shown(next);
      return { path, text, diff: change === "changed" && text !== null ? difference(path, (before && textIn(before)) ?? undefined, text) : "", change };
    });
    return { text, diff: difference("SKILL.md", mainBefore && Buffer.from(mainBefore).toString("utf8"), text), files, warnings: holdsHidden(text) ? [hiddenSigns] : [], hash };
  }

  async save(space: UserSpace, isAdministrator: boolean, { kind, id: sourceId, forAll }: { kind: Kind; id: string; forAll: boolean }): Promise<Offer> {
    if (forAll && !isAdministrator) throw new UserError("refused", "Only an administrator can offer something to everybody.");
    if (!forAll && this.#s.settings().sharing === "off") throw new UserError("refused", "Sharing is switched off on this server.");
    const what = kind === "helper" ? helpersOf(this.#s).offerable(space, sourceId) : this.#s.skills.library(space).offerable(sourceId);
    const content = "text" in what ? Buffer.from(what.text) : await pack(what.folder, what.files);
    if (content.length > largestSkill) throw new UserError("refused", "This skill is too large to offer: at most 5 MB as a zip file.");
    const { db } = this.#s;
    const { id, wasForAll } = db.transaction(() => {
      const before = db.get("SELECT id, for_all FROM offers WHERE owner_id = ? AND kind = ? AND name = ?", space.id, kind, what.name);
      const others = db.get("SELECT count(*) AS number, coalesce(sum(length(content)), 0) AS bytes FROM offers WHERE owner_id = ? AND id <> ?", space.id, before ? String(before.id) : "");
      if (Number(others?.number) >= mostOffers) throw new UserError("refused", `You offer ${mostOffers} things already. Withdraw one first.`);
      if (Number(others?.bytes) + content.length > mostBytes) throw new UserError("refused", "Your offers take 50 MB together at most. Withdraw one first.");
      const id = before ? String(before.id) : newId();
      if (before) db.run("UPDATE offers SET version = version + 1, hash = ?, updated_at = ?, about = ?, for_all = ?, content = ? WHERE id = ?", what.hash, now(), what.description, forAll ? 1 : 0, content, id);
      else db.run("INSERT INTO offers (id, version, hash, updated_at, kind, name, about, owner_id, for_all, content) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?)", id, what.hash, now(), kind, what.name, what.description, space.id, forAll ? 1 : 0, content);
      return { id, wasForAll: before?.for_all === 1 };
    });
    if (wasForAll && !forAll && kind === "helper") this.#clear([id]);
    return this.#shown(space, this.#seen(space.id, id));
  }
  /** What people had set for a helper that was offered to everybody goes with it. Copies that they added stay. */
  #clear(ids: readonly string[]): void {
    if (!ids.length) return;
    for (const { id: userId } of this.#s.accounts.users()) {
      const space = this.#s.spaces.get(userId);
      // Notes that a helper proposed go with it.
      for (const id of ids) if (helpersOf(this.#s).removePlace(space, id)) memoryChanged(this.#s, space);
    }
  }
  withdraw(space: UserSpace, id: string): Held {
    const offer = this.#ofOwner(space.id).find((each) => each.id === id);
    if (!offer) throw gone();
    this.#s.db.run("DELETE FROM offers WHERE id = ?", id);
    if (offer.forAll && offer.kind === "helper") this.#clear([id]);
    return offer;
  }
  /** Says whether there were any. */
  removeOwner(ownerId: string): boolean {
    const offers = this.#ofOwner(ownerId);
    this.#s.db.run("DELETE FROM offers WHERE owner_id = ?", ownerId);
    this.#clear(offers.filter(({ forAll, kind }) => forAll && kind === "helper").map(({ id }) => id));
    return offers.length > 0;
  }
  /** Whether adding it needs the password. One that is not there is refused later, in the same words for everybody. */
  isSkill(id: string): boolean { return this.#s.db.get("SELECT 1 AS one FROM offers WHERE id = ? AND kind = 'skill'", id) !== undefined; }

  /** Adds exactly what the person was shown. */
  async add(space: UserSpace, id: string, shownHash: string): Promise<Kind> {
    const look = (): { offer: Held; content: Uint8Array } => {
      const offer = this.#seen(space.id, id);
      if (offer.ownerId === space.id) throw new UserError("refused", "You offer this yourself.");
      const { content, hash } = this.#content(id);
      if (hash !== shownHash) throw new UserError("conflict", "This offer changed. Look at it again.");
      return { offer, content };
    };
    const release = await this.#s.disk.ensureRoom(space.id, look().content.length);
    try {
      // It can have changed or ended while the room was counted.
      const { offer, content } = look();
      if (offer.kind === "helper") helpersOf(this.#s).takeOffer(space, { id, hash: shownHash }, withoutConnection(Buffer.from(content).toString("utf8")).text);
      else this.#s.skills.library(space).takeOffer({ id, hash: shownHash }, content);
      return offer.kind;
    } finally { release(); }
  }
}
