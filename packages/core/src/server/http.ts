import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type OutgoingHttpHeaders, type Server, type ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { type KeyAccess, PROTOCOL_VERSION, type PushedEvent, RequestMessage, type ServerMessage, signInRequests, type SignInState } from "@newharness/protocol";
import { type WebSocket, WebSocketServer } from "ws";
import type { Caller as SignInCaller, SignInOutcome } from "../accounts/accounts.ts";
import { addressOf } from "../address/address.ts";
import { checkPath } from "../address/check.ts";
import { databaseProblem, UserError } from "../errors.ts";
import type { Upgrade, UploadRoute } from "../feature.ts";
import { picturePath } from "../pictures/route.ts";
import { startPath } from "../starts/address.ts";
import { DatabaseError } from "../storage/database.ts";
import { keepsSecureCookies, keyOf, onlyCookie, originsOf, sameOrigin, sessionCookieName } from "../web/origin.ts";
import { interfaceHeaders } from "../web/policies.ts";
import { createApi } from "./api.ts";
import { readBody } from "./body.ts";
import { type Dispatch, factorProblem, forPerson, mustAddFactor as mustAdd } from "./dispatch.ts";
import type { Caller, Handlers, Services } from "./services.ts";
import { sendDownload } from "./tickets.ts";

const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
  ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".json": "application/json", ".webmanifest": "application/manifest+json", ".map": "application/json",
};

/** Where files come in and go out. These, the uploads of features and the address of pictures take an API key too; no other route outside `/api/v1/` does. */
const ownUploads = ["/api/upload", "/api/project-file", "/api/skill", "/api/connector-bundle", "/api/workspace"];
const ticketPath = /^\/api\/download\/([\w-]+)$/;

/** The path of a request for the log. The address of a side-panel item, of a preview or of a shared copy is the permission itself, so it is never written down. Read as the routes read it, because `/./s/` leads to `/s/` too. */
export const loggedPath = (url: string | undefined): string => (URL.canParse(url ?? "/", "http://x") ? new URL(url ?? "/", "http://x").pathname : "/…").replace(/^\/(panel|preview|s)\/.*$/s, "/$1/…");

/** A route another feature adds: uploads, side-panel items, connector sign-in. Returns false when the path is not its own. */
export type Route = ((request: IncomingMessage, response: ServerResponse, url: URL, signedIn: () => Caller | undefined) => Promise<boolean>) & {
  /** Its paths where what is sent is never kept, so that neither its size nor room on the disk is asked for. */
  keepsNothing?: readonly string[];
};

/**
 * For what a feature answers at a host of its own below the server's name. Whatever it does, the answer can neither plant a cookie nor clear any,
 * because those of the server's own name could be meant, and its pages stay in a sandbox. Node sends the headers of every answer through `writeHead`.
 */
function confine(response: ServerResponse): void {
  const write = response.writeHead.bind(response);
  response.writeHead = ((status: number, ...rest: unknown[]) => {
    const reason = typeof rest[0] === "string" ? rest[0] : undefined;
    const given = (reason === undefined && rest[0] !== undefined ? rest[0] : rest[1]) as OutgoingHttpHeaders | unknown[] | undefined;
    if (Array.isArray(given)) {
      const list = given.flat() as string[];
      for (let i = 0; i < list.length; i += 2) response.removeHeader(String(list[i]));
      for (let i = 0; i + 1 < list.length; i += 2) response.appendHeader(String(list[i]), String(list[i + 1]));
    } else for (const [name, value] of Object.entries(given ?? {})) response.setHeader(name, value as string);
    response.removeHeader("set-cookie");
    response.removeHeader("clear-site-data");
    response.setHeader("content-security-policy", [response.getHeader("content-security-policy") ?? [], "sandbox allow-scripts allow-forms"].flat().map(String));
    return reason === undefined ? write(status) : write(status, reason);
  }) as typeof response.writeHead;
}

/** The only door into the core. Every request is matched to a live session or API key here, and handlers see only that person's space. */
export function createCoreServer(services: Services, handlers: Handlers, dispatch: Dispatch, routes: Route[], features: { uploads: readonly UploadRoute[]; upgrades: readonly Upgrade[] } = { uploads: [], upgrades: [] }): Server {
  const { accounts, spaces, config, bus } = services;
  const address = addressOf(services);
  const api = createApi(services, handlers, dispatch, features.uploads);
  /** What a key needs for each upload. */
  const uploads = new Map<string, KeyAccess>([...features.uploads.map(({ path, access }) => [path, access] as const), ...ownUploads.map((path) => [path, "change"] as const)]);
  const connected = new Map<string, Set<WebSocket>>();
  accounts.onSessionsEnded((ids) => { for (const id of ids) for (const socket of connected.get(id) ?? []) socket.close(4401, "signed out"); });

  const token = (request: IncomingMessage) => onlyCookie(request, sessionCookieName(config, originsOf(config, request).origin));
  const who = (request: IncomingMessage): SignInCaller => ({ address: String(request.headers["x-nh-client"] ?? ""), browser: String(request.headers["user-agent"] ?? "") });
  const cookie = (request: IncomingMessage, value: string, maxAge: number) => {
    const { origin } = originsOf(config, request);
    const name = sessionCookieName(config, origin);
    // A `__Host-` cookie has to be for the whole host.
    return `${name}=${value}; Path=${name.startsWith("__Host-") ? "/" : "/api"}; HttpOnly; ${keepsSecureCookies(origin) ? "Secure; " : ""}SameSite=Strict; Max-Age=${maxAge}`;
  };
  const json = (response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) =>
    response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff", ...headers }).end(JSON.stringify(body));
  const callerFor = (request: IncomingMessage, open = new Set<string>()): Caller | undefined => {
    const session = accounts.session(token(request));
    return session && { user: session.user, sessionId: session.id, by: { kind: "session" }, space: spaces.get(session.user.id), open, ...who(request), ...originsOf(config, request) };
  };
  const mustAddFactor = (userId: string): boolean => mustAdd(services, userId);
  const signInState = (request: IncomingMessage): SignInState => ({ state: accounts.needsSetup() ? "setup" : accounts.session(token(request)) ? "signed-in" : "signed-out", protocolVersion: PROTOCOL_VERSION });

  async function signIn(request: IncomingMessage, response: ServerResponse, action: string): Promise<void> {
    // A custom header and the browser's own origin: another site can send neither.
    if (!sameOrigin(config, request) || request.headers["x-nh-request"] !== "1") return void json(response, 403, { ...signInState(request), problem: "That request did not come from this server's own page." });
    if (action === "signout") {
      const caller = callerFor(request);
      if (caller) accounts.endSession(caller.user.id, caller.sessionId);
      return void json(response, 200, { state: "signed-out", protocolVersion: PROTOCOL_VERSION }, { "set-cookie": cookie(request, "", 0) });
    }
    const schema = signInRequests[action as keyof typeof signInRequests];
    let body: unknown;
    try { body = JSON.parse((await readBody(request, 10_000)).toString("utf8")); } catch { body = undefined; }
    const input = schema.safeParse(body);
    if (!input.success) return void json(response, 400, { ...signInState(request), problem: input.error.issues[0]?.message ?? "Fill in every field." });
    const caller = who(request);
    let outcome: SignInOutcome;
    if (action === "setup") outcome = await accounts.setup(input.data as never, caller);
    else if (action === "invitation") outcome = await accounts.acceptInvitation(input.data as never, caller);
    else if (action === "reset") outcome = await accounts.resetPassword(input.data as never, caller);
    else outcome = await accounts.signIn(input.data as never, caller);
    if (outcome.ok) return void json(response, 200, { state: "signed-in", protocolVersion: PROTOCOL_VERSION }, { "set-cookie": cookie(request, outcome.token, 30 * 24 * 3600) });
    const { ok: _ok, ...problem } = outcome;
    json(response, outcome.retryAfterSeconds ? 429 : 401, { ...signInState(request), ...problem });
  }

  function serveInterface(request: IncomingMessage, response: ServerResponse, path: string): void {
    const wanted = normalize(join(config.webDir, decodeURIComponent(path)));
    const file = wanted.startsWith(config.webDir + sep) && existsSync(wanted) && statSync(wanted).isFile() ? wanted : join(config.webDir, "index.html");
    if (file.endsWith("index.html") && extname(path) && extname(path) !== ".html") return void response.writeHead(404).end();
    if (!existsSync(file)) return void response.writeHead(503, { "content-type": "text/plain" }).end("The interface has not been built. Run pnpm build.\n");
    response.writeHead(200, {
      ...interfaceHeaders(originsOf(config, request)), "content-type": types[extname(file)] ?? "application/octet-stream",
      "cache-control": path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
    });
    createReadStream(file).pipe(response);
  }

  const keptNowhere = new Set(routes.flatMap(({ keepsNothing = [] }) => keepsNothing));
  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", config.origin);
    const path = url.pathname;
    const only = address.routeFor(request.headers.host);
    if (only) {
      confine(response);
      if (!(await only(request, response, url, () => undefined))) json(response, 404, { problem: "Not found." });
      return;
    }
    if (path === "/health") return void json(response, 200, { status: "ok", version: config.version });
    const action = /^\/api\/(setup|signin|invitation|reset|signout)$/.exec(path)?.[1];
    const ticket = ticketPath.exec(path)?.[1];
    const isApi = path.startsWith("/api/v1/");
    let keyed: Caller | undefined;
    if (keyOf(request) !== undefined && ((request.method === "POST" && uploads.has(path)) || (request.method === "GET" && (ticket || path === picturePath)))) {
      const entered = api.enter(request, response, request.method === "GET" ? "read" : uploads.get(path));
      if ("status" in entered) return void json(response, entered.status, { problem: entered.message }, entered.headers);
      keyed = entered;
    }
    const signedIn = (): Caller | undefined => keyed ?? callerFor(request);
    // At the address of a start nobody is signed in, whatever cookie comes along.
    if (path.startsWith("/api/") && !path.startsWith(startPath) && path !== "/api/session" && path !== checkPath && !action && !isApi) {
      const caller = signedIn();
      if (caller && mustAddFactor(caller.user.id)) return void json(response, 403, { problem: factorProblem });
      // Every upload is a POST to a route of its own; a person at their limit is refused before anything is read.
      if (caller && request.method === "POST" && !keptNowhere.has(path)) {
        const size = Number(request.headers["content-length"] ?? Number.NaN);
        if (!Number.isSafeInteger(size)) return void json(response, 411, { problem: "The upload did not say how large it is." });
        const release = await services.disk.ensureRoom(caller.user.id, size);
        response.once("close", release);
        if (response.destroyed) release();
      }
    }
    for (const route of routes) if (await route(request, response, url, signedIn)) return;
    if (isApi) return api.handle(request, response, path);
    if (path === "/api/session" && request.method === "GET") { accounts.offerSetupCode(false); return void json(response, 200, signInState(request)); }
    if (action && request.method === "POST") return signIn(request, response, action);
    if (ticket && request.method === "GET") {
      const caller = signedIn();
      const content = caller && services.tickets.take(ticket, caller.user.id);
      if (!content) return void json(response, 404, { problem: "That download link has expired. Ask for it again." });
      return sendDownload(content, response);
    }
    if (path.startsWith("/api/") || (request.method !== "GET" && request.method !== "HEAD")) return void json(response, 404, { problem: "Not found." });
    serveInterface(request, response, path === "/" ? "/index.html" : path);
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      if (!(error instanceof UserError)) config.log(`Request ${request.method} ${loggedPath(request.url)}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      if (response.headersSent) return response.destroy();
      const passing = error instanceof DatabaseError ? databaseProblem(error.code) : undefined;
      json(response, error instanceof UserError ? 400 : passing ? 503 : 500, { problem: error instanceof UserError ? error.message : (passing ?? "Something went wrong inside the server.") });
    });
  });

  const sockets = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });
  server.on("upgrade", (request, socket, head) => {
    if (request.url !== "/api/protocol" && features.upgrades.some((take) => take(request, socket, head))) return;
    const open = new Set<string>();
    let caller: Caller | undefined;
    try { caller = request.url === "/api/protocol" && !address.routeFor(request.headers.host) && sameOrigin(config, request) ? callerFor(request, open) : undefined; } catch (error) {
      // The browser tries again by itself.
      config.log(`Connection: ${String(error)}`);
      socket.end("HTTP/1.1 503 Service Unavailable\r\nconnection: close\r\ncontent-length: 0\r\n\r\n");
      return;
    }
    if (!caller) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nconnection: close\r\ncontent-length: 0\r\n\r\n");
      return;
    }
    sockets.handleUpgrade(request, socket, head, (ws) => attach(ws, caller));
  });

  function attach(ws: WebSocket, caller: Caller): void {
    const { sessionId, open } = caller;
    const send = (message: ServerMessage) => {
      if (ws.readyState !== ws.OPEN) return;
      // A browser that cannot keep up is dropped; it catches up from the event log when it returns.
      if (ws.bufferedAmount > 32 * 1024 * 1024) return ws.terminate();
      ws.send(JSON.stringify(message));
    };
    const remove = bus.add({ userId: caller.user.id, sessionId, open, send: (event: PushedEvent) => { if (!mustAddFactor(caller.user.id)) send({ event }); } });
    const group = connected.get(sessionId) ?? new Set();
    connected.set(sessionId, group.add(ws));
    let alive = true;
    const beat = setInterval(() => {
      // While the database is away nothing can be asked of the server anyway, so the check can wait for the next beat.
      try { if (!accounts.sessionAlive(sessionId)) return ws.close(4401, "signed out"); } catch (error) { if (!(error instanceof DatabaseError)) throw error; }
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
    }, 20_000);
    ws.on("pong", () => { alive = true; });
    ws.on("error", () => ws.terminate());
    ws.on("close", () => {
      clearInterval(beat);
      remove();
      group.delete(ws);
      if (!group.size) connected.delete(sessionId);
      // An incognito conversation ends when nobody has it open; a short grace covers a page reload.
      const incognito = [...open].filter((id) => caller.space.incognitoConversations().some((entry) => entry.id === id));
      if (incognito.length) setTimeout(() => { for (const id of incognito) void handlers["conversations.close"]?.run({ id }, { ...caller, open: new Set() }, services); }, 60_000).unref();
    });
    send({ hello: { protocolVersion: PROTOCOL_VERSION } });
    ws.on("message", (data) => void answer(String(data), caller, send));
  }

  async function answer(text: string, caller: Caller, send: (message: ServerMessage) => void): Promise<void> {
    let raw: unknown;
    try { raw = JSON.parse(text); } catch { return; }
    const message = RequestMessage.safeParse(raw);
    if (!message.success) return;
    const { id, method, params, confirm } = message.data;
    try { send({ id, result: await dispatch(caller, { method, params, confirm }) }); } catch (error) {
      const { code, message: text } = forPerson(services, method, error);
      send({ id, error: { code, message: text } });
    }
  }
  return server;
}
