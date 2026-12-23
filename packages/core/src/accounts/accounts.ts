import { randomBytes } from "node:crypto";
import type { AuditEntry, Role, Session, User } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import type { Database, Row } from "../storage/database.ts";
import { newCode, newId, now, sha256 } from "../storage/ids.ts";
import type { SecretStore } from "../storage/secrets.ts";
import { ApiKeys } from "./api-keys.ts";
import { Backoff } from "./backoff.ts";
import { hashPassword, verifyPassword } from "./passwords.ts";
import { matchTotp, newTotpSecret, totpUri } from "./second-factor.ts";

const minute = 60_000;
const day = 24 * 60 * minute;
const sessionIdle = 7 * day;
const sessionLongest = 30 * day;
const codeLife = { setup: 10 * minute, invitation: 7 * day, reset: day } as const;

export type Caller = { address: string; browser: string };
export type SignInOutcome = { ok: true; token: string; user: User } | { ok: false; problem: string; retryAfterSeconds?: number; needsSecondFactor?: boolean };

/** Two spellings with the same key are the same account, for finding it and for counting failed attempts alike. The database is not asked: its idea of small letters differs. */
export const nameKey = (username: string): string => username.trim().normalize("NFKC").toLowerCase();

export class Accounts {
  readonly #factors = new Map<string, boolean>();
  readonly #db: Database;
  readonly #secrets: SecretStore;
  readonly #backoff: Backoff;
  readonly #clock: () => number;
  readonly #countAddresses: boolean;
  readonly keys: ApiKeys;
  #decoy: Promise<string> | undefined;
  readonly #sessionsEnded: ((sessionIds: string[]) => void)[] = [];
  readonly #everythingEnded: ((userId: string) => void)[] = [];
  readonly #log: (line: string) => void;
  onSetupCode: (code: string) => void = () => {};

  /** `countAddresses` is off when every caller appears as the container's gateway (decision record 0001). */
  constructor(db: Database, secrets: SecretStore, options: { clock?: () => number; countAddresses?: boolean; log?: (line: string) => void } = {}) {
    this.#db = db;
    this.#secrets = secrets;
    this.#clock = options.clock ?? Date.now;
    this.#countAddresses = options.countAddresses ?? false;
    this.#log = options.log ?? (() => {});
    this.#backoff = new Backoff(db, this.#clock);
    this.keys = new ApiKeys(db, this.#backoff, this.#clock, this.#countAddresses);
  }

  /** Everyone who asks is told when sessions end, so that what is open can be closed at once. */
  onSessionsEnded(listener: (sessionIds: string[]) => void): void { this.#sessionsEnded.push(listener); }
  /** Everyone who asks is told when all sessions and API keys of a person end at once, also when there were none: whoever is to be kept out could have set up something else. */
  onEverythingEnded(listener: (userId: string) => void): void { this.#everythingEnded.push(listener); }

  #user(row: Row): User {
    return { id: String(row.id), username: String(row.username), role: row.role as Role, secondFactor: row.second_factor === 1, disabled: row.disabled === 1, createdAt: String(row.created_at) };
  }
  user(id: string): User | undefined { const row = this.#db.get("SELECT * FROM users WHERE id = ?", id); return row && this.#user(row); }
  users(): User[] { return this.#db.all("SELECT * FROM users ORDER BY name_key").map((row) => this.#user(row)); }

  audit(user: string, action: string, detail = ""): void {
    this.#db.run('INSERT INTO audit (at, "user", action, detail) VALUES (?, ?, ?, ?)', now(), user, action, detail);
  }
  auditLog(before?: number): AuditEntry[] {
    return this.#db.all("SELECT * FROM audit WHERE id < ? ORDER BY id DESC LIMIT 200", before ?? Number.MAX_SAFE_INTEGER) as unknown as AuditEntry[];
  }

  needsSetup(): boolean { return this.#db.get("SELECT 1 AS one FROM users WHERE role = 'administrator' LIMIT 1") === undefined; }

  /** While there is no administrator, makes a fresh setup code when the last has expired (or always, on start). */
  offerSetupCode(always: boolean): void {
    if (!this.needsSetup()) return;
    const live = this.#db.get("SELECT 1 AS one FROM codes WHERE kind = 'setup' AND expires_at > ?", this.#clock());
    if (live && !always) return;
    this.#db.run("DELETE FROM codes WHERE kind = 'setup'");
    this.onSetupCode(this.issueCode("setup"));
  }
  issueCode(kind: keyof typeof codeLife, options: { userId?: string; role?: Role } = {}): string {
    const code = newCode();
    this.#db.run("INSERT INTO codes VALUES (?, ?, ?, ?, ?, ?, ?)", newId(), kind, sha256(code), options.userId ?? null, options.role ?? null, this.#clock() + codeLife[kind], this.#clock());
    return code;
  }
  #takeCode(kind: string, code: string): Row | undefined {
    const row = this.#db.get("DELETE FROM codes WHERE kind = ? AND code_hash = ? RETURNING *", kind, sha256(code.trim().toUpperCase()));
    return row && Number(row.expires_at) > this.#clock() ? row : undefined;
  }

  async create(username: string, password: string, role: Role): Promise<User> {
    const hash = await hashPassword(password);
    if (this.#db.get("SELECT 1 AS one FROM users WHERE name_key = ?", nameKey(username))) throw new UserError("conflict", "That username is taken. Choose another.");
    const id = newId();
    this.#db.run("INSERT INTO users (id, username, name_key, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)", id, username, nameKey(username), role, hash, now());
    return this.user(id) as User;
  }

  #blocked(subjects: string[]): SignInOutcome | undefined {
    const wait = Math.max(...subjects.map((subject) => this.#backoff.wait(subject)));
    if (wait <= 0) return undefined;
    const seconds = Math.ceil(wait / 1000);
    return { ok: false, problem: `Too many failed attempts. Try again in ${seconds < 90 ? `${seconds} seconds` : `${Math.ceil(seconds / 60)} minutes`}.`, retryAfterSeconds: seconds };
  }
  #subjects(name: string, caller: Caller): string[] { return [name, ...(this.#countAddresses ? [`address:${caller.address}`] : [])]; }

  async setup(input: { code: string; username: string; password: string }, caller: Caller): Promise<SignInOutcome> {
    if (!this.needsSetup()) return { ok: false, problem: "This server already has an administrator. Sign in instead." };
    const subjects = this.#subjects("setup", caller);
    const blocked = this.#blocked(subjects);
    if (blocked) return blocked;
    if (!this.#takeCode("setup", input.code)) {
      subjects.forEach((subject) => this.#backoff.fail(subject));
      this.offerSetupCode(false);
      return { ok: false, problem: "That setup code is wrong or has expired. The newest one is in the server's log." };
    }
    const user = await this.create(input.username, input.password, "administrator");
    this.audit(user.username, "administrator created");
    return this.#start(user, caller);
  }

  async acceptInvitation(input: { code: string; username: string; password: string }, caller: Caller): Promise<SignInOutcome> {
    const subjects = this.#subjects("invitation", caller);
    const blocked = this.#blocked(subjects);
    if (blocked) return blocked;
    if (this.#db.get("SELECT 1 AS one FROM users WHERE name_key = ?", nameKey(input.username))) return { ok: false, problem: "That username is taken. Choose another." };
    const code = this.#takeCode("invitation", input.code);
    if (!code) {
      subjects.forEach((subject) => this.#backoff.fail(subject));
      return { ok: false, problem: "That invitation is wrong, used or expired. Ask the administrator for a new one." };
    }
    const user = await this.create(input.username, input.password, (code.role ?? "member") as Role);
    this.audit(user.username, "invitation accepted");
    return this.#start(user, caller);
  }

  async signIn(input: { username: string; password: string; secondFactor?: string }, caller: Caller): Promise<SignInOutcome> {
    const name = input.username.trim();
    const subjects = this.#subjects(`user:${nameKey(name)}`, caller);
    const blocked = this.#blocked(subjects);
    if (blocked) return blocked;
    const row = this.#db.get("SELECT * FROM users WHERE name_key = ?", nameKey(name));
    // An unknown name costs the same time as a wrong password.
    const correct = await verifyPassword(input.password, row ? String(row.password_hash) : await (this.#decoy ??= hashPassword(newId())));
    // Others may have failed while this one was being checked. Without this, a burst of attempts would all count as the first.
    const late = this.#blocked(subjects);
    if (late) return late;
    if (!row || !correct || row.disabled === 1) {
      subjects.forEach((subject) => this.#backoff.fail(subject));
      this.audit(name.slice(0, 100), "sign-in failed", caller.address);
      return { ok: false, problem: "The username or password is wrong." };
    }
    const user = this.#user(row);
    if (user.secondFactor && !this.#checkSecondFactor(user.id, input.secondFactor)) {
      if (!input.secondFactor) return { ok: false, needsSecondFactor: true, problem: "Enter the code from your authenticator app." };
      subjects.forEach((subject) => this.#backoff.fail(subject));
      this.audit(user.username, "sign-in failed", "second factor");
      return { ok: false, needsSecondFactor: true, problem: "That code is wrong or was already used. Wait for the next one." };
    }
    subjects.forEach((subject) => this.#backoff.clear(subject));
    this.audit(user.username, "signed in", caller.address);
    return this.#start(user, caller);
  }

  async resetPassword(input: { username: string; code: string; password: string }, caller: Caller): Promise<SignInOutcome> {
    const subjects = this.#subjects(`reset:${nameKey(input.username)}`, caller);
    const blocked = this.#blocked(subjects);
    if (blocked) return blocked;
    const row = this.#db.get("SELECT * FROM users WHERE name_key = ?", nameKey(input.username));
    const known = row && this.#db.get("SELECT 1 AS one FROM codes WHERE kind = 'reset' AND user_id = ? AND code_hash = ?", String(row.id), sha256(input.code.trim().toUpperCase()));
    if (!row || !known || !this.#takeCode("reset", input.code)) {
      subjects.forEach((subject) => this.#backoff.fail(subject));
      return { ok: false, problem: "That reset code is wrong, used or expired. Ask the administrator for a new one." };
    }
    await this.setPassword(String(row.id), input.password);
    this.audit(String(row.username), "password reset with a code");
    if (row.disabled === 1) return { ok: false, problem: "This account is disabled. Ask the administrator." };
    return this.signIn({ username: String(row.username), password: input.password }, caller);
  }

  #start(user: User, caller: Caller): SignInOutcome {
    this.#factors.delete(user.id);
    const token = randomBytes(32).toString("base64url");
    const at = this.#clock();
    this.#db.run("INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?)", newId(), sha256(token), user.id, at, at, at + sessionIdle, caller.address, caller.browser.slice(0, 300));
    return { ok: true, token, user };
  }

  /** The signed-in person behind a cookie, or undefined. Every request starts here. */
  session(token: string | undefined): { id: string; user: User } | undefined {
    if (!token) return undefined;
    const at = this.#clock();
    const row = this.#db.get("SELECT id, user_id, created_at, expires_at, last_used_at FROM sessions WHERE token_hash = ?", sha256(token));
    if (!row) return undefined;
    const user = this.user(String(row.user_id));
    if (!user || user.disabled || Number(row.expires_at) <= at) { this.#endSessions([String(row.id)]); return undefined; }
    if (at - Number(row.last_used_at) > minute) {
      this.#db.run("UPDATE sessions SET last_used_at = ?, expires_at = ? WHERE id = ?", at, Math.min(at + sessionIdle, Number(row.created_at) + sessionLongest), String(row.id));
    }
    return { id: String(row.id), user };
  }
  sessionAlive(id: string): boolean {
    return this.#db.get("SELECT 1 AS one FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.expires_at > ? AND u.disabled = 0", id, this.#clock()) !== undefined;
  }
  sessions(userId: string, currentId: string): Session[] {
    const iso = (value: unknown) => new Date(Number(value)).toISOString();
    return this.#db.all("SELECT * FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_used_at DESC", userId, this.#clock()).map((row) => ({
      id: String(row.id), current: row.id === currentId, createdAt: iso(row.created_at), lastUsedAt: iso(row.last_used_at), expiresAt: iso(row.expires_at), address: String(row.address), browser: String(row.browser),
    }));
  }
  #endSessions(ids: string[]): void {
    for (const id of ids) this.#db.run("DELETE FROM sessions WHERE id = ?", id);
    if (!ids.length) return;
    this.#tellAll(this.#sessionsEnded, ids);
  }
  /** One that fails must not keep open what the others would close. */
  #tellAll<T>(listeners: readonly ((what: T) => void)[], what: T): void {
    for (const tell of listeners) try { tell(what); } catch (error) { this.#log(`Sessions ended: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`); }
  }
  endSession(userId: string, sessionId: string): void {
    if (!this.#db.get("SELECT 1 AS one FROM sessions WHERE id = ? AND user_id = ?", sessionId, userId)) throw new UserError("not-found", "That session has already ended.");
    this.#endSessions([sessionId]);
  }
  /** API keys go too: whoever is to be kept out could have made one. */
  endAllSessions(userId: string, exceptId?: string): void {
    this.keys.endAll(userId);
    this.#endSessions(this.#db.all("SELECT id FROM sessions WHERE user_id = ? AND id IS DISTINCT FROM ?", userId, exceptId ?? null).map((row) => String(row.id)));
    this.#tellAll(this.#everythingEnded, userId);
  }

  async setPassword(userId: string, password: string, keepSession?: string): Promise<void> {
    this.#db.run("UPDATE users SET password_hash = ? WHERE id = ?", await hashPassword(password), userId);
    this.endAllSessions(userId, keepSession);
  }

  /** The password (and second factor) again, for a sensitive action. Wrong ones count towards the back-off. */
  async confirm(user: User, given: { password: string; secondFactor?: string | undefined } | undefined): Promise<void> {
    if (!given) throw new UserError("password-required", "Enter your password to do this.");
    const subject = `user:${nameKey(user.username)}`;
    const blocked = this.#blocked([subject]);
    if (blocked && !blocked.ok) throw new UserError("wrong-password", blocked.problem);
    const row = this.#db.get("SELECT password_hash FROM users WHERE id = ?", user.id);
    const correct = row !== undefined && (await verifyPassword(given.password, String(row.password_hash)));
    const late = this.#blocked([subject]);
    if (late && !late.ok) throw new UserError("wrong-password", late.problem);
    if (!correct) {
      this.#backoff.fail(subject);
      throw new UserError("wrong-password", "That password is wrong.");
    }
    if (user.secondFactor && !given.secondFactor) throw new UserError("second-factor-required", "Enter the code from your authenticator app too.");
    if (user.secondFactor && !this.#checkSecondFactor(user.id, given.secondFactor)) {
      this.#backoff.fail(subject);
      throw new UserError("second-factor-required", "That code is wrong or was already used. Wait for the next one.");
    }
    this.#backoff.clear(subject);
  }

  /** Asked for every event sent to a browser, so it is remembered until something changes it or the person signs in again. */
  hasSecondFactor(userId: string): boolean {
    let known = this.#factors.get(userId);
    if (known === undefined) this.#factors.set(userId, (known = this.user(userId)?.secondFactor ?? false));
    return known;
  }
  startSecondFactor(user: User): { secret: string; uri: string } {
    const secret = newTotpSecret();
    this.#secrets.set(user.id, "totp-pending", secret);
    return { secret, uri: totpUri(user.username, secret) };
  }
  finishSecondFactor(user: User, code: string): void {
    const secret = this.#secrets.get(user.id, "totp-pending");
    if (!secret || matchTotp(secret, code, this.#clock()) === undefined) throw new UserError("invalid", "That code does not match. Check your device's clock and try the next code.");
    this.#secrets.set(user.id, "totp", secret);
    this.#secrets.delete(user.id, "totp-pending");
    this.#db.run("UPDATE users SET second_factor = 1 WHERE id = ?", user.id);
    this.#factors.delete(user.id);
    this.audit(user.username, "second factor added");
  }
  removeSecondFactor(user: User): void {
    this.#db.run("UPDATE users SET second_factor = 0 WHERE id = ?", user.id);
    this.#factors.delete(user.id);
    for (const name of ["totp", "totp-used"]) this.#secrets.delete(user.id, name);
    this.audit(user.username, "second factor removed");
  }
  #checkSecondFactor(userId: string, code: string | undefined): boolean {
    const secret = this.#secrets.get(userId, "totp");
    const counter = secret && code ? matchTotp(secret, code, this.#clock()) : undefined;
    if (counter === undefined || counter <= Number(this.#secrets.get(userId, "totp-used") ?? 0)) return false;
    this.#secrets.set(userId, "totp-used", String(counter));
    return true;
  }

  #codeWithEnd(kind: "invitation" | "reset", options: { userId?: string; role?: Role }): { code: string; expiresAt: string } {
    return { code: this.issueCode(kind, options), expiresAt: new Date(this.#clock() + codeLife[kind]).toISOString() };
  }
  invite(role: Role): { code: string; expiresAt: string } { return this.#codeWithEnd("invitation", { role }); }
  resetCode(userId: string): { code: string; expiresAt: string } { this.#db.run("DELETE FROM codes WHERE kind = 'reset' AND user_id = ?", userId); return this.#codeWithEnd("reset", { userId }); }
  invitations(): { id: string; role: Role; expiresAt: string }[] {
    return this.#db.all("SELECT * FROM codes WHERE kind = 'invitation' AND expires_at > ? ORDER BY expires_at", this.#clock()).map((row) => ({ id: String(row.id), role: row.role as Role, expiresAt: new Date(Number(row.expires_at)).toISOString() }));
  }
  withdrawInvitation(id: string): void { this.#db.run("DELETE FROM codes WHERE id = ? AND kind = 'invitation'", id); }
  setRole(userId: string, role: Role): void { this.#db.run("UPDATE users SET role = ? WHERE id = ?", role, userId); }
  setDisabled(userId: string, disabled: boolean): void {
    this.#db.run("UPDATE users SET disabled = ? WHERE id = ?", disabled ? 1 : 0, userId);
    if (disabled) this.endAllSessions(userId);
  }
  administrators(): number { return Number(this.#db.get("SELECT count(*) AS n FROM users WHERE role = 'administrator' AND disabled = 0")?.n ?? 0); }
  remove(userId: string): void {
    this.endAllSessions(userId);
    this.#db.run("DELETE FROM users WHERE id = ?", userId);
    this.#secrets.deleteAll(userId);
  }
}
