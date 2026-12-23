import { beforeEach, expect, it } from "vitest";
import { Agreements } from "../../../packages/core/src/agreements/agreements.ts";
import { type Database, Store } from "../../../packages/core/src/storage/database.ts";

const store = new Store({ kind: "embedded", folder: null, prefix: "agreements_" });
const [one, two] = ["a".repeat(64), "b".repeat(64)];
let db: Database;
let agreements: Agreements;
beforeEach(() => { db = store.user("ada"); db.run("DELETE FROM agreements"); agreements = new Agreements(db); });

it("an agreement covers exactly the content that was shown", () => {
  expect(agreements.agreed("mcp-file", "w1/db", one)).toBe(false);
  agreements.agree("mcp-file", "w1/db", one);
  expect(agreements.agreed("mcp-file", "w1/db", one)).toBe(true);
  expect([agreements.agreed("mcp-file", "w1/db", two), agreements.agreed("mcp-file", "w1/other", one), agreements.agreed("mcp-file-no", "w1/db", one)]).toEqual([false, false, false]);
});
it("agreeing again replaces the earlier one", () => {
  agreements.agree("mcp-file", "w1/db", one);
  agreements.agree("mcp-file", "w1/db", two);
  expect(db.all("SELECT kind, subject, hash FROM agreements")).toEqual([{ kind: "mcp-file", subject: "w1/db", hash: two }]);
});
it("one can be forgotten, or all below a place, and nothing beside it", () => {
  for (const subject of ["w1/a", "w1/b", "w10/a", "w_/a", "w%/a"]) agreements.agree("mcp-file", subject, one);
  agreements.agree("mcp-file-no", "w1/a", one);
  const left = () => db.all("SELECT kind, subject FROM agreements ORDER BY kind, subject").map(({ kind, subject }) => `${String(kind)} ${String(subject)}`).sort();
  agreements.forget("mcp-file", "w1/a");
  expect(left()).toEqual(["mcp-file w%/a", "mcp-file w1/b", "mcp-file w10/a", "mcp-file w_/a", "mcp-file-no w1/a"]);
  agreements.forgetBelow("mcp-file", "w_/");
  agreements.forgetBelow("mcp-file", "w1/");
  expect(left()).toEqual(["mcp-file w%/a", "mcp-file w10/a", "mcp-file-no w1/a"]);
});
it("one person's agreement is nobody else's", () => {
  agreements.agree("mcp-file", "w1/db", one);
  expect(new Agreements(store.user("bob")).agreed("mcp-file", "w1/db", one)).toBe(false);
});
