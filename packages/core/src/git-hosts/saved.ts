import type { GitHost } from "@newharness/protocol";
import { notFound, UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";
import { type Account, accountOf } from "./account.ts";
import { type GitHosts, hostOf } from "./index.ts";
import { refusedToken } from "./request.ts";
import type { Repository, SignIn } from "./types.ts";

type Stored = Omit<GitHost, "id" | "version">;
type Needs = Pick<Services, "secrets" | "bus">;

const secretName = (id: string) => `githost:${id}:token`;
const tokenGone = "The token was removed because the address was changed. Enter a token.";

/** Only the host itself, so that nobody takes a token for one repository or folder of it. */
function addressOf(text: string): string {
  const given = text.trim(), url = URL.parse(/^[a-z][a-z0-9+.-]*:\/\//i.test(given) ? given : `https://${given}`);
  if (url?.username || url?.password) throw new UserError("invalid", "Put the token in its own field, not in the address.");
  const host = url && hostOf(url.href);
  if (!host) throw new UserError("invalid", "Use the address of the host, like https://github.com.");
  if (url.pathname !== "/" || url.search || url.hash) throw new UserError("invalid", `Use only the address of the host itself: ${host.origin}`);
  return host.origin;
}
function checked(token: string | undefined): string | undefined {
  const text = token?.trim();
  // Anything else cannot be sent, and the failure would name it.
  if (text && !/^[\x21-\x7e]+$/.test(text)) throw new UserError("invalid", "A token has only letters, digits and signs, without spaces. Copy it again.");
  return text || undefined;
}

/** A person's accounts at git hosts. A token leaves here only as a sign-in for the address it was entered for, and nothing that is shown holds it. */
export class SavedHosts {
  readonly #s: Needs;
  readonly #hosts: GitHosts;
  constructor(services: Needs, hosts: GitHosts) { this.#s = services; this.#hosts = hosts; }

  list(space: UserSpace): GitHost[] {
    return space.db.all("SELECT * FROM git_hosts ORDER BY id").map((row) => ({ ...(JSON.parse(String(row.body)) as Stored), id: String(row.id), version: Number(row.version) }));
  }
  #find(space: UserSpace, id: string): GitHost {
    const host = this.list(space).find((each) => each.id === id);
    if (!host) throw notFound("git host");
    return host;
  }
  #token(space: UserSpace, id: string): string | undefined { return this.#s.secrets.get(space.id, secretName(id)); }
  #write(space: UserSpace, id: string, stored: Stored): GitHost {
    const body = JSON.stringify(stored);
    space.db.run("INSERT INTO git_hosts VALUES (?, 1, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET version = git_hosts.version + 1, hash = excluded.hash, updated_at = excluded.updated_at, body = excluded.body", id, sha256(body), now(), body);
    this.#s.bus.toUser(space.id, { type: "gitHosts.changed" });
    return this.#find(space, id);
  }
  #change(space: UserSpace, { id, version: _version, ...stored }: GitHost, change: Partial<Stored>): GitHost { return this.#write(space, id, { ...stored, ...change }); }

  signIns(space: UserSpace): SignIn[] {
    return this.list(space).flatMap(({ id, address, userName }) => { const token = this.#token(space, id); return token ? [{ id, address, userName, token }] : []; });
  }
  accountFor(space: UserSpace, { address }: Repository): GitHost | undefined {
    const id = this.#signInFor(space, address)?.id;
    return id === undefined ? undefined : this.#find(space, id);
  }
  /** Scheme, host and port all have to be the same. */
  #signInFor(space: UserSpace, address: string): SignIn | undefined {
    const origin = hostOf(address)?.origin;
    return origin === undefined ? undefined : this.signIns(space).find((each) => each.address === origin);
  }
  /** For the server's own git. */
  credentialFor(space: UserSpace, address: URL): { username: string; password: string; ofHost: true } | null {
    const signIn = this.#signInFor(space, address.origin);
    return signIn ? { username: signIn.userName, password: signIn.token, ofHost: true } : null;
  }

  async save(space: UserSpace, input: { id?: string | undefined; address: string; token?: string | undefined }): Promise<GitHost> {
    const before = input.id === undefined ? undefined : this.#find(space, input.id);
    const address = addressOf(input.address), token = checked(input.token);
    this.#needOnly(space, address, before?.id);
    if (!token) {
      if (before && before.address !== address) throw new UserError("invalid", "Enter the token for the new address.");
      if (!before || !this.#token(space, before.id)) throw new UserError("invalid", "Enter a token.");
      return this.test(space, before.id);
    }
    // Gone before the new address is asked anything, so that the old token can never get there.
    if (before && before.address !== address && this.#token(space, before.id)) {
      this.#s.secrets.delete(space.id, secretName(before.id));
      this.#change(space, before, { problem: tokenGone });
    }
    const id = before?.id ?? newId();
    const { kind, ...account } = await this.#ask(space, { id, address, userName: "", token });
    // It may have been removed, or another one saved, while the host was asked.
    if (before) this.#find(space, id);
    this.#needOnly(space, address, id);
    const host = this.#write(space, id, { kind, address, ...account, problem: "" });
    this.#s.secrets.set(space.id, secretName(id), token);
    return host;
  }
  /** Two for one address would leave open which token is used. */
  #needOnly(space: UserSpace, address: string, id: string | undefined): void {
    if (this.list(space).some((each) => each.address === address && each.id !== id)) throw new UserError("conflict", `You have saved ${address} already. Change that entry.`);
  }
  async #ask(space: UserSpace, signIn: SignIn): Promise<Account & Pick<GitHost, "kind">> {
    const { adapter, ask } = await this.#hosts.at(space, signIn, new AbortController().signal);
    return { kind: adapter.kind, ...(await accountOf(adapter.kind, ask, signIn.token)) };
  }

  async test(space: UserSpace, id: string): Promise<GitHost> {
    const { address, userName } = this.#find(space, id), token = this.#token(space, id);
    if (!token) throw new UserError("invalid", "Enter a token.");
    try {
      const account = await this.#ask(space, { id, address, userName, token });
      const current = this.#find(space, id);
      // Another token was entered meanwhile, and this answer is not about it.
      return this.#token(space, id) === token ? this.#change(space, current, { ...account, problem: "" }) : current;
    } catch (error) {
      // A refused token is noted with the host, which says it better than a message that goes away.
      if (error instanceof UserError && error.message === refusedToken) return this.#find(space, id);
      throw error;
    }
  }
  /** The host refused this token. One that was replaced meanwhile says nothing about the new one. */
  refused(space: UserSpace, { id, token }: SignIn): void {
    const host = this.list(space).find((each) => each.id === id);
    if (host && host.problem !== refusedToken && this.#token(space, id) === token) this.#change(space, host, { problem: refusedToken });
  }

  /** With its token, and with what is kept of its pull requests. Gives what was removed. */
  remove(space: UserSpace, id: string): GitHost {
    const host = this.#find(space, id);
    this.#s.secrets.delete(space.id, secretName(id));
    space.db.run("DELETE FROM git_hosts WHERE id = ?", id);
    this.#s.bus.toUser(space.id, { type: "gitHosts.changed" });
    return host;
  }
}
