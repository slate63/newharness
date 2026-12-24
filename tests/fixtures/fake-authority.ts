import { createHash, createPublicKey, generateKeyPairSync, type JsonWebKeyInput, type KeyObject, randomBytes, sign, verify } from "node:crypto";
import { derParts } from "../../packages/core/src/address/acme.ts";
import type { Fetch } from "../../packages/runtime/src/index.ts";

/** Writes one value in DER, the form of certificates. */
export function der(tag: number, ...parts: (Buffer | string)[]): Buffer {
  const body = Buffer.concat(parts.map((part) => (typeof part === "string" ? Buffer.from(part, "hex") : part)));
  const size = body.length < 128 ? [body.length] : body.length < 256 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 0xff];
  return Buffer.concat([Buffer.from([tag, ...size]), body]);
}
const list = (...parts: (Buffer | string)[]) => der(0x30, ...parts);
const text = (value: string) => Buffer.from(value);
const extension = (id: string, value: Buffer, critical = false) => list(der(6, id), ...(critical ? [der(1, "ff")] : []), der(4, value));
/** In as few bytes as it can be, as DER wants it, and with a zero in front of a first byte that would make the number negative. */
function number(value: Buffer): Buffer {
  const first = value.findIndex((byte) => byte !== 0), short = first < 0 ? Buffer.alloc(1) : value.subarray(first);
  return der(2, short.readUInt8(0) & 0x80 ? Buffer.concat([Buffer.alloc(1), short]) : short);
}
const time = (date: Date) => der(0x17, text(`${date.toISOString().replace(/[-:T]/g, "").slice(2, 14)}Z`));
const ecdsa = list(der(6, "2a8648ce3d040302"));
const publicDer = (key: KeyObject) => (key.type === "private" ? createPublicKey(key) : key).export({ type: "spki", format: "der" });
const keyId = (key: KeyObject) => createHash("sha1").update(publicDer(key)).digest();
const nameOf = (name: string) => list(der(0x31, list(der(6, "550403"), der(0x0c, text(name)))));
const alternatives = (names: string[]) => list(...names.map((name) => der(0x82, text(name))));

type Wish = { subject: string; key: KeyObject; from: Date; until: Date; serial?: Buffer; names?: string[] };
/** A certificate as PEM. Without `names` it is one for signing others. */
export function makeCertificate(wish: Wish, issuer: { name: string; key: KeyObject }): string {
  const extensions = [
    extension("551d23", list(der(0x80, keyId(issuer.key)))),
    ...(wish.names ? [extension("551d11", alternatives(wish.names), wish.subject === "")] : [extension("551d13", list(der(1, "ff")), true), extension("551d0f", der(3, "0106"), true), extension("551d0e", der(4, keyId(wish.key)))]),
  ];
  const body = list(
    der(0xa0, der(2, "02")), number(wish.serial ?? randomBytes(16)), ecdsa, nameOf(issuer.name), list(time(wish.from), time(wish.until)),
    wish.subject ? nameOf(wish.subject) : list(), publicDer(wish.key), der(0xa3, list(...extensions)),
  );
  const whole = list(body, ecdsa, der(3, "00", sign("sha256", body, issuer.key)));
  return `-----BEGIN CERTIFICATE-----\n${whole.toString("base64").replace(/.{64}(?=.)/g, "$&\n")}\n-----END CERTIFICATE-----\n`;
}

/** What a request for a certificate holds, after its signature was checked. */
export function readRequest(request: Buffer): { names: string[]; key: KeyObject } {
  const inside = (part: { body: Buffer } | undefined) => derParts(part?.body ?? Buffer.alloc(0));
  const [whole, ...rest] = derParts(request), [information, , signature] = inside(whole);
  if (!whole || !information || !signature || rest.length) throw new Error("This is no request.");
  const [, , publicKey, attributes] = inside(information);
  const key = createPublicKey({ key: der(0x30, publicKey?.body ?? ""), type: "spki", format: "der" });
  if (!verify("sha256", der(0x30, information.body), key, signature.body.subarray(1))) throw new Error("The request is not signed by its key.");
  // The attribute "extensions wanted", 1.2.840.113549.1.9.14, and in it 2.5.29.17, the names.
  const wanted = inside(attributes).map(inside).find(([id]) => id?.body.toString("hex") === "2a864886f70d01090e");
  const extensions = inside(inside(wanted?.[1])[0]).map(inside);
  if (extensions.some(([id]) => id?.body.toString("hex") !== "551d11")) throw new Error("The request wants more than names.");
  return { names: inside(inside(extensions[0]?.at(-1))[0]).map(({ body }) => body.toString()), key };
}

type Status = "pending" | "processing" | "valid" | "invalid";
type Look = { account: string; domain: string; wildcard: boolean; status: Status; challenge: Status; token: string; error?: object };
type Ordered = { account: string; names: string[]; looks: string[]; status: "ready" | "processing" | "valid" | "invalid" | "pending"; certificate?: string };
export type AuthorityRequest = { method: string; path: string; headers: Record<string, string>; payload: unknown };

/** An answer other than the usual one, as RFC 8555 words it. */
class Refusal extends Error {
  readonly status: number; readonly type: string;
  constructor(status: number, type: string, detail: string) { super(detail); this.status = status; this.type = type; }
}
const strict = (value: unknown): Buffer => {
  if (typeof value !== "string" || !/^[\w-]*$/.test(value)) throw new Refusal(400, "malformed", "This is not base64url.");
  return Buffer.from(value, "base64url");
};

/**
 * A certificate authority for tests, by RFC 8555 and RFC 9773. It answers `fetch` itself, so nothing is connected to. It checks the signature, number
 * and address of every request, looks for the proofs in `records`, and makes real certificates.
 */
export class FakeAuthority {
  readonly origin: string;
  constructor(origin = "https://authority.example") { this.origin = origin; }
  get directory(): string { return `${this.origin}/directory`; }
  readonly terms = "https://authority.example/terms/2026";
  readonly requests: AuthorityRequest[] = [];
  /** The TXT records of the pretended name service: every value that stands under a name. */
  readonly records = new Map<string, string[]>();

  /** The next so many signed requests are told that their number is not known. */
  badNonces = 0;
  /** Answers every request but the directory with 429, and with these headers. */
  busy: Record<string, string> | undefined;
  /** After a failed look the proof stays open and is looked at again when asked, as RFC 8555 allows. Otherwise it is refused at once. */
  patient = false;
  /** A proof once accepted counts for later orders of the same account. */
  remembers = true;
  /** The certificate is ready only at the next look at the order. */
  slow = false;
  lifeDays = 90;
  renewalWindow: { start: string; end: string } | undefined;
  /** Changes an answer before it is sent. */
  tamper: ((path: string, answer: Response) => Response | Promise<Response>) | undefined;

  readonly #ca = { name: "Fake Authority", key: generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey };
  readonly #nonces = new Set<string>();
  readonly #accounts = new Map<string, KeyObject>();
  readonly #looks = new Map<string, Look>();
  readonly #orders = new Map<string, Ordered>();
  readonly #chains = new Map<string, { account: string; pem: string }>();
  #count = 0;

  /** The authority's own certificate, which a client would have to trust. */
  readonly root = makeCertificate({ subject: this.#ca.name, key: this.#ca.key, from: new Date("2026-01-01"), until: new Date("2046-01-01") }, this.#ca);
  get accounts(): number { return this.#accounts.size; }

  readonly fetch: Fetch = async (address, { method = "GET", headers = {}, body } = {}) => {
    const { origin, pathname } = new URL(address);
    if (origin !== this.origin) throw new Error(`The test asked ${origin}, which is not the authority.`);
    const request: AuthorityRequest = { method, path: pathname, headers, payload: undefined };
    this.requests.push(request);
    let answer: Response;
    try {
      if (!headers["user-agent"]) throw new Refusal(400, "malformed", "The program does not say its name.");
      if (this.busy && pathname !== "/directory") answer = this.#problem(429, "rateLimited", "Too many requests.", this.busy);
      else if (method === "POST") answer = this.#signed(address, request, String(body));
      else answer = this.#open(method, pathname);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      answer = this.#problem(error.status, error.type, error.message);
    }
    if (method !== "GET") answer.headers.set("replay-nonce", this.#nonce());
    return this.tamper ? this.tamper(pathname, answer) : answer;
  };

  #nonce(): string { const nonce = randomBytes(16).toString("base64url"); this.#nonces.add(nonce); return nonce; }
  #id(): string { return `${++this.#count}-${randomBytes(6).toString("hex")}`; }
  #problem(status: number, type: string, detail: string, headers: Record<string, string> = {}): Response {
    return new Response(JSON.stringify({ type: `urn:ietf:params:acme:error:${type}`, detail, status }), { status, headers: { "content-type": "application/problem+json", ...headers } });
  }

  /** What is answered without a signature. */
  #open(method: string, path: string): Response {
    if (method === "HEAD" && path === "/new-nonce") return new Response(null, { status: 200, headers: { "cache-control": "no-store" } });
    if (method === "GET" && path === "/directory") {
      const { origin } = this;
      return Response.json({ newNonce: `${origin}/new-nonce`, newAccount: `${origin}/new-account`, newOrder: `${origin}/new-order`, renewalInfo: `${origin}/renewal`, meta: { termsOfService: this.terms } });
    }
    if (method === "GET" && path.startsWith("/renewal/")) {
      return this.renewalWindow ? Response.json({ suggestedWindow: this.renewalWindow }, { headers: { "retry-after": "21600" } }) : this.#problem(404, "malformed", "This certificate is not known.");
    }
    throw new Refusal(405, "malformed", `${method} is not answered here.`);
  }

  #signed(address: string, request: AuthorityRequest, body: string): Response {
    if (request.headers["content-type"] !== "application/jose+json") throw new Refusal(415, "malformed", "This is another type.");
    const sent = JSON.parse(body) as Record<string, unknown>;
    if (Object.keys(sent).toSorted().join() !== "payload,protected,signature") throw new Refusal(400, "malformed", "This is not one signed message.");
    const head = JSON.parse(strict(sent.protected).toString()) as { alg?: string; nonce?: string; url?: string; jwk?: JsonWebKeyInput["key"]; kid?: string };
    const payload = strict(sent.payload).toString();
    if (head.alg !== "ES256") throw new Refusal(400, "badSignatureAlgorithm", "Only ES256 is known here.");
    if (head.url !== address) throw new Refusal(403, "unauthorized", "The signed address is another one.");
    const isNew = request.path === "/new-account";
    if (isNew ? !head.jwk || head.kid !== undefined : !head.kid || head.jwk !== undefined) throw new Refusal(400, "malformed", "The key is named in the wrong way.");
    const key = head.jwk ? createPublicKey({ key: head.jwk, format: "jwk" }) : this.#accounts.get(String(head.kid));
    if (!key) throw new Refusal(400, "accountDoesNotExist", "This account is not known.");
    if (!verify("sha256", Buffer.from(`${sent.protected}.${sent.payload}`), { key, dsaEncoding: "ieee-p1363" }, strict(sent.signature))) throw new Refusal(403, "unauthorized", "The signature is wrong.");
    // Taken off the list also when it is refused below, because a number works once.
    const known = this.#nonces.delete(head.nonce ?? "");
    if (!known || this.badNonces > 0) { this.badNonces = Math.max(0, this.badNonces - 1); throw new Refusal(400, "badNonce", "This number is not known."); }
    request.payload = payload === "" ? "" : JSON.parse(payload);
    return isNew ? this.#newAccount(key, request.payload as Record<string, unknown>) : this.#answer(String(head.kid), key, request);
  }

  #newAccount(key: KeyObject, wish: Record<string, unknown>): Response {
    const found = [...this.#accounts].find(([, known]) => known.equals(key))?.[0];
    if (!found && wish.onlyReturnExisting) throw new Refusal(400, "accountDoesNotExist", "There is no account with this key.");
    if (!found && wish.termsOfServiceAgreed !== true) throw new Refusal(403, "userActionRequired", "The terms were not agreed to.");
    const address = found ?? `${this.origin}/account/${this.#id()}`;
    this.#accounts.set(address, key);
    return Response.json({ status: "valid", orders: `${address}/orders` }, { status: found ? 200 : 201, headers: { location: address } });
  }

  #answer(account: string, key: KeyObject, { path, payload }: AuthorityRequest): Response {
    const [, kind = "", id = "", more] = path.split("/");
    if (kind === "new-order") return this.#newOrder(account, payload as { identifiers: { type: string; value: string }[] });
    const mine = <T extends { account: string }>(found: T | undefined): T => {
      if (found?.account !== account) throw new Refusal(404, "malformed", "There is nothing here.");
      return found;
    };
    if (kind === "authorization") return this.#authorization(id, mine(this.#looks.get(id)));
    if (kind === "challenge") return this.#look(id, mine(this.#looks.get(id)), key, payload);
    if (kind === "certificate") return new Response(mine(this.#chains.get(id)).pem, { headers: { "content-type": "application/pem-certificate-chain" } });
    if (kind !== "order") throw new Refusal(404, "malformed", "There is nothing here.");
    const order = mine(this.#orders.get(id));
    if (more === "finalize") return this.#finalize(id, order, key, payload as { csr: string });
    const answer = this.#order(id, order);
    if (order.status === "processing") order.status = "valid";
    return answer;
  }

  #newOrder(account: string, { identifiers }: { identifiers: { type: string; value: string }[] }): Response {
    const looks = identifiers.map(({ type, value }) => {
      if (type !== "dns") throw new Refusal(400, "unsupportedIdentifier", "Only names are known here.");
      const wildcard = value.startsWith("*."), domain = value.replace(/^\*\./, "");
      const before = [...this.#looks].find(([, look]) => this.remembers && look.account === account && look.domain === domain && look.wildcard === wildcard && look.status === "valid");
      if (before) return before[0];
      const id = this.#id();
      this.#looks.set(id, { account, domain, wildcard, status: "pending", challenge: "pending", token: randomBytes(32).toString("base64url") });
      return id;
    });
    const id = this.#id();
    // In another order than asked for, because a client may not count on one.
    this.#orders.set(id, { account, names: identifiers.map(({ value }) => value).toReversed(), looks: looks.toReversed(), status: "pending" });
    return this.#order(id, this.#orders.get(id)!, 201);
  }

  #order(id: string, order: Ordered, status = 200): Response {
    const looks = order.looks.map((look) => this.#looks.get(look)!.status);
    if (order.status === "pending") order.status = looks.includes("invalid") ? "invalid" : looks.every((look) => look === "valid") ? "ready" : "pending";
    const address = `${this.origin}/order/${id}`;
    return Response.json({
      status: order.status, expires: new Date(Date.now() + 7 * 24 * 3600_000).toISOString(), identifiers: order.names.map((value) => ({ type: "dns", value })),
      authorizations: order.looks.map((look) => `${this.origin}/authorization/${look}`), finalize: `${address}/finalize`,
      ...(order.status === "valid" && { certificate: `${this.origin}/certificate/${order.certificate}` }),
    }, { status, headers: { location: address, ...(order.status === "processing" && { "retry-after": "5" }) } });
  }

  #challenge(id: string, { challenge, token, error }: Look) { return { type: "dns-01", url: `${this.origin}/challenge/${id}`, status: challenge, token, ...(error && { error }) }; }
  #authorization(id: string, look: Look): Response {
    const other = { type: "http-01", url: `${this.origin}/challenge/${id}-http`, status: "pending", token: look.token };
    return Response.json({
      status: look.status, identifier: { type: "dns", value: look.domain }, ...(look.wildcard && { wildcard: true }),
      challenges: [...(look.wildcard || look.status !== "pending" ? [] : [other]), this.#challenge(id, look)],
    }, { headers: look.challenge === "processing" ? { "retry-after": "10" } : {} });
  }

  #look(id: string, look: Look, key: KeyObject, payload: unknown): Response {
    if (JSON.stringify(payload) !== "{}") throw new Refusal(400, "malformed", "Only an empty object says that the proof is there.");
    if (look.status !== "pending") throw new Refusal(400, "malformed", "This proof is decided.");
    const { crv, kty, x, y } = key.export({ format: "jwk" });
    const thumbprint = createHash("sha256").update(JSON.stringify({ crv, kty, x, y })).digest("base64url");
    const wanted = createHash("sha256").update(`${look.token}.${thumbprint}`).digest("base64url");
    const record = `_acme-challenge.${look.domain}`, found = this.records.get(record) ?? [];
    if (found.includes(wanted)) { look.status = look.challenge = "valid"; delete look.error; }
    else {
      look.error = { type: "urn:ietf:params:acme:error:unauthorized", detail: found.length ? `Incorrect TXT record found at ${record}` : `No TXT record found at ${record}`, status: 403 };
      if (this.patient) look.challenge = "processing"; else look.status = look.challenge = "invalid";
    }
    return Response.json(this.#challenge(id, look));
  }

  #finalize(id: string, order: Ordered, account: KeyObject, { csr }: { csr: string }): Response {
    this.#order(id, order);
    if (order.status !== "ready") throw new Refusal(403, "orderNotReady", `The order is ${order.status}.`);
    let wish: ReturnType<typeof readRequest>;
    try { wish = readRequest(strict(csr)); } catch (error) { throw new Refusal(400, "badCSR", (error as Error).message); }
    if (wish.names.toSorted().join() !== order.names.toSorted().join()) throw new Refusal(400, "badCSR", "The names are not those of the order.");
    if (wish.key.equals(account)) throw new Refusal(400, "badCSR", "The key is that of the account.");
    const now = Date.now(), chain = this.#id();
    const leaf = makeCertificate({ subject: "", key: wish.key, names: order.names, from: new Date(now - 3600_000), until: new Date(now + this.lifeDays * 24 * 3600_000) }, this.#ca);
    this.#chains.set(chain, { account: order.account, pem: `${leaf}\n${this.root}` });
    order.certificate = chain;
    order.status = this.slow ? "processing" : "valid";
    return this.#order(id, order);
  }
}
