import { UserError } from "../errors.ts";
import { forgejo, gitea } from "./forgejo.ts";
import { github } from "./github.ts";
import { gitlab } from "./gitlab.ts";
import type { HostRequests, Way } from "./request.ts";
import type { FullAdapter } from "./types.ts";

type Answer = { status: number; its: Record<string, unknown> };
const hasVersion = ({ status, its }: Answer) => status === 200 && typeof its.version === "string";
/** A Forgejo or Gitea that shows nothing without a sign-in. */
const isClosed = ({ status, its }: Answer) => status === 403 && its.message === "Only signed in user is allowed to call APIs.";

/** Asked in this order: Forgejo also answers as Gitea does. GitLab tells its version to nobody without a sign-in, and says so in its own words. */
const signs: { path: string; adapter: FullAdapter; fits: (answer: Answer) => boolean }[] = [
  { path: "/api/forgejo/v1/version", adapter: forgejo, fits: (answer) => hasVersion(answer) || isClosed(answer) },
  { path: "/api/v1/version", adapter: gitea, fits: (answer) => hasVersion(answer) || isClosed(answer) },
  { path: "/api/v4/version", adapter: gitlab, fits: (answer) => hasVersion(answer) || (answer.status === 401 && answer.its.message === "401 Unauthorized") },
  { path: "/api/v3/meta", adapter: github, fits: ({ status, its }) => status === 200 && typeof its.verifiable_password_authentication === "boolean" },
];

export const noKind = "This address does not answer like GitHub, GitLab, Forgejo or Gitea.";
/** What kind of host answers at an address. Without a sign-in, because each kind takes it in another way. */
export async function kindOf(requests: HostRequests, way: Omit<Way, "adapter" | "signIn"> & { signIn: undefined }): Promise<FullAdapter> {
  const ask = requests.ask({ ...way, adapter: { name: way.address.hostname, base: (address) => address, headers: () => ({ accept: "application/json" }) } });
  for (const { path, adapter, fits } of signs) {
    const { status, body } = await ask(path, { asIs: true });
    let its: unknown;
    try { its = JSON.parse(Buffer.from(body).toString("utf8")); } catch { /* It is another kind of server. */ }
    if (typeof its === "object" && its !== null && fits({ status, its: its as Record<string, unknown> })) return adapter;
  }
  throw new UserError("unavailable", noKind);
}
