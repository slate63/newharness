import { type Attachment, isServerOf } from "@newharness/protocol";
import { reach } from "../address/reach.ts";
import { clientMetadata, documentAddress, returnAddress } from "../connectors/sign-in.ts";
import { mkdirSync, rmSync } from "node:fs";
import { readBundle, readConfig } from "../connectors/config.ts";
import { withListed } from "../connectors/add-service.ts";
import { toolHash } from "../connectors/history.ts";
import { appSecret } from "../connectors/manager.ts";
import { devicesOf } from "../devices/devices.ts";
import { notFound, UserError } from "../errors.ts";
import { newId } from "../storage/ids.ts";
import { readBody } from "./body.ts";
import type { Route } from "./http.ts";
import type { Caller, Handlers, Services } from "./services.ts";
import { fromOwnPageOrKey } from "../web/origin.ts";

function mayChange(s: Services, { user }: Caller, id: string): void {
  if (s.connectors.describe(user.id, id).scope === "shared" && user.role !== "administrator") throw new UserError("refused", "Only an administrator can change a shared MCP server.");
}
/** One that the file of a workspace named is agreed to as that file says it, on the workspace's page. */
function isEditable(s: Services, { user }: Caller, id: string): void {
  if (s.connectors.describe(user.id, id).workspaceId) throw new UserError("refused", "This MCP server comes from a workspace's file. Change it there.");
}
function isOwn(s: Services, { user }: Caller, id: string, words: string): void { if (s.connectors.describe(user.id, id).plugin) throw new UserError("refused", words); }
/** One credential for everyone is the server's own, so a member can neither replace nor end that sign-in. */
export function maySignIn(s: Services, { user }: Caller, id: string): void {
  if (s.connectors.describe(user.id, id).sharedCredential && user.role !== "administrator") throw new UserError("refused", "The administrator signs in to this MCP server for everyone.");
}
/** The client secret of a shared MCP server belongs to the administrator's app at the service. */
function mayGive(s: Services, { user }: Caller, id: string, values: Record<string, string>): void {
  const { scope, transport } = s.connectors.describe(user.id, id);
  if (user.role !== "administrator" && scope === "shared" && transport.type === "remote" && transport.clientSecret && appSecret in values) throw new UserError("refused", "Only an administrator can set the client secret of a shared MCP server.");
}
/** A program writes where it likes in a folder it is given, which is right only for one that the server made. */
function mayMount(s: Services, { space }: Caller, workspaces: readonly string[]): void {
  for (const id of workspaces) {
    const refusal = s.workspaceManager.has(space, id) ? s.workspaceManager.programRefusal(space, id) : undefined;
    if (refusal) throw new UserError("refused", refusal);
  }
}
/** Whether a program can run for this person at all: here, or on one of their computers. */
const runsPrograms = (s: Services, { user }: Pick<Caller, "user">): boolean => s.sandbox().available || devicesOf(s).list(user.id).some(({ abilities }) => abilities.includes("programs"));
export const connectorHandlers: Handlers = {
  "connectors.list": { run: (_p, { user, by }, s) => { if (by.kind !== "key" || by.access === "change") s.connectors.wake(user.id); return s.connectors.list(user.id); } },
  "connectors.readConfig": { run: ({ text }, caller, s) => readConfig(text, { runsPrograms: runsPrograms(s, caller) }).map((draft) => withListed(s, draft)) },
  "connectors.save": {
    sensitive: true,
    run: async (input, caller, s) => {
      const { user } = caller;
      if (input.scope === "shared" && user.role !== "administrator") throw new UserError("refused", "Only an administrator can add a shared MCP server.");
      if (input.scope === "personal" && user.role !== "administrator" && !s.features.has("personal-connectors")) throw new UserError("unavailable", "Personal MCP servers are not available yet.");
      if (input.id) { mayChange(s, caller, input.id); isEditable(s, caller, input.id); isOwn(s, caller, input.id, "This MCP server comes from a plugin and cannot be edited."); }
      const saved = await s.connectors.save(user.id, input);
      if (input.scope === "shared") s.accounts.audit(user.username, input.id ? "changed a shared MCP server" : "added a shared MCP server", saved.name);
      return saved;
    },
  },
  "connectors.delete": {
    sensitive: true,
    run: async ({ id }, caller, s) => { mayChange(s, caller, id); isOwn(s, caller, id, "This MCP server comes from a plugin. Remove the plugin, or switch the MCP server off."); const { name, scope } = s.connectors.describe(caller.user.id, id); await s.connectors.delete(caller.user.id, id); if (scope === "shared") s.accounts.audit(caller.user.username, "removed a shared MCP server", name); return {}; },
  },
  "connectors.setValues": { sensitive: true, run: ({ id, values }, caller, s) => { mayGive(s, caller, id, values); return s.connectors.setValues(caller.user.id, id, values); } },
  "connectors.enable": { sensitive: ({ enabled }) => enabled, run: ({ id, enabled }, { user }, s) => s.connectors.enable(user.id, id, enabled) },
  "connectors.consent": { sensitive: true, run: ({ id, consent, hosts, workspaces }, caller, s) => { isEditable(s, caller, id); mayMount(s, caller, workspaces ?? []); return s.connectors.consent(caller.user.id, id, consent, hosts, workspaces); } },
  "connectors.runOn": { run: async ({ id, device }, { user }, s) => { await s.connectors.runOn(user.id, id, device); return {}; } },
  "connectors.allowHost": { sensitive: true, run: ({ id, host }, { user }, s) => s.connectors.allowHost(user.id, id, host) },
  "connectors.restart": { run: ({ id }, { user }, s) => s.connectors.restart(user.id, id) },
  "connectors.setTool": { sensitive: ({ setting }) => setting === "allow", run: ({ id, tool, setting, hash }, { user }, s) => {
    const now = hash === undefined || setting !== "allow" ? undefined : s.connectors.toolNow(user.id, id, tool);
    if (setting === "allow" && hash !== undefined && (!now || toolHash(now) !== hash)) throw new UserError("conflict", "This tool has changed since the page showed it, so it was not allowed. Read it again first.");
    return s.connectors.setTool(user.id, id, tool, setting, now);
  } },
  "connectors.setAlwaysLoad": {
    run: ({ id, alwaysLoad }, { user }, s) => {
      if (s.connectors.describe(user.id, id).workspaceId) throw new UserError("refused", "An MCP server of a workspace cannot be loaded always. It is named in every conversation of its workspace.");
      return s.connectors.setAlwaysLoad(user.id, id, alwaysLoad);
    },
  },
  "connectors.signIn": { run: ({ id, scopes, return: back }, caller, s) => { maySignIn(s, caller, id); return s.connectors.signIn(caller.user.id, id, caller.origin, scopes, back); } },
  "connectors.signOut": { run: ({ id }, caller, s) => { maySignIn(s, caller, id); return s.connectors.signOut(caller.user.id, id); } },
  "connectors.resources": { run: ({ id }, { user }, s) => s.connectors.resources(user.id, id) },
  "connectors.attachResource": {
    run: async ({ id, uri, conversationId }, { user, space }, s) => {
      const { workspaceId } = s.connectors.describe(user.id, id);
      if (!isServerOf({ workspaceId }, space.conversation(conversationId).workspaceId)) throw notFound("MCP server");
      const added: Attachment[] = [];
      try {
        for (const { name, bytes } of await s.connectors.readResource(user.id, id, uri)) added.push(await s.attachments.add(space, conversationId, name, false, bytes));
      } catch (error) {
        // The page would never learn of those that came first.
        for (const each of added) s.attachments.remove(space, conversationId, each.id);
        throw error;
      }
      const [first, ...others] = added as [Attachment, ...Attachment[]];
      return { ...first, ...(others.length && { others }) };
    },
  },
};

const page = (title: string, text: string, refresh = "") => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>${refresh}<style>body{font:16px/1.6 system-ui,sans-serif;max-width:34rem;margin:15vh auto;padding:0 1.5rem;color-scheme:light dark}</style></head><body><h1>${title}</h1><p>${text}</p></body></html>`;
const escape = (text: string) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);

export const connectorRoutes = (s: Services): Route => async (request, response, url, signedIn) => {
  if (url.pathname === "/api/connector-bundle" && request.method === "POST") {
    const caller = fromOwnPageOrKey(s.config, request) ? signedIn() : undefined;
    const answer = (status: number, body: unknown) => { response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body)); return true; };
    if (!caller) return answer(401, { problem: "Sign in first." });
    const id = newId();
    const folder = s.connectors.bundleFolder(caller.user.id, id);
    s.connectors.dropStaged(caller.user.id, 3_600_000);
    const bytes = await readBody(request, 200_000_000);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    try {
      const draft = withListed(s, readBundle(bytes, folder, id, { runsPrograms: runsPrograms(s, caller) }));
      // It is larger unpacked than it was on the way here.
      // The room held for the upload itself is given back first, because its files are now counted.
      (await s.disk.ensureRoom(caller.user.id, -bytes.length, 0))();
      return answer(200, draft);
    } catch (error) { rmSync(folder, { recursive: true, force: true }); throw error; }
  }
  if (url.pathname === "/oauth-client.json" && request.method === "GET") {
    const { origin } = s.config;
    if (reach(s.config) !== "public") { response.writeHead(404).end(); return true; }
    response.writeHead(200, { "content-type": "application/json", "cache-control": "public, max-age=3600", "x-content-type-options": "nosniff" }).end(JSON.stringify({ client_id: documentAddress(origin), ...clientMetadata(returnAddress(origin, "itself")) }));
    return true;
  }
  if (url.pathname !== "/api/connector-return" || request.method !== "GET") return false;
  const send = (status: number, html: string) => { response.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" }).end(html); return true; };
  const caller = signedIn();
  if (!caller) {
    // The session cookie is not sent when another site sends the browser here. Coming from our own page, it is.
    if (url.searchParams.has("again")) return send(401, page("Not signed in", "Sign in to NewHarness in this browser, then start again from the MCP server's page."));
    url.searchParams.set("again", "1");
    return send(200, page("One moment", "Finishing the sign-in.", `<meta http-equiv="refresh" content="0;url=${escape(url.pathname + url.search)}">`));
  }
  url.searchParams.delete("again");
  try {
    const { name } = await s.connectors.finishSignIn(caller.user.id, url.searchParams);
    return send(200, page("Signed in", `${escape(name)} is connected. You can close this page.`));
  } catch (error) {
    return send(400, page("The sign-in did not work", escape(error instanceof Error ? error.message : String(error))));
  }
};
