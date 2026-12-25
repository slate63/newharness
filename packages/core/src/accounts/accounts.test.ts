/**
 * A real database.
 * @module-tag slow
 */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { Store } from "../storage/database.ts";
import { FileSecretStore } from "../storage/secrets.ts";
import { Accounts } from "./accounts.ts";
import { totpCode } from "./second-factor.ts";

const caller = { address: "1.2.3.4", browser: "test" };
let time = Date.now();
let accounts: Accounts;
let codes: string[];
let dir: string;
let tables: Store["server"];
const good = "correct horse battery";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nh-acc-"));
  time = Date.now();
  codes = [];
  tables = new Store({ kind: "embedded", folder: null, prefix: `t${dir.slice(-6).toLowerCase()}_` }).server;
  accounts = new Accounts(tables, new FileSecretStore(dir), { clock: () => time });
  accounts.onSetupCode = (code) => codes.push(code);
  accounts.offerSetupCode(true);
});
const setUp = async () => {
  const outcome = await accounts.setup({ code: codes.at(-1) as string, username: "ada", password: good }, caller);
  if (!outcome.ok) throw new Error(outcome.problem);
  return outcome;
};

describe("first start", () => {
  it("makes the administrator with the code, once", async () => {
    const { user, token } = await setUp();
    expect(user.role).toBe("administrator");
    expect(accounts.session(token)?.user.id).toBe(user.id);
    expect((await accounts.setup({ code: codes[0] as string, username: "eve", password: good }, caller)).ok).toBe(false);
  });
  it("replaces an expired code and refuses the old one", async () => {
    accounts.offerSetupCode(false);
    expect(codes).toHaveLength(1);
    time += 11 * 60_000;
    accounts.offerSetupCode(false);
    expect(codes).toHaveLength(2);
    expect((await accounts.setup({ code: codes[0] as string, username: "ada", password: good }, caller)).ok).toBe(false);
    await setUp();
  });
});

describe("signing in", () => {
  it("slows repeated failures to fifteen minutes, then still accepts the right password", async () => {
    await setUp();
    const attempt = (password: string) => accounts.signIn({ username: "ADA", password }, caller);
    for (let i = 0; i < 5; i++) expect(await attempt("wrong")).toMatchObject({ ok: false, problem: "The username or password is wrong." });
    expect(await attempt(good)).toMatchObject({ ok: false, retryAfterSeconds: 5 });
    let longest = 0;
    for (let i = 0; i < 14; i++) {
      time += longest * 1000 + 1;
      await attempt("wrong");
      const blocked = await attempt("wrong");
      if (!blocked.ok) longest = blocked.retryAfterSeconds ?? 0;
    }
    expect(longest).toBe(900);
    time += 900_001;
    expect((await attempt(good)).ok).toBe(true);
  }, 60_000);
  it("treats an unknown name like a wrong password", async () => {
    await setUp();
    expect(await accounts.signIn({ username: "nobody", password: good }, caller)).toEqual({ ok: false, problem: "The username or password is wrong." });
  });
  it("asks for the second factor and refuses a repeated code", async () => {
    const { user } = await setUp();
    const { secret } = accounts.startSecondFactor(user);
    const code = () => totpCode(secret, Math.floor(time / 30_000));
    accounts.finishSecondFactor(user, code());
    const attempt = (secondFactor?: string) => accounts.signIn({ username: "ada", password: good, ...(secondFactor ? { secondFactor } : {}) }, caller);
    expect(await attempt()).toMatchObject({ ok: false, needsSecondFactor: true });
    expect((await attempt(code())).ok).toBe(true);
    expect((await attempt(code())).ok).toBe(false);
    time += 30_000;
    expect((await attempt(code())).ok).toBe(true);
  });
});

describe("sessions", () => {
  it("expire when idle, and end when revoked or the password changes", async () => {
    const { token, user } = await setUp();
    const ended: string[] = [];
    accounts.onSessionsEnded((ids) => ended.push(...ids));
    time += 6 * 24 * 3600_000;
    expect(accounts.session(token)).toBeDefined();
    time += 8 * 24 * 3600_000;
    expect(accounts.session(token)).toBeUndefined();
    const again = await accounts.signIn({ username: "ada", password: good }, caller);
    if (!again.ok) throw new Error();
    const id = accounts.session(again.token)?.id as string;
    accounts.endSession(user.id, id);
    expect(accounts.session(again.token)).toBeUndefined();
    expect(ended).toContain(id);
  });
  it("tell everyone who asked when they end, also after one of them failed", async () => {
    const problems: string[] = [];
    accounts = new Accounts(tables, new FileSecretStore(dir), { clock: () => time, log: (line) => problems.push(line) });
    const { token, user } = await setUp();
    const told: string[][] = [];
    accounts.onSessionsEnded(() => { throw new Error("no luck"); });
    accounts.onSessionsEnded((ids) => told.push(ids));
    accounts.onSessionsEnded((ids) => told.push(ids));
    const id = accounts.session(token)?.id as string;
    accounts.endSession(user.id, id);
    expect(told).toEqual([[id], [id]]);
    expect(problems).toEqual([expect.stringContaining("no luck")]);
  });
  it("tell everyone who asked when all of a person's end, and not when only one does", async () => {
    const problems: string[] = [];
    accounts = new Accounts(tables, new FileSecretStore(dir), { clock: () => time, log: (line) => problems.push(line) });
    const { token, user } = await setUp();
    const told: string[] = [];
    accounts.onEverythingEnded(() => { throw new Error("no luck"); });
    for (const name of ["one", "two"]) accounts.onEverythingEnded((userId) => told.push(`${name} ${userId}`));
    const both = [`one ${user.id}`, `two ${user.id}`];
    accounts.endSession(user.id, accounts.session(token)?.id as string);
    expect(told).toEqual([]);
    // Also when nobody is signed in: what else the person set up has to stop too.
    accounts.endAllSessions(user.id);
    expect(told.splice(0)).toEqual(both);
    await accounts.setPassword(user.id, "another good password");
    expect(told.splice(0)).toEqual(both);
    accounts.setDisabled(user.id, true);
    expect(told.splice(0)).toEqual(both);
    accounts.setDisabled(user.id, false);
    expect(told).toEqual([]);
    expect(problems).toEqual(Array.from({ length: 3 }, () => expect.stringContaining("no luck")));
  });
  it("cannot be ended by someone else", async () => {
    const { token } = await setUp();
    expect(() => accounts.endSession("other", accounts.session(token)?.id as string)).toThrow();
  });
});

it("stores no password, code, token or secret in the clear", async () => {
  const { token, user } = await setUp();
  const { secret } = accounts.startSecondFactor(user);
  const files = tables.tables().map((table) => JSON.stringify(tables.all(`SELECT * FROM "${table}"`))).join("") + readFileSync(join(dir, `secrets/${user.id}.enc`)).toString("latin1");
  expect(files).toContain(user.id);
  for (const value of [good, codes[0] as string, token, secret]) expect(files).not.toContain(value);
});
it("invitations work once and cannot take an existing name", async () => {
  await setUp();
  const code = accounts.issueCode("invitation", { role: "member" });
  expect((await accounts.acceptInvitation({ code, username: "ada", password: good }, caller)).ok).toBe(false);
  expect(await accounts.acceptInvitation({ code, username: "bob", password: good }, caller)).toMatchObject({ ok: true, user: { role: "member" } });
  expect((await accounts.acceptInvitation({ code, username: "cat", password: good }, caller)).ok).toBe(false);
});

it("counts failed attempts for the account, however its name is spelled", async () => {
  await setUp();
  const code = accounts.issueCode("invitation", { role: "member" });
  await accounts.acceptInvitation({ code, username: "mikki", password: good }, caller);
  const spellings = ["mikki", "MIKKI", "m\u0130kki", "mikk\u0130", "\uff4dikki", " mikki "];
  for (let round = 0; round < 3; round++) for (const username of spellings) await accounts.signIn({ username, password: "wrong wrong" }, caller);
  for (const username of spellings) expect((await accounts.signIn({ username, password: good }, caller)).ok, username).toBe(false);
});
describe("many attempts at once", () => {
  it("are not all counted as the first", async () => {
    const { user } = await setUp();
    const guesses = [...Array.from({ length: 20 }, () => "wrong wrong"), good];
    const outcomes = await Promise.all(guesses.map((password) => accounts.signIn({ username: "ada", password }, caller)));
    expect(outcomes.filter((outcome) => !outcome.ok && !outcome.retryAfterSeconds).length).toBeLessThanOrEqual(5);
    expect(outcomes.some((outcome) => outcome.ok && outcomes.indexOf(outcome) > 5)).toBe(false);
    time += 3_600_000;
    const confirms = await Promise.all(Array.from({ length: 20 }, () => accounts.confirm(user, { password: "wrong wrong" }).then(() => "", (error: Error) => error.message)));
    expect(confirms.filter((message) => /Too many/.test(message)).length).toBeGreaterThanOrEqual(15);
  });
});
