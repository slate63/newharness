import { readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { Store } from "../../../packages/core/src/storage/database.ts";

const open = () => new Store({ kind: "embedded", folder: null, prefix: "latestep_" }).server;
const versions = (tables: Store["server"]) => tables.all("SELECT version FROM schema_version ORDER BY version").map((row) => Number(row.version));

it("a step that arrives after one with a higher number is still applied, once", () => {
  const tables = open();
  const all = versions(tables);
  expect(all.length).toBeGreaterThan(1);
  // As if the first step had not been there yet when the later ones were applied.
  for (const name of tables.tables().filter((table) => !["schema_version", "api_keys"].includes(table))) tables.run(`DROP TABLE "${name}" CASCADE`);
  tables.run("DELETE FROM schema_version WHERE version = 1");
  expect(versions(open())).toEqual(all);
  expect(versions(open())).toEqual(all);
  expect(tables.tables()).toEqual(expect.arrayContaining(["api_keys", "users"]));
});

it.each(["server", "user"])("every change to the tables of the %s has a number of its own", (kind) => {
  const files = readdirSync(join(import.meta.dirname, "../../../packages/core/migrations", kind)).sort();
  expect(files.length).toBeGreaterThan(0);
  // Steps are applied in the order of their names, and of two with one number only the number is remembered.
  expect(files.filter((file) => !/^\d{3}-[a-z0-9-]+\.sql$/.test(file)), "Name it with three digits, a dash and words in small letters").toEqual([]);
  const sharing = Object.values(Object.groupBy(files, (file) => file.slice(0, 3))).filter((same) => (same?.length ?? 0) > 1);
  expect(sharing, "These files begin with the same number").toEqual([]);
});

it("memories that were there before they could be brought over stay, and belong to no list", () => {
  const open = () => new Store({ kind: "embedded", folder: null, prefix: "beforelists_" }).user("ada");
  const tables = open();
  const all = versions(tables);
  // As on a server that has a later step already.
  tables.run("ALTER TABLE memories DROP COLUMN source, DROP COLUMN import_id");
  tables.run("DELETE FROM schema_version WHERE version = 5");
  expect(versions(tables)).toContain(8);
  tables.run("INSERT INTO memories (id, version, hash, updated_at, created_at, text) VALUES ('m', 1, '', '', '', 'The user likes tea')");
  const again = open();
  expect(versions(again)).toEqual(all);
  expect(again.all("SELECT id, text, source, import_id FROM memories")).toEqual([{ id: "m", text: "The user likes tea", source: null, import_id: null }]);
});
