import { type ClientRequest, type IncomingHttpHeaders, type IncomingMessage, type OutgoingHttpHeaders, request as httpRequest, type ServerResponse } from "node:http";
import { posix } from "node:path";
import { type Duplex, Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createBrotliDecompress, createGunzip, createInflate, createZstdDecompress } from "node:zlib";
import { discard, takeBody } from "../server/body.ts";
import { beginningBytes, largestRewritten, placeOfWarning, programWarning, type Rewriters, siteTypes } from "./pages.ts";
import { nothingAnswers, type ShownProgram } from "./programs.ts";

const mostRedirects = 5;
/** An answer that says nothing for this long is ended. */
export const silentFor = 60_000;
/** A larger body goes to the program as it comes. It is then gone, and cannot follow a redirect. */
const largestKept = 1024 * 1024;
const methods = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const elsewhere = "The program sent this page to another address, which a preview does not open.";
const tooOften = "The program sent this page on too often.";
const tooLarge = "The program sent a large upload on to another path, which a preview does not do.";
const unreadable = "The program gave an answer that a preview cannot read.";
const tooMany = "Too much is asked of this preview at once.";

/**
 * What is never passed on to the program: the person's sign-in here and at anything that stands in front of the server, who they are and where they
 * come from, the address of the preview, and what belongs to one connection only.
 */
const keptBack = new RegExp(`^(?:${[
  "cookie2?", "authorization", "proxy-.*", "x-nh-.*", "referer", "origin", "host", "sec-fetch-.*",
  "forwarded", "via", "x-forwarded-.*", "x-original-.*", "x-real-ip", "x-client-ip", "x-cluster-client-ip", "true-client-ip", "client-ip", "cf-.*", "cdn-.*", "fly-.*",
  "remote-.*", "x-remote-.*", "x-auth-request-.*", "x-authentik-.*", "x-authelia-.*", "x-pomerium-.*", "x-vouch-.*", "x-webauth-.*", "x-goog-.*", "x-amzn-.*", "x-ms-.*", "tailscale-.*", "x-ssl-.*", "ssl-client-.*",
  "connection", "keep-alive", "te", "trailers?", "transfer-encoding", "upgrade", "upgrade-insecure-requests", "expect", "content-length", "sec-websocket-.*", "http2-settings", "available-dictionary", "dictionary-id",
].join("|")})$`);
/**
 * What is passed on of the program's answer. It is a list of what may pass, because a browser acts on many headers, and learns new ones: they set cookies,
 * lead the page elsewhere, open connections, send reports, ask for a password or loosen what keeps the page in. What begins with `x-` is the program's own but for the names below.
 */
const passed = new Set(["accept-ranges", "allow", "content-disposition", "content-language", "content-range", "date", "etag", "last-modified", "retry-after"]);
const passedOwn = /^(?:x|hx)-/;
const notItsOwn = /^x-(?:frame-options|content-.*|webkit-.*|xss-protection|dns-prefetch-control|permitted-.*|ua-compatible|download-options|robots-tag|nh-.*|accel-.*|sendfile.*|lighttpd-.*|litespeed-.*|reproxy-.*|forwarded-.*|firefox-.*|chrome-.*)$/;

/** A header as one text. */
const one = (value: string | string[] | undefined): string => (Array.isArray(value) ? value.join(", ") : (value ?? ""));

/** What the program is told of a request. It believes that it is asked by a browser on its own machine, because servers for development refuse others. */
export function headersFor(request: Pick<IncomingMessage, "headers">, shown: ShownProgram, port: number, path: string): OutgoingHttpHeaders {
  const headers: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(request.headers)) if (value !== undefined && !keptBack.test(name)) headers[name] = value;
  const cookies = shown.cookies.for(path.split("?")[0] ?? "/");
  return { ...headers, host: `localhost:${port}`, ...(request.headers.origin === undefined ? {} : { origin: `http://localhost:${port}` }), ...(cookies === undefined ? {} : { cookie: cookies }) };
}
function headersOf(answer: IncomingHttpHeaders): Record<string, string> {
  return Object.fromEntries(Object.entries(answer).flatMap(([name, value]) => (value !== undefined && (passed.has(name) || (passedOwn.test(name) && !notItsOwn.test(name))) ? [[name, one(value)]] : [])));
}

/**
 * Speaks HTTP over a connection that is there already. Nothing is dialled here: with `createConnection` and no agent, Node's client uses this connection and no other.
 */
export function ask(connection: Duplex, options: { method: string; path: string; headers: OutgoingHttpHeaders }): ClientRequest {
  const asking = httpRequest({ ...options, setHost: false, createConnection: () => connection });
  // It came paused, and a listener alone does not end that.
  asking.once("socket", () => connection.resume());
  return asking;
}

/** Ends a connection on which nothing came for a while. It does not count while the browser is the one that is slow. */
export class Silence {
  #timer: NodeJS.Timeout | undefined;
  #isOver = false;
  readonly #connection: Duplex;
  readonly #isHeldUp: () => boolean;
  constructor(connection: Duplex, isHeldUp: () => boolean = () => false) { this.#connection = connection; this.#isHeldUp = isHeldUp; connection.once("close", () => this.end()); this.heard(); }
  heard(): void {
    clearTimeout(this.#timer);
    if (this.#isOver) return;
    this.#timer = setTimeout(() => { if (this.#isHeldUp()) this.heard(); else this.#connection.destroy(new Error("The program said nothing for too long.")); }, silentFor).unref();
  }
  end(): void { this.#isOver = true; clearTimeout(this.#timer); }
  /** Passes bytes on, and hears them. */
  tap(): Transform { return new Transform({ transform: (chunk, _encoding, done) => { this.heard(); done(null, chunk); } }); }
}

type Asked = { request: IncomingMessage; response: ServerResponse; shown: ShownProgram; port: number; /** With the query. */ path: string; /** `/preview/<token>`, with `/~<port>` for another port. */ prefix: string; headers: Record<string, string>; scripts: boolean; rewriters: Rewriters | undefined };

/** Answers a request below the address of a preview with what the program on its port says. */
export async function answerFromProgram(asked: Asked): Promise<void> {
  const { request, response, shown, port, headers } = asked;
  const say = (status: number, words: string) => { if (!response.headersSent) response.writeHead(status, { ...headers, "content-type": "text/plain; charset=utf-8" }).end(request.method === "HEAD" ? undefined : `${words}\n`); if (!request.complete) discard(request); };
  const method = request.method ?? "GET";
  if (!methods.has(method)) return say(405, "A preview does not do this.");
  const wanted = request.headers["access-control-request-method"];
  // The page's origin is opaque, so its browser asks this before each request that is not plain. The program would not know why.
  if (method === "OPTIONS" && wanted !== undefined) {
    const names = one(request.headers["access-control-request-headers"]);
    response.writeHead(204, { ...headers, "access-control-allow-methods": /^[A-Za-z]+$/.test(wanted) ? wanted : "GET", ...(/^[\w\-, ]+$/.test(names) ? { "access-control-allow-headers": names } : {}), "access-control-max-age": "600" }).end();
    return;
  }
  const leave = await shown.enter();
  if (!leave) return say(503, tooMany);
  if (response.destroyed) return leave();
  response.once("close", leave);
  shown.hold(response);
  try { await go(asked, method, say); } catch {
    // The program, or the browser, went away in the middle.
    if (response.headersSent) response.destroy(); else say(502, unreadable);
  }
}

async function go(asked: Asked, first: string, say: (status: number, words: string) => void): Promise<void> {
  const { request, response, shown, port } = asked;
  const isLarge = request.headers["transfer-encoding"] !== undefined || Number(request.headers["content-length"] ?? 0) > largestKept;
  let body = isLarge ? undefined : await takeBody(request, largestKept);
  let method = first;
  let path = asked.path;
  let at: string | undefined;
  let open: Duplex | undefined;
  response.once("close", () => open?.destroy());
  for (let hops = 0; ; hops += 1) {
    const connection = await shown.connect(port);
    if (!connection) return say(502, nothingAnswers(port));
    if (response.destroyed) return void connection.destroy();
    open = connection;
    const silence = new Silence(connection, () => response.writableNeedDrain);
    const headers = headersFor(request, shown, port, path);
    // A body that followed no redirect belongs to the first request alone.
    if (method !== first) for (const name of Object.keys(headers)) if (name.startsWith("content-")) delete headers[name];
    const isStreamed = isLarge && hops === 0;
    if (isStreamed) headers[request.headers["content-length"] === undefined ? "transfer-encoding" : "content-length"] = request.headers["content-length"] ?? "chunked";
    else if (body?.length) headers["content-length"] = String(body.length);
    else if (method !== "GET" && method !== "HEAD") headers["content-length"] = "0";
    const asking = ask(connection, { method, path, headers });
    const answered = new Promise<IncomingMessage>((resolve, reject) => { asking.once("response", resolve); asking.once("error", reject); asking.once("close", () => reject(new Error("The program gave no answer."))); });
    // It can break while the body is still on its way; whoever waits for the answer is told.
    asking.on("error", () => connection.destroy());
    if (isStreamed) {
      const tap = silence.tap();
      request.pipe(tap).pipe(asking);
      // The rest of what is sent is read all the same, or the browser would not hear the answer.
      connection.once("close", () => { request.unpipe(tap); if (!request.complete) discard(request); });
    } else asking.end(body?.length ? body : undefined);
    const answer = await answered;
    answer.on("error", () => connection.destroy());
    silence.heard();
    shown.cookies.take(answer.headers["set-cookie"], path.split("?")[0] ?? "/");
    const status = answer.statusCode ?? 502;
    const { location } = answer.headers;
    if (status < 200 || status > 599) { connection.destroy(); return say(502, unreadable); }
    if (![301, 302, 303, 307, 308].includes(status) || location === undefined) return send(asked, answer, silence, { status, method, path, at });

    connection.destroy();
    // The browser is never sent on: it would be told to go to an address that is not the preview's, and could be led out.
    const next = placeOf(location, port, path);
    if (!next) return say(502, elsewhere);
    if (hops >= mostRedirects) return say(502, tooOften);
    if (method !== "HEAD" && (status === 303 || (method === "POST" && status < 303))) { method = "GET"; body = undefined; }
    else if (isLarge && method !== "GET" && method !== "HEAD") return say(502, tooLarge);
    path = next.pathname + next.search;
    at = path + next.hash;
  }
}

/** Where a redirect leads when that is the same port of the same program. */
function placeOf(location: string, port: number, from: string): URL | undefined {
  try {
    const url = new URL(location, `http://localhost:${port}${from}`);
    return url.protocol === "http:" && ["localhost", "127.0.0.1", "0.0.0.0", "[::1]"].includes(url.hostname) && url.port === String(port) ? url : undefined;
  } catch { return undefined; }
}

const decoders: Record<string, () => Transform> = { gzip: createGunzip, "x-gzip": createGunzip, deflate: createInflate, br: createBrotliDecompress, zstd: createZstdDecompress };
const mostCodings = 2;
/** What undoes the codings of an answer, the last one first. Undefined for one that is not known. */
function undo(coding: string): Transform[] | undefined {
  const names = coding.toLowerCase().split(",").map((name) => name.trim()).filter((name) => name && name !== "identity");
  const made = names.reverse().map((name) => (Object.hasOwn(decoders, name) ? decoders[name] : undefined));
  return names.length > mostCodings || made.includes(undefined) ? undefined : made.flatMap((make) => (make ? [make()] : []));
}
/** Text in another encoding, as UTF-8. Undefined when it is that already, or is said to be something nobody knows. */
function inUtf8(charset: string | undefined): Transform | undefined {
  let decoder: InstanceType<typeof TextDecoder>;
  try { decoder = new TextDecoder(charset); } catch { return undefined; }
  if (decoder.encoding === "utf-8") return undefined;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) { done(null, Buffer.from(decoder.decode(chunk, { stream: true }))); },
    flush(done) { done(null, Buffer.from(decoder.decode())); },
  });
}
/** Puts the warning at the beginning of a page. */
function withWarning(): Transform {
  let start: Buffer | undefined = Buffer.alloc(0);
  const placed = (bytes: Buffer): Buffer => { const at = placeOfWarning(bytes); return Buffer.concat([bytes.subarray(0, at), Buffer.from(programWarning), bytes.subarray(at)]); };
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      if (!start) { done(null, chunk); return; }
      start = Buffer.concat([start, chunk]);
      if (start.length < beginningBytes) { done(); return; }
      const out = placed(start);
      start = undefined;
      done(null, out);
    },
    flush(done) { done(null, start ? placed(start) : undefined); },
  });
}

const scriptKinds = /^(?:text|application)\/(?:x-)?(?:javascript|ecmascript)$/;
/** Kinds that no browser takes for a page with marks of its own. All others are given as a download when they are opened as a document, and work as before inside a page. */
const harmless = /^(?:text\/(?:plain|css|csv|event-stream|x-component|markdown)|(?:text|application)\/(?:x-)?(?:javascript|ecmascript)|application\/(?:json|[\w.+-]+\+json|x-ndjson|octet-stream|wasm|pdf|font-[\w-]+|x-font-[\w-]+)|image\/(?!svg)[\w.+-]+|audio\/[\w.+-]+|video\/[\w.+-]+|font\/[\w.+-]+)$/;
const unknownKinds = new Set(["unknown/unknown", "application/unknown", "*/*"]);
/** The first tag of a page, as browsers look for it where nothing says what a text is. */
const looksLikePage = /^(?:\xef\xbb\xbf)?\s*<(?:!--|(?:!doctype html|html|head|script|iframe|h1|div|font|table|a|style|title|b|body|br|p)[\s>])/i;

/** Whether a script of the page asked, and not the browser for a page to show. Over plain HTTP only what it accepts tells: a browser says this of pages, and no page can change it. */
function isForScript({ headers }: IncomingMessage): boolean {
  const { "sec-fetch-dest": dest, accept } = headers;
  return dest === undefined ? accept !== undefined && !accept.includes("application/xml;q=") : dest === "empty";
}

/** The first piece of a stream, and a stream that gives it again and then the rest. */
async function startOf(stream: Readable): Promise<{ start: Buffer; all: Readable }> {
  const parts = stream[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  const first = await parts.next();
  const all = (async function* () {
    if (!first.done) yield first.value;
    yield* { [Symbol.asyncIterator]: () => parts };
  })();
  return { start: first.done ? Buffer.alloc(0) : first.value, all: Readable.from(all, { objectMode: false }) };
}

/** Gives the browser the program's answer, with the headers of the preview over all that the program says. */
async function send({ request, response, prefix, headers, scripts, rewriters }: Asked, answer: IncomingMessage, silence: Silence, { status, method, path, at }: { status: number; method: string; path: string; at: string | undefined }): Promise<void> {
  const own = headersOf(answer.headers);
  const said = one(answer.headers["content-type"]);
  const parts = said.split(";");
  let kind = (parts[0] ?? "").trim().toLowerCase();
  let type = said;
  const charset = /;\s*charset\s*=\s*"?([\w:.-]+)/i.exec(said)?.[1];
  const pathname = path.split("?")[0] ?? "/";
  const isUntyped = !/^[\w.+-]+\/[\w.+-]+$/.test(kind) || unknownKinds.has(kind);
  const hasBody = method !== "HEAD" && ![204, 205, 304].includes(status);
  const coding = one(answer.headers["content-encoding"]);
  let codings: Transform[] | undefined;
  let source: Readable = answer;
  if (isUntyped) {
    // The browser would guess, and take for a page what was not made to fit. So it is guessed here.
    codings = undo(coding);
    type = siteTypes[posix.extname(pathname).toLowerCase()] ?? "application/octet-stream";
    if (hasBody && codings) {
      const stages = [silence.tap(), ...codings];
      const last = stages.at(-1) as Transform;
      const way: (NodeJS.ReadableStream | NodeJS.ReadWriteStream)[] = [answer, ...stages];
      // Whoever reads the last of them hears of a failure of any. When nobody does any more, it is nobody's.
      last.on("error", () => undefined);
      void pipeline(way).catch((error: unknown) => { last.destroy(error as Error); });
      const { start, all } = await startOf(last);
      source = all;
      if (looksLikePage.test(start.subarray(0, 512).toString("latin1"))) type = "text/html";
    }
    kind = type.split(";")[0] ?? "";
  }
  // Each part of such an answer names a kind of its own, and a browser would show it as one.
  if (kind.startsWith("multipart/")) { kind = "application/octet-stream"; type = kind; }
  const isPage = kind === "text/html", isStyle = kind === "text/css", isScript = scriptKinds.test(kind);
  const isRead = isPage || isStyle || isScript;
  if (isRead && !isUntyped) codings = undo(coding);
  if ((isRead || isUntyped) && !codings) throw new Error("A coding that is not known.");
  if (kind === "text/event-stream") silence.end();

  const stages: Transform[] = isUntyped ? [] : [silence.tap()];
  if (isRead) {
    if (!isUntyped) stages.push(...(codings ?? []));
    const recoded = inUtf8(charset);
    if (recoded) stages.push(recoded);
    // Without scripts a page cannot open more than what stands in it, so all that is shown of it has to be read here.
    if (isPage && !scripts) stages.push(withWarning());
    const folder = pathname.split("/").slice(1, -1).map((step) => { try { return decodeURIComponent(step); } catch { return step; } }).join("/");
    const longest = { most: largestRewritten };
    if (rewriters) stages.push(isPage ? rewriters.html(prefix, folder, { at, isPiece: scripts && isForScript(request), longest: { ...longest, isWhole: !scripts } }) : isStyle ? rewriters.css(prefix, longest) : rewriters.script(prefix, longest));
    // It is written in this encoding now, whatever it was.
    type = `${kind}; charset=utf-8`;
  }
  const length = answer.headers["content-length"];
  response.writeHead(status, {
    ...own, "content-type": type,
    ...(!isRead && !isUntyped && coding ? { "content-encoding": coding } : {}),
    ...(!isRead && !isUntyped && length !== undefined && status !== 204 && /^\d+$/.test(length) ? { "content-length": length } : {}),
    ...(isPage || harmless.test(kind) ? {} : { "content-disposition": "attachment" }), ...headers,
  });
  if (!hasBody) { answer.destroy(); response.end(); return; }
  response.flushHeaders();
  await pipeline([source, ...stages, response]);
}
