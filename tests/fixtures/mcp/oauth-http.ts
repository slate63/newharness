/** A connector that needs a sign-in, and the separate provider it signs in with. Checks PKCE, the redirect and the token like a real one. */
import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const listen = (server: Server) => new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port)));
const read = async (request: IncomingMessage) => { let text = ""; for await (const chunk of request) text += chunk; return text; };

type Options = {
  /** The permissions the connector lists as its own. */
  scopes?: string[];
  /** The permission a request needs beyond being signed in, or an empty text for one that is not named. `tool` is empty for anything but a call. */
  needs?: (tool: string) => string | undefined;
  /** Registers no app. It reads the document an app publishes about itself instead. */
  readsDocuments?: boolean;
  /** Changes to what the provider says about itself. */
  metadata?: Record<string, unknown>;
  /** The secret an app has to send with a code. */
  secret?: string;
  /** A sign-in counts for the whole host, and not only for the address of the connector. */
  wholeHost?: boolean;
  /** Answers strangers too, until they call a tool. */
  asksLate?: boolean;
  /** Awaited before a request for a token is answered. */
  beforeToken?: () => Promise<void>;
  /** Ends access when it is asked to. Awaited before it does, with the token it is to end. */
  onRevoke?: (token: string) => Promise<void> | void;
};
/** As many services do: no way back over plain http but to the person's own computer, and that only for an app that calls itself native. */
const mayRegister = ({ redirect_uris, application_type }: { redirect_uris?: string[]; application_type?: string }) => (redirect_uris ?? []).every((each) => { const { protocol, hostname } = new URL(each); return hostname === "localhost" ? application_type === "native" : protocol === "https:"; });
/** `redirect` is the one address the provider sends people back to. */
export async function startSignInConnector(redirect: string, { scopes, needs, readsDocuments, metadata, secret, wholeHost, asksLate, beforeToken, onRevoke }: Options = {}) {
  const codes = new Map<string, { challenge: string; scope: string | null }>();
  /** Each token with the permissions it was given for. */
  const tokens = new Map<string, string | null>();
  /** What renews a token, with the permissions it is for. */
  const renewals = new Map<string, string | null>();
  /** The forms that asked to end an access. */
  const revoked: Record<string, string>[] = [];
  /** What each visit to the sign-in page asked for; null when it named nothing. */
  const asked: (string | null)[] = [];
  /** What each app said about itself when it registered, and the name each visit to the sign-in page came under. */
  const registered: { redirect_uris?: string[]; application_type?: string }[] = [];
  const clients: (string | null)[] = [];
  /** All that both servers were sent: address, headers, and what forms and registrations held. */
  const received: string[] = [];
  const note = (request: IncomingMessage) => { received.push(`${request.method} ${request.url} ${JSON.stringify(request.headers)}`); };
  const readForm = async (request: IncomingMessage) => { const text = await read(request); received.push(text); return text; };
  const seen = { registrations: 0, badVerifiers: 0 };
  /** The error every request for a token is answered with, when set. */
  let refusal = "";
  let provider = "";
  const auth = createServer((request, response) => {
    note(request);
    void (async () => {
      const url = new URL(request.url ?? "/", provider);
      const json = (status: number, body: unknown) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
      if (url.pathname.startsWith("/.well-known/")) return json(200, { issuer: provider, authorization_endpoint: `${provider}/authorize`, token_endpoint: `${provider}/token`, ...(readsDocuments ? { client_id_metadata_document_supported: true } : { registration_endpoint: `${provider}/register` }), response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"], ...(onRevoke && { revocation_endpoint: `${provider}/revoke` }), token_endpoint_auth_methods_supported: [secret ? "client_secret_post" : "none"], ...metadata });
      if (url.pathname === "/register") {
        const app = JSON.parse(await readForm(request)) as (typeof registered)[number];
        registered.push(app);
        if (readsDocuments || !mayRegister(app)) return json(400, { error: "invalid_redirect_uri" });
        seen.registrations++;
        return json(201, { ...app, client_id: `client-${seen.registrations}` });
      }
      if (url.pathname === "/authorize") {
        if (url.searchParams.get("redirect_uri") !== redirect) return json(400, { error: "invalid_request" });
        const code = randomUUID();
        const scope = url.searchParams.get("scope");
        asked.push(scope);
        clients.push(url.searchParams.get("client_id"));
        codes.set(code, { challenge: url.searchParams.get("code_challenge") ?? "", scope });
        return response.writeHead(302, { location: `${redirect}?code=${code}&state=${url.searchParams.get("state")}` }).end();
      }
      if (url.pathname === "/token") {
        const form = new URLSearchParams(await readForm(request));
        await beforeToken?.();
        if (refusal) return json(400, { error: refusal });
        if (secret && form.get("client_secret") !== secret) return json(401, { error: "invalid_client" });
        const give = (scope: string | null) => {
          const [token, renewal] = [randomUUID(), randomUUID()];
          tokens.set(token, scope);
          renewals.set(renewal, scope);
          json(200, { access_token: token, token_type: "Bearer", expires_in: 3600, refresh_token: renewal, ...(scope !== null && { scope }) });
        };
        if (form.get("grant_type") === "refresh_token") {
          const renewal = form.get("refresh_token") ?? "", scope = renewals.get(renewal);
          // Each works once.
          return renewals.delete(renewal) ? give(scope ?? null) : json(400, { error: "invalid_grant" });
        }
        const entry = codes.get(form.get("code") ?? "");
        codes.delete(form.get("code") ?? "");
        if (!entry || createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url") !== entry.challenge) { seen.badVerifiers++; return json(400, { error: "invalid_grant" }); }
        return give(entry.scope);
      }
      if (url.pathname === "/revoke" && onRevoke) {
        const form = new URLSearchParams(await readForm(request));
        const token = form.get("token") ?? "";
        revoked.push(Object.fromEntries(form));
        await onRevoke(token);
        if (secret && form.get("client_secret") !== secret) return json(401, { error: "invalid_client" });
        tokens.delete(token);
        renewals.delete(token);
        return response.writeHead(200).end();
      }
      json(404, {});
    })();
  });
  provider = `http://localhost:${await listen(auth)}`;
  const handler = toNodeHandler(createMcpHandler(() => {
    const server = new McpServer({ name: "private-notes", version: "1.0.0" });
    server.registerTool("secret_note", { description: "Reads the private note.", inputSchema: z.object({}) }, async () => ({ content: [{ type: "text", text: "the note says heron" }] }));
    if (needs) server.registerTool("write_note", { description: "Writes the private note.", inputSchema: z.object({}) }, async () => ({ content: [{ type: "text", text: "the note was written" }] }));
    return server;
  }));
  let address = "";
  const mcp = createServer((request, response) => {
    note(request);
    const wellKnown = "/.well-known/oauth-protected-resource";
    if (request.url?.startsWith(wellKnown)) return void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ resource: wholeHost ? address : `${address}${request.url.slice(wellKnown.length) || "/mcp"}`, authorization_servers: [provider], ...(scopes && { scopes_supported: scopes }) }));
    const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1] ?? "";
    if (!tokens.has(token) && !(asksLate && !token && request.headers["mcp-method"] !== "tools/call")) return void response.writeHead(401, { "www-authenticate": `Bearer resource_metadata="${address}${wellKnown}${request.url}"` }).end();
    if (!needs) return void handler(request, response);
    void (async () => {
      const body = request.method === "POST" ? (JSON.parse(await read(request)) as { method?: string; params?: { name?: string } }) : undefined;
      const needed = needs(body?.method === "tools/call" ? (body.params?.name ?? "") : "");
      if (needed !== undefined && !(needed && tokens.get(token)?.split(" ").includes(needed))) return void response.writeHead(403, { "www-authenticate": `Bearer error="insufficient_scope"${needed && `, scope="${needed}"`}` }).end();
      await handler(request, response, body);
    })();
  });
  address = `http://127.0.0.1:${await listen(mcp)}`;
  return { url: `${address}/mcp`, provider, seen, asked, registered, clients, received, /** Codes given out and not used yet are forgotten, as after a while. */ forgetCodes: () => codes.clear(), /** Tokens given out count no longer. */ forgetTokens: () => { tokens.clear(); renewals.clear(); }, /** They have to be renewed. */ expireTokens: () => tokens.clear(), revoked, /** How many are good. */ good: () => tokens.size + renewals.size, refuseTokens: (error: string) => { refusal = error; }, close: () => { auth.close(); mcp.close(); auth.closeAllConnections(); mcp.closeAllConnections(); } };
}
