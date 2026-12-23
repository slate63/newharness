import { randomBytes } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import type { Start } from "@newharness/protocol";
import { Backoff } from "../accounts/backoff.ts";
import { addressOf } from "../address/address.ts";
import { UserError } from "../errors.ts";
import { discard, takeBody } from "../server/body.ts";
import type { Route } from "../server/http.ts";
import type { Caller, Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import { describeArrivals } from "./content.ts";
import { checkCall } from "./signatures.ts";
import { startsOf } from "./starts.ts";

/** The way to an address, and what `http.ts` passes over when it reads cookies. */
export const startPath = "/api/start/";
const largestCall = 1024 * 1024;
const idForm = /^[\w-]{22}$/;
const secretName = (id: string): string => `start:${id}`;

const idOf = ({ db }: Services, userId: string, startId: string): string | undefined => {
  const row = db.get("SELECT id FROM start_addresses WHERE user_id = ? AND start_id = ? AND ended = 0", userId, startId);
  return row && String(row.id);
};

/** The start with the address other programs call, as the person who asks reaches this server. */
export function withAddress(s: Services, { user, origin }: Pick<Caller, "user" | "origin">, start: Start): Start {
  const id = start.when.kind === "address" ? idOf(s, user.id, start.id) : undefined;
  return id === undefined ? start : { ...start, address: `${addressOf(s).origin() ?? origin}${startPath}${id}` };
}

/** Ends the address of a start for good. */
export function endAddress(s: Services, userId: string, startId: string): void {
  const id = idOf(s, userId, startId);
  if (id === undefined) return;
  s.db.run("UPDATE start_addresses SET ended = 1 WHERE id = ?", id);
  s.secrets.delete(userId, secretName(id));
}
/** Gives a start that other programs call an address, and takes it from one that they no longer do. */
export function settleAddress(s: Services, userId: string, start: Start): void {
  if (start.when.kind !== "address") endAddress(s, userId, start.id);
  else if (idOf(s, userId, start.id) === undefined) s.db.run("INSERT INTO start_addresses (id, user_id, start_id) VALUES (?, ?, ?)", randomBytes(16).toString("base64url"), userId, start.id);
}
/** Everything of a person whose account is removed. */
export const forgetAddresses = ({ db }: Services, userId: string): void => { db.run("DELETE FROM start_addresses WHERE user_id = ?", userId); };

/** Makes the secret, which is shown this once. The one before is worthless from now on. */
export function newSecret(s: Services, caller: Caller, startId: string): { address: string; secret: string; reach: "home" | "public" } {
  const { user, space } = caller;
  const start = startsOf(s).get(space, startId);
  if (start.when.kind !== "address") throw new UserError("invalid", "Only work that another program starts has a secret.");
  settleAddress(s, user.id, start);
  const secret = `st_${randomBytes(32).toString("base64url")}`;
  // Signatures need the whole of it, so a hash would not do.
  s.secrets.set(user.id, secretName(idOf(s, user.id, startId) as string), secret);
  s.accounts.audit(user.username, "made a secret for a start", start.name);
  return { address: withAddress(s, caller, start).address as string, secret, reach: addressOf(s).reach() };
}

type Called = { space: UserSpace; start: Start; secret: string };
/** What an address starts, while it can. */
function calledBy(s: Services, id: string): Called | undefined {
  const row = idForm.test(id) ? s.db.get("SELECT user_id, start_id FROM start_addresses WHERE id = ? AND ended = 0", id) : undefined;
  const user = row && s.accounts.user(String(row.user_id));
  if (!row || !user || user.disabled) return undefined;
  const space = s.spaces.get(user.id);
  const start = startsOf(s).list(space).find((each) => each.id === String(row.start_id));
  const secret = s.secrets.get(user.id, secretName(id));
  return start?.enabled && start.when.kind === "address" && secret !== undefined ? { space, start, secret } : undefined;
}

const text = (value: unknown): string => (typeof value === "string" ? value.slice(0, 500) : "");
const part = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null ? value as Record<string, unknown> : {});
/** What the model reads of a call. The first lines are read from the places where git hosts put them, and the body follows as it came. */
function describeCall(headers: IncomingHttpHeaders, body: Buffer): string {
  const sent = body.toString("utf8");
  let json: Record<string, unknown> = {};
  try { json = part(JSON.parse(sent)); } catch { /* It need not be JSON. */ }
  const about = part(json.issue ?? json.pull_request ?? json.release ?? json.object_attributes ?? json.head_commit);
  const author = part(json.sender ?? json.user);
  return describeArrivals([{
    event: text(headers["x-github-event"] ?? headers["x-gitlab-event"] ?? headers["x-forgejo-event"] ?? headers["x-gitea-event"]),
    title: text(about.title) || text(about.name) || text(about.message), author: text(author.login) || text(author.username), address: text(about.html_url) || text(about.url), text: sent,
  }]);
}

/**
 * `POST /api/start/<id>`: another program starts work of a person. Nobody is signed in here and no cookie is looked at. The secret is checked before
 * the wait after wrong tries, so that whoever knows only the address cannot keep the right caller out.
 */
export function startRoute(s: Services): Route {
  const backoff = new Backoff(s.db);
  return async (request, response, url) => {
    if (!url.pathname.startsWith(startPath) || request.method !== "POST") return false;
    const answer = (status: number, body: object, waitMs?: number): true => {
      response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff", ...(waitMs === undefined ? {} : { "retry-after": String(Math.ceil(waitMs / 1000)) }) }).end(JSON.stringify(body));
      return true;
    };
    const notAccepted = { problem: "Not accepted." };
    // A browser says where a page is from. No page has any business here, this server's own neither.
    if (request.headers.origin !== undefined) { discard(request); return answer(401, notAccepted); }
    let body: Buffer | undefined;
    // Whoever hung up needs no answer.
    try { body = await takeBody(request, largestCall); } catch { response.destroy(); return true; }
    if (!body) return answer(413, { problem: "Too large." });

    const id = url.pathname.slice(startPath.length);
    const called = calledBy(s, id);
    const check = called?.start.when.kind === "address" ? checkCall(called.start.when.check, request.headers, body, called.secret, Date.now()) : undefined;
    if (!called || !check?.ok) {
      // What cannot be an address at all is counted together, so that nobody fills the table with long ones.
      const subjects = [`start:${idForm.test(id) ? id : ""}`, ...(s.config.countAddresses ? [`start-address:${String(request.headers["x-nh-client"] ?? "")}`] : [])];
      const wait = Math.max(...subjects.map((subject) => backoff.wait(subject)));
      if (wait > 0) return answer(429, { problem: "Too many attempts." }, wait);
      for (const subject of subjects) backoff.fail(subject);
      return answer(401, notAccepted);
    }

    const { space, start } = called;
    const starts = startsOf(s);
    const taken = starts.takeCall(space, start, check.key, describeCall(request.headers, body));
    if (taken.is === "full") return answer(429, { problem: "Too many calls." }, taken.waitMs);
    if (taken.is === "known") return answer(200, { accepted: false, reason: "Already received." });
    s.db.run("UPDATE start_addresses SET last_used_at = ? WHERE id = ?", Date.now(), id);
    answer(202, { accepted: true });
    // It is written down, so the clock of the starts tries again when this fails.
    try { starts.beginCalled(space, start.id); } catch (error) { s.config.log(`Start ${start.id}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`); }
    return true;
  };
}
