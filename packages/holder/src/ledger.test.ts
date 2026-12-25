import { appendFileSync, mkdtempSync, readdirSync, truncateSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { Ledgers } from "./ledger.ts";
const place = () => mkdtempSync(join(tmpdir(), "nh-ledger-"));
const ok = (value: unknown) => ({ ok: true, value });
it("knows a number after it began, was stored, was acknowledged, and after each restart", () => {
  const dir = place();
  let all = new Ledgers(dir);
  const l = all.of("../x"); l.begin(3); l.finish(3, ok("three")); l.begin(5); l.begin(7); l.finish(7, ok("seven"), "whole text é"); 
  expect(() => l.begin(5)).toThrow(); expect(l.find(4)).toBe("gone"); expect(l.find(8)).toBe("new"); expect(l.find(5)).toBe("begun");
  for (let i = 0; i < 2; i++) {
    all = new Ledgers(dir); const again = all.of("../x");
    expect(all.last()).toEqual({ "../x": 7 });
    expect(again.find(3)).toEqual(ok("three")); expect(again.find(5)).toMatchObject({ ok: false, problem: "interrupted" }); expect(again.find(7)).toMatchObject({ value: "seven", whole: expect.any(String) });
  }
  all.of("../x").ack(3); all.of("../x").ack(7);
  expect(all.of("../x").find(3)).toBe("gone"); expect(readdirSync(dir).length).toBe(1);
  expect(new Ledgers(dir).of("../x").find(3)).toBe("gone");
});
it("survives being cut at every byte, and never calls a begun number new", () => {
  const dir = place();
  const l = new Ledgers(dir).of("f"); l.begin(1); const file = join(dir, readdirSync(dir)[0] as string); const begun = statSync(file).size;
  l.finish(1, ok("x")); l.begin(2); const size = statSync(file).size;
  const bytes = size;
  for (let cut = bytes; cut >= 0; cut--) {
    const d = place(); const c = new Ledgers(d).of("f"); c.begin(1); c.finish(1, ok("x")); c.begin(2);
    truncateSync(join(d, readdirSync(d)[0] as string), cut);
    const all = new Ledgers(d), found = all.of("f").find(1);
    if (cut >= begun) expect(found, String(cut)).not.toBe("new"); else expect(found).toBe("new");
    if (cut === size) expect(all.of("f").find(2)).toMatchObject({ problem: "interrupted" });
    all.of("f").find(9); all.of("f").begin(9); expect(new Ledgers(d).of("f").last).toBe(9);
  }
});
it("pushes out the oldest of 201 results, and those above 64 MB", () => {
  const dir = place(); const l = new Ledgers(dir).of("f");
  for (let n = 1; n <= 201; n++) { l.begin(n); l.finish(n, ok(n)); }
  expect(l.find(1)).toBe("gone"); expect(l.find(2)).toEqual(ok(2)); expect(l.find(201)).toEqual(ok(201));
  const big = new Ledgers(place()).of("g"); const text = "a".repeat(8 * 1024 * 1024);
  for (let n = 1; n <= 10; n++) { big.begin(n); big.finish(n, ok(text)); }
  expect(big.find(2)).toBe("gone"); expect(big.find(3)).toBe("gone"); expect(big.find(4)).toMatchObject({ ok: true }); expect(big.find(10)).toEqual(ok(text));
});
it("drops half a line at the end", () => {
  const dir = place(); const l = new Ledgers(dir).of("f"); l.begin(1);
  appendFileSync(join(dir, readdirSync(dir)[0] as string), '{"begin":2');
  expect(new Ledgers(dir).of("f").find(2)).toBe("new");
});
