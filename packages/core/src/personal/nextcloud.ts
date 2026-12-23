import { accountError, type Fetch, said } from "@newharness/runtime";
import { z } from "zod";
import { notFound, UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import { newId } from "../storage/ids.ts";

/** What a Nextcloud gave after the person agreed there: a password for this app alone. */
export type Granted = { user: string; password: string };
type Wait = { userId: string; base: URL; endpoint: string; token: string; ends: number; /** The server gives it only once, and what follows can fail. */ granted?: Granted };

const lasts = 20 * 60_000;
const most = { waits: 5, bytes: 64 * 1024, ms: 20_000 };
/** Kept in memory alone, because a password can be in it. */
const kept = new WeakMap<Services["spaces"], Map<string, Wait>>();
function waitsOf({ spaces }: Pick<Services, "spaces">): Map<string, Wait> {
  let waits = kept.get(spaces);
  if (!waits) kept.set(spaces, (waits = new Map()));
  for (const [id, { ends }] of waits) if (ends <= Date.now()) waits.delete(id);
  return waits;
}

const Begun = z.object({ poll: z.object({ token: z.string().min(1).max(1000), endpoint: z.string().max(2000) }), login: z.string().max(2000) });
const Agreed = z.object({ server: z.string().max(2000), loginName: z.string().min(1).max(300), appPassword: z.string().min(1).max(1000) });

const folderOf = (url: URL) => url.pathname.replace(/\/+$/, "");
/** Refuses an address elsewhere. The password would go there, or the person would be led there to sign in. */
function sameServer(base: URL, named: string, folder = false): string {
  const url = URL.parse(named);
  if (!url || url.origin !== base.origin || url.username || url.password || (folder && folderOf(url) !== folderOf(base))) {
    throw new UserError("refused", `${base.host} says that its address is ${url ? said(folder ? `${url.origin}${folderOf(url)}` : url.origin) : "another one"}. Enter that address if it is yours, or correct it in the settings of your Nextcloud.`);
  }
  return url.href;
}

async function ask<T>(fetch: Fetch, base: URL, address: string, shape: z.ZodType<T>, body?: string): Promise<T | null> {
  let status: number, text = "";
  try {
    // Nextcloud names the password after the program that asks for it.
    const answer = await fetch(address, { method: "POST", headers: { "user-agent": "NewHarness", accept: "application/json", "accept-encoding": "identity", ...(body !== undefined && { "content-type": "application/x-www-form-urlencoded" }) }, ...(body !== undefined && { body }), signal: AbortSignal.timeout(most.ms) });
    ({ status } = answer);
    const reader = new TextDecoder();
    for await (const piece of answer.body ?? []) { text += reader.decode(piece as Uint8Array, { stream: true }); if (text.length > most.bytes) break; }
  } catch (error) { throw new UserError("unavailable", error instanceof Error && error.name === "TimeoutError" ? `${base.hostname} did not answer in time.` : accountError(error, base.hostname).message); }
  if (body !== undefined && status === 404) return null;
  let value: unknown;
  try { value = JSON.parse(text); } catch { /* said below */ }
  const read = shape.safeParse(value);
  // Without its words: they can hold the password.
  if (status !== 200 || !read.success) throw new UserError("unavailable", `${base.host} did not answer like a Nextcloud. Check the address.`);
  return read.data;
}

/** Asks for a page where the person agrees. Whoever has the `waitId` can end it, if it is the same person. */
export async function beginNextcloud(s: Pick<Services, "spaces" | "fetchFor">, userId: string, base: URL): Promise<{ url: string; waitId: string }> {
  const begun = await ask(s.fetchFor("connector", userId), base, new URL("index.php/login/v2", base).href, Begun) as z.infer<typeof Begun>;
  const [url, endpoint] = [sameServer(base, begun.login), sameServer(base, begun.poll.endpoint)];
  const waits = waitsOf(s), own = [...waits].filter(([, wait]) => wait.userId === userId);
  for (const [id] of own.slice(0, Math.max(0, own.length - most.waits + 1))) waits.delete(id);
  const waitId = newId();
  waits.set(waitId, { userId, base, endpoint, token: begun.poll.token, ends: Date.now() + lasts });
  return { url, waitId };
}

/** Where the person began, for whoever began it. */
export function nextcloudOf(s: Pick<Services, "spaces">, userId: string, waitId: string): URL {
  const wait = waitsOf(s).get(waitId);
  if (wait?.userId !== userId) throw notFound("sign-in at a Nextcloud");
  return wait.base;
}
/** Asks whether the person has agreed, and gives what they agreed to. */
export async function askNextcloud(s: Pick<Services, "spaces" | "fetchFor">, userId: string, waitId: string): Promise<Granted> {
  const base = nextcloudOf(s, userId, waitId), wait = waitsOf(s).get(waitId) as Wait;
  if (wait.granted) return wait.granted;
  const agreed = await ask(s.fetchFor("connector", userId), base, wait.endpoint, Agreed, new URLSearchParams({ token: wait.token }).toString());
  if (!agreed) throw new UserError("unavailable", "Your Nextcloud has not said yes yet. Agree there first, then press Done.");
  sameServer(base, agreed.server, true);
  return wait.granted = { user: agreed.loginName, password: agreed.appPassword };
}
export function forgetNextcloud(s: Pick<Services, "spaces">, waitId: string): void { waitsOf(s).delete(waitId); }
/** Nothing of a person who deletes everything stays. */
export function forgetNextcloudOf(s: Pick<Services, "spaces">, userId: string): void { const waits = waitsOf(s); for (const [id, wait] of waits) if (wait.userId === userId) waits.delete(id); }
