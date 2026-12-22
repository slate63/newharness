import type { IncomingMessage, ServerResponse } from "node:http";
import { ApiRequest, type ErrorCode, type MethodAccess } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import { keyOf, originsOf, sameOrigin } from "../web/origin.ts";
import { checkAccess, type Dispatch, forPerson } from "./dispatch.ts";
import { describeApi } from "./openapi.ts";
import type { Caller, Handlers, Services } from "./services.ts";

/** As much as a request over the WebSocket may be. */
const largestBody = 4 * 1024 * 1024;
/** Some requests wait for a model. A key that has this many waiting gets no more until one is answered. */
const mostAtOnce = 20;

/** A request that ends its own key, by deleting or signing out the person who asks. It has been done, so it is answered as done. */
const endsItself = (method: string, params: unknown, userId: string): boolean =>
  method === "account.deleteEverything" || (["users.delete", "users.endSessions", "users.update"].includes(method) && (params as { id?: unknown } | null | undefined)?.id === userId);

const statusOf: Record<ErrorCode, number> = { invalid: 400, "not-found": 404, refused: 403, "password-required": 403, "second-factor-required": 403, "wrong-password": 403, conflict: 409, unavailable: 503, internal: 500 };

export type Refusal = { status: number; code: ErrorCode; message: string; headers?: Record<string, string> };
export type Api = {
  /** Who the API key in a request stands for. The session cookie is never looked at. */
  enter: (request: IncomingMessage, response: ServerResponse, needs?: MethodAccess) => Caller | Refusal;
  handle: (request: IncomingMessage, response: ServerResponse, path: string) => Promise<void>;
};

/** Reads a body without cutting the connection when it is too large, so that the refusal arrives. */
async function read(request: IncomingMessage): Promise<Buffer | undefined> {
  if (Number(request.headers["content-length"] ?? 0) > largestBody) return undefined;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += (chunk as Buffer).length;
    if (size > largestBody) return undefined;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

/** `POST /api/v1/<method>`: every protocol method for programs, through the same dispatch as the interface. */
export function createApi(s: Services, handlers: Handlers, dispatch: Dispatch): Api {
  const { accounts, spaces, config } = s;
  const waiting = new Map<string, number>();
  let description: string | undefined;

  const enter: Api["enter"] = (request, response, needs) => {
    // A page of another site cannot send the header without being allowed to, which nobody is. This holds even if a browser gets that wrong.
    if (request.headers.origin !== undefined && !sameOrigin(config, request)) return { status: 403, code: "refused", message: "Pages of other sites cannot use this server." };
    const text = keyOf(request);
    const challenge = { "www-authenticate": "Bearer" };
    if (!text) return { status: 401, code: "refused", message: "Send an API key in the header \"Authorization: Bearer nh_...\". You make one in Settings, under API.", headers: challenge };
    const address = String(request.headers["x-nh-client"] ?? "");
    const found = accounts.keys.check(text, address);
    if (!found.ok) return found.retryAfterSeconds ? { status: 429, code: "refused", message: found.problem, headers: { "retry-after": String(found.retryAfterSeconds) } } : { status: 401, code: "refused", message: found.problem, headers: challenge };
    const user = accounts.user(found.userId);
    if (!user) return { status: 401, code: "refused", message: "This API key has ended.", headers: challenge };
    const caller: Caller = { user, sessionId: "", by: { kind: "key", id: found.id, access: found.access }, space: spaces.get(user.id), open: new Set(), browser: String(request.headers["user-agent"] ?? ""), ...originsOf(config, request) };
    if (needs) try { checkAccess(caller, needs); } catch (error) { return { status: 403, code: "refused", message: (error as UserError).message }; }
    const count = waiting.get(found.id) ?? 0;
    if (count >= mostAtOnce) return { status: 429, code: "unavailable", message: `This API key already has ${mostAtOnce} requests waiting for an answer.`, headers: { "retry-after": "5" } };
    waiting.set(found.id, count + 1);
    response.once("close", () => { const left = (waiting.get(found.id) ?? 1) - 1; if (left) waiting.set(found.id, left); else waiting.delete(found.id); });
    return caller;
  };

  const handle: Api["handle"] = async (request, response, path) => {
    const answer = (status: number, body: string, headers: Record<string, string> = {}) =>
      void response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff", ...headers }).end(body);
    const refuse = ({ status, code, message, headers }: Refusal) => answer(status, JSON.stringify({ error: { code, message } }), headers);
    // The same for every server of this version, and in the source, so it needs no key.
    if (path === "/api/v1/openapi.json" && request.method === "GET") return answer(200, (description ??= JSON.stringify(describeApi(handlers, config.version))));
    const method = path.slice("/api/v1/".length);
    let caller: Caller | Refusal;
    try { caller = enter(request, response); } catch (error) { return refuse({ status: 503, code: "internal", message: forPerson(s, "api", error).message }); }
    if ("status" in caller) return refuse(caller);
    if (request.method !== "POST") return refuse({ status: 405, code: "invalid", message: "Use POST.", headers: { allow: "POST" } });
    const bytes = await read(request);
    if (!bytes) return refuse({ status: 413, code: "invalid", message: "That request is larger than 4 MB.", headers: { connection: "close" } });
    let raw: unknown;
    try { raw = bytes.length ? JSON.parse(bytes.toString("utf8")) : {}; } catch { return refuse({ status: 400, code: "invalid", message: "The body is not JSON." }); }
    const body = ApiRequest.safeParse(raw);
    if (!body.success) return refuse({ status: 400, code: "invalid", message: 'Send an object with the method\'s values under "params" and, where the password is needed, "confirm": {"password": "..."}.' });
    try {
      const result = JSON.stringify({ result: await dispatch(caller, { method, ...body.data }) });
      // Some answers take minutes. A key that ended meanwhile gets nothing more.
      if (caller.by.kind === "key" && !accounts.keys.alive(caller.by.id) && !endsItself(method, body.data.params, caller.user.id)) return refuse({ status: 401, code: "refused", message: "This API key ended while the request was running. What it asked for may have been done." });
      answer(200, result);
    } catch (error) {
      const { code, message } = forPerson(s, method, error);
      refuse({ status: statusOf[code], code, message });
    }
  };
  return { enter, handle };
}
