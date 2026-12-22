import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { methods, PROTOCOL_VERSION, type PushedEvent, RequestMessage, type ServerMessage, signInRequests, type SignInState } from "@newharness/protocol";
import { type WebSocket, WebSocketServer } from "ws";
import type { Caller as SignInCaller, SignInOutcome } from "../accounts/accounts.ts";
import { databaseProblem, UserError } from "../errors.ts";
import { DatabaseError } from "../storage/database.ts";
import { readServerSettings } from "../storage/settings.ts";
import { keepsSecureCookies, originsOf, sameOrigin } from "../web/origin.ts";
import { interfaceHeaders } from "../web/policies.ts";
import type { Caller, Handler, Handlers, Services } from "./services.ts";

const cookieName = "nh_session";
const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
  ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".json": "application/json", ".webmanifest": "application/manifest+json", ".map": "application/json",
};

/** What works for someone who still has to add the second factor this server requires. */
const beforeSecondFactor = new Set(["server.info", "settings.get", "account.startSecondFactor", "account.finishSecondFactor", "account.sessions"]);

const factorProblem = "This server requires a second factor. Add one to your account first.";

/** A route another feature adds: uploads, side-panel items, connector sign-in. Returns false when the path is not its own. */
export type Route = (request: IncomingMessage, response: ServerResponse, url: URL, signedIn: () => Caller | undefined) => Promise<boolean>;

export async function readBody(request: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new UserError("invalid", "That is too large.");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

/** The only door into the core. Every request is matched to a live session here, and handlers see only that person's space. */
export function createCoreServer(services: Services, handlers: Handlers, routes: Route[]): Server {
  const { accounts, spaces, config, bus } = services;
  const connected = new Map<string, Set<WebSocket>>();
  accounts.onSessionsEnded = (ids) => { for (const id of ids) for (const socket of connected.get(id) ?? []) socket.close(4401, "signed out"); };

  const token = (request: IncomingMessage) => /(?:^|;\s*)nh_session=([\w-]+)/.exec(request.headers.cookie ?? "")?.[1];
  const who = (request: IncomingMessage): SignInCaller => ({ address: String(request.headers["x-nh-client"] ?? ""), browser: String(request.headers["user-agent"] ?? "") });
  const cookie = (request: IncomingMessage, value: string, maxAge: number) => `${cookieName}=${value}; Path=/api; HttpOnly; ${keepsSecureCookies(originsOf(config, request).origin) ? "Secure; " : ""}SameSite=Strict; Max-Age=${maxAge}`;
  const json = (response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) =>
    response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff", ...headers }).end(JSON.stringify(body));
  const callerFor = (request: IncomingMessage, open = new Set<string>()): Caller | undefined => {
    const session = accounts.session(token(request));
    return session && { user: session.user, sessionId: session.id, space: spaces.get(session.user.id), open, browser: String(request.headers["user-agent"] ?? ""), ...originsOf(config, request) };
  };
  /** This server requires a second factor and this person has not added one. Nothing of theirs is served until they do. */
  const mustAddFactor = (userId: string): boolean => readServerSettings(services.db).requireSecondFactor && !accounts.hasSecondFactor(userId);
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

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", config.origin);
    const path = url.pathname;
    if (path === "/health") return void json(response, 200, { status: "ok", version: config.version });
    const action = /^\/api\/(setup|signin|invitation|reset|signout)$/.exec(path)?.[1];
    if (path.startsWith("/api/") && path !== "/api/session" && !action) {
      const caller = callerFor(request);
      if (caller && mustAddFactor(caller.user.id)) return void json(response, 403, { problem: factorProblem });
      // Every upload is a POST to a route of its own; a person at their limit is refused before anything is read.
      if (caller && request.method === "POST") {
        const size = Number(request.headers["content-length"] ?? Number.NaN);
        if (!Number.isSafeInteger(size)) return void json(response, 411, { problem: "The upload did not say how large it is." });
        const release = await services.disk.ensureRoom(caller.user.id, services.promptStates.bytes(caller.user.id), size);
        response.once("close", release);
        if (response.destroyed) release();
      }
    }
    for (const route of routes) if (await route(request, response, url, () => callerFor(request))) return;
    if (path === "/api/session" && request.method === "GET") { accounts.offerSetupCode(false); return void json(response, 200, signInState(request)); }
    if (action && request.method === "POST") return signIn(request, response, action);
    const ticket = /^\/api\/download\/([\w-]+)$/.exec(path)?.[1];
    if (ticket && request.method === "GET") {
      const caller = callerFor(request);
      const content = caller && services.tickets.take(ticket, caller.user.id);
      if (!content) return void json(response, 404, { problem: "That download link has expired. Ask for it again." });
      const body = await content.open();
      response.writeHead(200, {
        "content-type": content.mediaType, "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "sandbox; default-src 'none'",
        "content-disposition": `attachment; filename="${content.name.replace(/[^\x20-\x7e]|["\\]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(content.name)}`,
      });
      return pipeline(body instanceof Readable ? body : Readable.from([body]), response);
    }
    if (path.startsWith("/api/") || (request.method !== "GET" && request.method !== "HEAD")) return void json(response, 404, { problem: "Not found." });
    serveInterface(request, response, path === "/" ? "/index.html" : path);
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      if (!(error instanceof UserError)) config.log(`Request ${request.method} ${request.url?.split("?")[0]}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      if (response.headersSent) return response.destroy();
      const passing = error instanceof DatabaseError ? databaseProblem(error.code) : undefined;
      json(response, error instanceof UserError ? 400 : passing ? 503 : 500, { problem: error instanceof UserError ? error.message : (passing ?? "Something went wrong inside the server.") });
    });
  });

  const sockets = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });
  server.on("upgrade", (request, socket, head) => {
    const open = new Set<string>();
    let caller: Caller | undefined;
    try { caller = request.url === "/api/protocol" && sameOrigin(config, request) ? callerFor(request, open) : undefined; } catch (error) {
      // The browser tries again by itself.
      config.log(`Connection: ${String(error)}`);
      socket.end("HTTP/1.1 503 Service Unavailable\r\ncontent-length: 0\r\n\r\n");
      return;
    }
    if (!caller) {
      socket.end("HTTP/1.1 401 Unauthorized\r\ncontent-length: 0\r\n\r\n");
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
    try {
      // The session is checked for every request, not only when the socket opened.
      const user = accounts.sessionAlive(caller.sessionId) ? accounts.user(caller.user.id) : undefined;
      if (!user) throw new UserError("refused", "Your session has ended. Sign in again.");
      const current: Caller = { ...caller, user };
      const handler = Object.hasOwn(handlers, method) ? (handlers[method as keyof Handlers] as Handler<never> | undefined) : undefined;
      if (!handler) throw new UserError("not-found", `This server has no "${method}" request.`);
      if (!beforeSecondFactor.has(method) && mustAddFactor(user.id)) throw new UserError("refused", factorProblem);
      if (handler.administrator && user.role !== "administrator") throw new UserError("refused", "Only an administrator can do this.");
      const parsed = methods[method as keyof typeof methods].params.safeParse(params ?? {});
      if (!parsed.success) throw new UserError("invalid", parsed.error.issues.map((issue) => `${issue.path.join(".") || "request"}: ${issue.message}`).slice(0, 3).join(" "));
      const sensitive = typeof handler.sensitive === "function" ? handler.sensitive(parsed.data as never, current, services) : handler.sensitive;
      if (sensitive) await accounts.confirm(user, confirm);
      send({ id, result: await handler.run(parsed.data as never, current, services) });
    } catch (error) {
      if (error instanceof UserError) return send({ id, error: { code: error.code, message: error.message } });
      config.log(`${method}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      const passing = error instanceof DatabaseError ? databaseProblem(error.code) : undefined;
      if (passing) return send({ id, error: { code: "internal", message: passing } });
      send({ id, error: { code: "internal", message: "Something went wrong inside the server. The administrator can see the details in the log." } });
    }
  }
  return server;
}
