import { createHash, type KeyObject, sign, X509Certificate } from "node:crypto";
import { causeOf, type Fetch } from "@newharness/runtime";
import { z } from "zod";
import { firstOf, readable } from "../online/characters.ts";
import { secondsToWait } from "../online/fetch-page.ts";
import { isCertifiable } from "./openssl.ts";

/*
 * Certificates from a public authority by RFC 8555 (ACME), with proofs by DNS. Nothing here waits: every method asks once and gives back plain data
 * that can be saved, so that the work goes on after a restart. What the authority answers is text from outside.
 */

export type Proof = {
  /** The name it is for, as ordered, such as `*.ada.example`. */
  name: string;
  /** The TXT record the authority looks for, and what has to stand in it. Empty when nothing has to be proved any more. */
  record: string; value: string;
  /** `processing`: the authority was told to look and has not decided. The last two are final. */
  status: "pending" | "processing" | "valid" | "invalid";
  /** What the authority said about its last look. */
  problem: string;
  authorization: string; challenge: string;
};
/** Can be saved as JSON. `ready`: every proof was accepted, and the request for the certificate can be sent. */
export type Order = {
  address: string; names: string[]; status: "pending" | "ready" | "processing" | "valid" | "invalid"; problem: string;
  /** When the authority forgets the order, and when it wants to be asked again, if it said so. */
  expires: string | null; askAt: string | null;
  proofs: Proof[]; finalize: string; certificate: string | null;
};

/** `wait`: ask again after `until`. `refused`: asking the same again does not help. `unexpected`: the answer makes no sense or leads elsewhere. */
export class AuthorityError extends Error {
  readonly reason: "wait" | "refused" | "unreachable" | "unexpected";
  readonly until: Date | undefined;
  /** The authority's own word for a refusal, such as `orderNotReady`. */
  readonly type: string | undefined;
  constructor(reason: AuthorityError["reason"], message: string, more: { until?: Date; type?: string; cause?: unknown } = {}) {
    super(message, more.cause === undefined ? undefined : { cause: more.cause });
    this.reason = reason; this.until = more.until; this.type = more.type;
  }
}

const longest = 30_000, mostJson = 64 * 1024, mostChain = 256 * 1024, mostCertificates = 10;
const usualWait = 3600, longestWait = 30 * 24 * 3600;
const errorNames = "urn:ietf:params:acme:error:";

const Problem = z.object({ type: z.string().optional(), detail: z.string().optional(), subproblems: z.array(z.object({ detail: z.string().optional() })).optional() });
const Identifier = z.object({ type: z.literal("dns"), value: z.string().max(253) });
const Directory = z.object({
  newNonce: z.string(), newAccount: z.string(), newOrder: z.string(), renewalInfo: z.string().optional(),
  meta: z.object({ termsOfService: z.string().optional(), externalAccountRequired: z.boolean().optional() }).optional(),
});
const Account = z.object({ status: z.string() });
const OrderAnswer = z.object({
  status: z.enum(["pending", "ready", "processing", "valid", "invalid"]), expires: z.string().max(100).nullish(), identifiers: z.array(Identifier).max(100),
  authorizations: z.array(z.string()).max(100), finalize: z.string(), certificate: z.string().nullish(), error: Problem.nullish(),
});
const Authorization = z.object({
  status: z.enum(["pending", "valid", "invalid", "deactivated", "expired", "revoked"]), identifier: Identifier, wildcard: z.boolean().nullish(),
  challenges: z.array(z.object({ type: z.string(), url: z.string(), status: z.enum(["pending", "processing", "valid", "invalid"]), token: z.string().optional(), error: Problem.nullish() })).max(50),
});
const Renewal = z.object({ suggestedWindow: z.object({ start: z.string(), end: z.string() }) });

type Answer = { status: number; text: string; location: string | null; askAt: Date | null };

const base64url = (value: string | Buffer) => Buffer.from(value).toString("base64url");
const sha256 = (text: string) => createHash("sha256").update(text).digest("base64url");
const unexpected = (what: string) => new AuthorityError("unexpected", `The certificate authority gave an answer that cannot be used: ${what}.`);
const line = (text: string) => firstOf(readable(text).replace(/\s+/g, " ").trim(), 300);
/** What a problem document says, for a person. */
const wordsOf = (problem: z.infer<typeof Problem> | null | undefined): string =>
  line([problem?.detail, ...(problem?.subproblems ?? []).slice(0, 5).map(({ detail }) => detail)].filter(Boolean).join(" "));
const later = (seconds: number) => new Date(Date.now() + Math.min(seconds, longestWait) * 1000);

/** The first bytes of an answer as text. What it says about its own length is not believed. */
async function read(response: Response, most: number): Promise<string> {
  const pieces: Uint8Array[] = [], reader = response.body?.getReader();
  let size = 0;
  try {
    for (let next = await reader?.read(); next && !next.done; next = await reader?.read()) {
      if ((size += next.value.length) > most) throw unexpected("it is too long");
      pieces.push(next.value);
    }
  } finally { reader?.cancel().catch(() => { /* It had ended already. */ }); }
  return Buffer.concat(pieces).toString();
}

function shaped<T>(shape: z.ZodType<T>, text: string, what: string): T {
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw unexpected(`${what} is no JSON`); }
  const parsed = shape.safeParse(value);
  if (!parsed.success) throw unexpected(`${what} has another shape`);
  return parsed.data;
}

type Part = { tag: number; body: Buffer };
/** The values that stand one after the other in DER, the form of certificates. */
export function derParts(der: Buffer): Part[] {
  const parts: Part[] = [];
  for (let at = 0; at < der.length;) {
    const tag = der.readUInt8(at), short = der.readUInt8(at + 1), more = short & 0x80 ? short & 0x7f : 0;
    const start = at + 2 + more, length = more ? der.readUIntBE(at + 2, more) : short;
    if (start + length > der.length) throw new RangeError("This is cut off.");
    parts.push({ tag, body: der.subarray(start, start + length) });
    at = start + length;
  }
  return parts;
}

/** How RFC 9773 names a certificate: the authority's key and the serial number. */
function renewalName(certificate: X509Certificate): string | undefined {
  const inside = (part: Part | undefined) => derParts(part?.body ?? Buffer.alloc(0));
  const fields = inside(inside(derParts(certificate.raw)[0])[0]);
  const serial = fields.find(({ tag }) => tag === 0x02)?.body;
  // Extensions, and in them the authority key identifier, 2.5.29.35, whose first field is the key.
  const extension = inside(inside(fields.find(({ tag }) => tag === 0xa3))[0]).map(inside).find(([id]) => id?.body.toString("hex") === "551d23");
  const key = inside(inside(extension?.at(-1))[0]).find(({ tag }) => tag === 0x80)?.body;
  return serial && key && `${base64url(key)}.${base64url(serial)}`;
}

/** An authority such as Let's Encrypt, asked with one account key. An account that exists is found by its key. */
export class Authority {
  readonly #options: { directory: string; fetch: Fetch; key: KeyObject; log: (line: string) => void };
  readonly #origin: string;
  readonly #jwk: { crv: string; kty: string; x: string; y: string };
  #known: z.infer<typeof Directory> | undefined;
  #account: string | undefined;
  #nonce: string | undefined;

  constructor(options: { directory: string; fetch: Fetch; key: KeyObject; log: (line: string) => void }) {
    const { directory, key } = options;
    const { crv, x, y } = key.type === "private" ? key.export({ format: "jwk" }) : {};
    if (crv !== "P-256" || !x || !y) throw new Error("The key of the account has to be a private key of the kind P-256.");
    if (!directory.startsWith("https://")) throw new Error("A certificate authority is only asked over https.");
    this.#options = options;
    this.#origin = new URL(directory).origin;
    // In this order and without anything else, because the thumbprint is made of it (RFC 7638).
    this.#jwk = { crv, kty: "EC", x, y };
  }

  /** Makes the account, or finds the one this key has. `terms` is the address of what the person has agreed to, empty if there is none. */
  async account(terms: true): Promise<{ terms: string }> {
    const { meta } = await this.#directory();
    if (meta?.externalAccountRequired) throw new AuthorityError("refused", "This certificate authority works only with an account made on its own page.");
    await this.#enter({ termsOfServiceAgreed: terms });
    const address = meta?.termsOfService ?? "";
    return { terms: address.startsWith("https://") && URL.canParse(address) ? address : "" };
  }

  /** Asks for a certificate for these names. A proof the authority still remembers from before is `valid` at once. */
  async order(names: string[]): Promise<Order> {
    if (names.length === 0 || !names.every(isCertifiable)) throw new Error("A certificate cannot be asked for in these names.");
    const answer = await this.#post((await this.#directory()).newOrder, { identifiers: names.map((value) => ({ type: "dns", value })) });
    const order: Order = { address: this.#own(answer.location), names, status: "pending", problem: "", expires: null, askAt: null, proofs: [], finalize: "", certificate: null };
    const { authorizations } = shaped(OrderAnswer, answer.text, "the order");
    if (authorizations.length === 0 || authorizations.length > names.length) throw unexpected("it asks for other proofs than those of the names");
    const proofs: Proof[] = [];
    for (const address of authorizations) proofs.push((await this.#proof(address, names)).proof);
    return this.#merge({ ...order, proofs }, answer);
  }

  /** Tells the authority to look at the record of this name now. While it is still looking, this makes it look again. */
  async prove(order: Order, name: string): Promise<Order> {
    const proof = order.proofs.find((entry) => entry.name === name);
    if (!proof) throw new Error("This order asks for no proof of that name.");
    if (proof.status === "pending" || proof.status === "processing") await this.#post(proof.challenge, {});
    return this.refresh(order);
  }

  /** The order and its proofs as they stand at the authority now. */
  async refresh(order: Order): Promise<Order> {
    const answer = await this.#post(order.address, null);
    const proofs: Proof[] = [];
    let askAt = answer.askAt;
    for (const proof of order.proofs) {
      if (proof.status === "valid" || proof.status === "invalid") { proofs.push(proof); continue; }
      const now = await this.#proof(proof.authorization, order.names);
      proofs.push(now.proof);
      if (now.askAt && (!askAt || now.askAt > askAt)) askAt = now.askAt;
    }
    return this.#merge({ ...order, proofs }, { ...answer, askAt });
  }

  /** Sends the request for the certificate, once the order is `ready`. It is made at once, or the order is `processing` for a while. */
  async finish(order: Order, request: Buffer): Promise<Order> {
    return this.#merge(order, await this.#post(order.finalize, { csr: base64url(request) }));
  }

  /** The certificate of a `valid` order and those that lead to its root, as PEM. `key` is the one the request was signed with. */
  async certificate(order: Order, key: KeyObject): Promise<string> {
    if (!order.certificate) throw new Error("This order has no certificate yet.");
    const { text } = await this.#post(order.certificate, null, { accept: "application/pem-certificate-chain", most: mostChain });
    const block = /-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----/g;
    const blocks = text.match(block) ?? [];
    if (blocks.length === 0 || blocks.length > mostCertificates || text.replace(block, "").trim() !== "") throw unexpected("this is no list of certificates");
    let chain: X509Certificate[];
    try { chain = blocks.map((pem) => new X509Certificate(pem)); } catch { throw unexpected("a certificate cannot be read"); }
    const covers = (name: string) => chain[0]?.subjectAltName?.split(", ").some((entry) => entry.toLowerCase() === `dns:${name}`);
    if (!chain[0]?.checkPrivateKey(key) || !order.names.every(covers)) throw unexpected("the certificate is not the one that was asked for");
    return chain.map((certificate) => certificate.toString()).join("");
  }

  /** From when on the authority wants this certificate renewed. Null when it does not say, and then the caller decides by the certificate's own end. */
  async renewal(certificate: string): Promise<{ from: Date } | null> {
    try {
      const parsed = new X509Certificate(certificate), name = renewalName(parsed), { renewalInfo } = await this.#directory();
      if (!name || !renewalInfo || Date.parse(parsed.validTo) <= Date.now()) return null;
      const { status, text } = await this.#request(this.#own(`${renewalInfo}/${name}`), { headers: { accept: "application/json" } });
      if (status !== 200) throw unexpected(`it answered with ${status}`);
      const { start, end } = shaped(Renewal, text, "the time for renewal").suggestedWindow;
      const from = new Date(start);
      if (!(from.getTime() < Date.parse(end))) throw unexpected("the time for renewal ends before it begins");
      return { from };
    } catch (error) {
      this.#options.log(`When to renew the certificate could not be asked: ${line(error instanceof Error ? error.message : String(error))}`);
      return null;
    }
  }

  /** What an answer says about an order, checked against what was ordered. */
  #merge(order: Order, answer: Answer): Order {
    const { status, expires, identifiers, finalize, certificate, error } = shaped(OrderAnswer, answer.text, "the order");
    const names = new Set(identifiers.map(({ value }) => value.toLowerCase()));
    if (names.size !== new Set(order.names).size || !order.names.every((name) => names.has(name))) throw unexpected("the order is for other names");
    return {
      ...order, status, problem: wordsOf(error), expires: expires ?? null, askAt: answer.askAt?.toISOString() ?? null,
      finalize: order.finalize || this.#own(finalize), certificate: certificate ? this.#own(certificate) : null,
    };
  }

  async #proof(address: string, names: string[]): Promise<{ proof: Proof; askAt: Date | null }> {
    const answer = await this.#post(address, null);
    const { status, identifier, wildcard, challenges } = shaped(Authorization, answer.text, "a proof");
    const domain = identifier.value.toLowerCase(), name = wildcard ? `*.${domain}` : domain;
    // The record is written at the person's name service, so it may only ever be one of a name they gave.
    if (!names.includes(name)) throw unexpected("it asks for the proof of another name");
    const challenge = challenges.find(({ type }) => type === "dns-01");
    const done = { name, record: "", value: "", authorization: address, challenge: "" };
    if (status === "valid") return { proof: { ...done, status, problem: "" }, askAt: null };
    const problem = wordsOf(challenge?.error ?? challenges.find(({ error }) => error)?.error);
    if (status !== "pending" || challenge?.status === "invalid") return { proof: { ...done, status: "invalid", problem: problem || `The proof is ${status}.` }, askAt: null };
    if (!challenge) throw unexpected("it offers no proof by DNS");
    if (!/^[\w-]{22,500}$/.test(challenge.token ?? "")) throw unexpected("a proof has no usable token");
    const proof: Proof = {
      name, record: `_acme-challenge.${domain}`, value: sha256(`${challenge.token}.${sha256(JSON.stringify(this.#jwk))}`),
      status: challenge.status === "pending" ? "pending" : "processing", problem, authorization: address, challenge: this.#own(challenge.url),
    };
    return { proof, askAt: answer.askAt };
  }

  /** Gives an address back as it came, because it is signed letter by letter, if it leads to this authority. */
  #own(address: string | null): string {
    if (!address || address.length > 2000 || !/^https:\/\/[\x21-\x7e]+$/.test(address) || !URL.canParse(address)) throw unexpected("an address in it is missing or wrong");
    const { origin, username, password } = new URL(address);
    if (origin !== this.#origin || username || password) throw unexpected("an address in it leads to another server");
    return address;
  }

  async #directory(): Promise<z.infer<typeof Directory>> {
    if (this.#known) return this.#known;
    const { status, text, askAt } = await this.#request(this.#options.directory, { headers: { accept: "application/json" } });
    if (status !== 200) throw this.#refusal(status, text, askAt);
    return (this.#known = shaped(Directory, text, "the list of its addresses"));
  }

  /** Signs in with the key itself. Everything after that is signed in the name of the account it leads to. */
  async #enter(wish: { termsOfServiceAgreed: true } | { onlyReturnExisting: true }): Promise<string> {
    const { text, location } = await this.#post((await this.#directory()).newAccount, wish, { withKey: true });
    const { status } = shaped(Account, text, "the account");
    if (status !== "valid") throw new AuthorityError("refused", `The account at the certificate authority is ${line(status)}.`);
    return (this.#account = this.#own(location));
  }

  async #freshNonce(): Promise<string> {
    const { status, text, askAt } = await this.#request(this.#own((await this.#directory()).newNonce), { method: "HEAD" });
    if (status !== 200 && status !== 204) throw this.#refusal(status, text, askAt);
    const nonce = this.#takeNonce();
    if (!nonce) throw unexpected("the number for the next request is missing");
    return nonce;
  }

  /** Each works once. */
  #takeNonce(): string | undefined {
    const nonce = this.#nonce;
    this.#nonce = undefined;
    return nonce;
  }

  /** A signed request. Without a payload it only reads, which RFC 8555 does by POST too. */
  async #post(address: string, payload: object | null, { withKey = false, accept = "application/json", most = mostJson } = {}): Promise<Answer> {
    const url = this.#own(address);
    const who = withKey ? { jwk: this.#jwk } : { kid: this.#account ?? (await this.#enter({ onlyReturnExisting: true })) };
    for (let tries = 1; ; tries++) {
      const nonce = this.#takeNonce() ?? (await this.#freshNonce());
      const head = base64url(JSON.stringify({ alg: "ES256", ...who, nonce, url })), body = payload ? base64url(JSON.stringify(payload)) : "";
      const signature = sign("sha256", Buffer.from(`${head}.${body}`), { key: this.#options.key, dsaEncoding: "ieee-p1363" }).toString("base64url");
      const answer = await this.#request(url, { method: "POST", headers: { "content-type": "application/jose+json", accept }, body: JSON.stringify({ protected: head, payload: body, signature }) }, most);
      if (answer.status >= 200 && answer.status < 300) return answer;
      const refusal = this.#refusal(answer.status, answer.text, answer.askAt);
      if (refusal.type === "badNonce" && tries === 1) continue;
      this.#options.log(`The certificate authority answered with ${answer.status}: ${refusal.type ? `${refusal.type}, ` : ""}${refusal.message}`);
      throw refusal;
    }
  }

  #refusal(status: number, text: string, askAt: Date | null): AuthorityError {
    let problem: z.infer<typeof Problem> = {};
    try { problem = Problem.parse(JSON.parse(text)); } catch { /* No reason was given, or not in the form that is agreed. */ }
    const type = problem.type?.startsWith(errorNames) ? line(problem.type.slice(errorNames.length)) : undefined;
    const more = type ? { type } : {}, words = wordsOf(problem);
    if (status === 429 || status >= 500 || type === "rateLimited") {
      const why = status === 500 ? "The certificate authority has a fault of its own." : "The certificate authority asks to wait.";
      return new AuthorityError("wait", `${why}${words && ` It says: ${words}`}`, { until: askAt ?? later(usualWait), ...more });
    }
    return new AuthorityError(status >= 400 ? "refused" : "unexpected", words ? `The certificate authority refused: ${words}` : `The certificate authority answered with ${status}.`, more);
  }

  /** One request. An answer that leads elsewhere is not followed, and counts as a refusal. */
  async #request(url: string, init: { method?: string; headers?: Record<string, string>; body?: string }, most = mostJson): Promise<Answer> {
    try {
      const response = await this.#options.fetch(url, { ...init, headers: { "user-agent": "NewHarness", "accept-language": "en", ...init.headers }, signal: AbortSignal.timeout(longest) });
      const nonce = response.headers.get("replay-nonce");
      if (nonce && nonce.length <= 1000 && /^[\w-]+$/.test(nonce)) this.#nonce = nonce;
      const wait = secondsToWait(response);
      return { status: response.status, text: await read(response, most), location: response.headers.get("location"), askAt: wait === undefined ? null : later(wait) };
    } catch (error) {
      if (error instanceof AuthorityError) throw error;
      this.#options.log(`The certificate authority cannot be reached: ${line(causeOf(error))}`);
      throw new AuthorityError("unreachable", "The certificate authority cannot be reached.", { cause: error });
    }
  }
}
