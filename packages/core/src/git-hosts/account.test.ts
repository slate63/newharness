import { expect, it } from "vitest";
import { UserError } from "../errors.ts";
import { accountOf } from "./account.ts";
import type { HostKind, HostRequest } from "./types.ts";

type Answer = { status?: number; headers?: Record<string, string>; body: unknown } | Error;
const read = (kind: HostKind, answers: Record<string, Answer>) => {
  const ask: HostRequest = async (path) => {
    const answer = answers[path] ?? new UserError("not-found", "unknown");
    if (answer instanceof Error) throw answer;
    return { status: answer.status ?? 200, headers: new Headers(answer.headers), body: Buffer.from(typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body)) };
  };
  return accountOf(kind, ask, "kingfisher-one");
};

it("reads what GitLab tells about a token, and does without it", async () => {
  const user = { body: { username: "ada" } }, self = "/personal_access_tokens/self";
  expect(await read("gitlab", { "/user": user, [self]: { body: { scopes: ["api"], expires_at: "2027-03-01" } } })).toEqual({ userName: "ada", rights: ["api"], missing: [], expiresAt: "2027-03-01T00:00:00.000Z" });
  expect(await read("gitlab", { "/user": user, [self]: { body: { scopes: ["read_api"], expires_at: null } } })).toEqual({ userName: "ada", rights: ["read_api"], missing: ["api"], expiresAt: null });
  // Not known is not the same as missing.
  for (const answer of [new UserError("refused", "no"), { body: {} }, { body: "<html>" }]) expect(await read("gitlab", { "/user": user, [self]: answer })).toEqual({ userName: "ada", rights: [], missing: [], expiresAt: null });
  await expect(read("gitlab", { "/user": user, [self]: new Error("a fault of ours") })).rejects.toThrow("a fault of ours");
});

it("says of Forgejo and Gitea only whose token it is", async () => {
  for (const kind of ["forgejo", "gitea"] as const) expect(await read(kind, { "/user": { body: { login: "ada" } } })).toEqual({ userName: "ada", rights: [], missing: [], expiresAt: null });
});

it("takes no name that git would read as something else, and nothing that holds the token", async () => {
  for (const login of ["", "a:b", "a b", "a\nb", 5, undefined, "kingfisher-one"]) await expect(read("github", { "/user": { body: { login } } }), String(login)).rejects.toThrow("cannot be used");
  await expect(read("github", { "/user": { body: { login: "ada" }, headers: { "x-oauth-scopes": "repo, kingfisher-one" } } })).rejects.toThrow("cannot be used");
  expect(await read("github", { "/user": { body: { login: "ada" }, headers: { "github-authentication-token-expiration": "soon" } } })).toMatchObject({ expiresAt: null });
});
