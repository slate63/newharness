import { expect, it } from "vitest";
import { Store } from "../../packages/core/src/storage/database.ts";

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
