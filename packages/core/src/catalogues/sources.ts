import type { Catalogue, OpenedRepository } from "@newharness/protocol";
import { notFound, UserError } from "../errors.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";

const mostSources = 50;

/** The repositories a person keeps. They stand in that person's own tables, so nobody else can see or name them. */
export function keptSources(space: UserSpace): Catalogue[] {
  return space.db.all("SELECT * FROM catalogues ORDER BY id").map((row) => ({ ...(JSON.parse(String(row.body)) as OpenedRepository), id: String(row.id), version: Number(row.version) }));
}
export function keepSource(space: UserSpace, opened: OpenedRepository): Catalogue {
  const body = JSON.stringify(opened), isKept = space.db.get("SELECT id FROM catalogues WHERE url = ?", opened.url) !== undefined;
  if (!isKept && keptSources(space).length >= mostSources) throw new UserError("refused", `You keep ${mostSources} sources already. Remove one first.`);
  space.db.run("INSERT INTO catalogues VALUES (?, 1, ?, ?, ?, ?) ON CONFLICT (url) DO UPDATE SET version = catalogues.version + 1, hash = excluded.hash, updated_at = excluded.updated_at, body = excluded.body", newId(), sha256(body), now(), opened.url, body);
  return keptSources(space).find(({ url }) => url === opened.url) as Catalogue;
}
export function forgetSource(space: UserSpace, id: string): void { if (!space.db.run("DELETE FROM catalogues WHERE id = ?", id)) throw notFound("source"); }
