import type { GitHost } from "@newharness/protocol";
import { z } from "zod";
import { UserError } from "../errors.ts";
import type { HostKind, HostReply, HostRequest } from "./types.ts";

/** What a host says about a token. */
export type Account = Pick<GitHost, "userName" | "rights" | "missing" | "expiresAt">;

/** It goes to git as the user name, where a colon would end it. */
const Name = z.string().regex(/^[^\s\p{C}:]{1,200}$/u);
const Right = z.string().min(1).max(100);
const Self = z.object({ scopes: z.array(Right).max(100).optional(), expires_at: z.string().nullish() });

function answerOf<Shape extends z.ZodType>({ status, body }: HostReply, shape: Shape): z.infer<Shape> | undefined {
  if (status !== 200) return undefined;
  try { return shape.safeParse(JSON.parse(Buffer.from(body).toString("utf8"))).data; } catch { return undefined; }
}
const timeOf = (text: string | null | undefined): string | null => { const at = Date.parse(text ?? ""); return Number.isNaN(at) ? null : new Date(at).toISOString(); };
const lacking = (rights: string[], needed: string): string[] => (rights.includes(needed) ? [] : [needed]);

async function ofGitHub(ask: HostRequest): Promise<Account | undefined> {
  const reply = await ask("/user"), user = answerOf(reply, z.object({ login: Name }));
  // Only a classic token has scopes. What a fine-grained one may do is not told.
  const scopes = reply.headers.get("x-oauth-scopes")?.split(",").map((each) => each.trim()).filter((each) => Right.safeParse(each).success);
  return user && { userName: user.login, rights: scopes ?? [], missing: scopes ? lacking(scopes, "repo") : [], expiresAt: timeOf(reply.headers.get("github-authentication-token-expiration")) };
}
async function ofGitLab(ask: HostRequest): Promise<Account | undefined> {
  const user = answerOf(await ask("/user"), z.object({ username: Name }));
  if (!user) return undefined;
  // Some kinds of token may not ask about themselves, and work all the same.
  const self = await ask("/personal_access_tokens/self").then((reply) => answerOf(reply, Self), (error: unknown) => { if (error instanceof UserError) return undefined; throw error; });
  return { userName: user.username, rights: self?.scopes ?? [], missing: self?.scopes ? lacking(self.scopes, "api") : [], expiresAt: timeOf(self?.expires_at) };
}
/** Forgejo and Gitea tell what a token may do only to somebody who gives the password. */
async function ofForgejo(ask: HostRequest): Promise<Account | undefined> {
  const user = answerOf(await ask("/user"), z.object({ login: Name }));
  return user && { userName: user.login, rights: [], missing: [], expiresAt: null };
}
const ways: Record<HostKind, (ask: HostRequest) => Promise<Account | undefined>> = { github: ofGitHub, gitlab: ofGitLab, forgejo: ofForgejo, gitea: ofForgejo };

/** Whose token it is and what it may do. `ask` sends it along. */
export async function accountOf(kind: HostKind, ask: HostRequest, token: string): Promise<Account> {
  const account = await ways[kind](ask);
  // What comes back here is shown. A host that repeats the token must not bring it onto a page.
  if (!account || JSON.stringify(account).includes(token)) throw new UserError("unavailable", "The git host gave an answer about this account that cannot be used.");
  return account;
}
