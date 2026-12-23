import { generateKeyPairSync, type KeyObject, randomBytes, X509Certificate } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UserError } from "../errors.ts";
import type { Route } from "../server/http.ts";
import type { Address } from "./address.ts";
import { addressAt, homeAddress, type WayWork } from "./handlers.ts";
import { isCertifiable, runOpenssl } from "./openssl.ts";
import type { SavedAddress } from "./store.ts";

export const certificatePath = "/certificate.crt";

const day = 24 * 3600_000;
/** Phones refuse a certificate that lasts longer than 825 days. The next one begins before the one in use ends, so a server that was off for some weeks still has one. */
const count = 5, lasts = 800 * day, overlap = 30 * day;
/** For devices whose clock is behind. Each certificate begins this much before it is used. */
const early = day;

const newKey = (): KeyObject => generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
const pemOf = (key: KeyObject): string => key.export({ type: "pkcs8", format: "pem" }).toString();

/** Of what `nameFrom` let through. No name has a colon, and none is only numbers. */
const isSix = (name: string): boolean => name.includes(":");
const isNumber = (name: string): boolean => isSix(name) || /^[\d.]+$/.test(name);

/** One name or private address as a browser spells it. Nothing in it can mean something to `openssl`. */
function nameFrom(entered: string): string {
  const text = entered.trim().toLowerCase();
  if (/^[\d.]+$|^[\da-f.]*:[\da-f:.]*$/.test(text)) {
    const number = homeAddress(text);
    return isSix(number) ? new URL(`http://[${number}]`).hostname.slice(1, -1) : number;
  }
  const isName = !text.startsWith("*") && isCertifiable(text.includes(".") ? text : `${text}.lan`) && URL.canParse(`http://${text}`) && new URL(`http://${text}`).hostname === text;
  if (!isName || text === "localhost" || text.endsWith(".localhost")) throw new UserError("invalid", "Enter names such as nas.lan and private addresses such as 192.168.1.20, without https:// and without a port.");
  return text;
}

/** What the authority may sign for. Both kinds are always mentioned, because a rule limits only the kinds it mentions. */
function limits(names: readonly string[]): string[] {
  const dns = names.filter((name) => !isNumber(name)), numbers = names.filter((name) => isNumber(name));
  return [
    ...(dns.length ? dns : ["name.invalid"]).map((name, index) => `permitted;DNS.${index} = ${name}`),
    ...(numbers.length
      ? numbers.map((address, index) => `permitted;IP.${index} = ${address}/${isSix(address) ? Array(8).fill("ffff").join(":") : "255.255.255.255"}`)
      : ["excluded;IP.0 = 0.0.0.0/0.0.0.0", `excluded;IP.1 = ${[0, 0].map(() => Array(8).fill("0").join(":")).join("/")}`]),
  ];
}

const settings = (folder: string, names: readonly string[]): string => `
[ca]
default_ca = own
[own]
database = ${folder}/index
serial = ${folder}/serial
new_certs_dir = ${folder}/made
default_md = sha256
policy = any
unique_subject = no
[any]
commonName = supplied
[req]
distinguished_name = subject
[subject]
[authority]
basicConstraints = critical,CA:TRUE,pathlen:0
keyUsage = critical,keyCertSign
subjectKeyIdentifier = hash
nameConstraints = critical,@limits
[limits]
${limits(names).join("\n")}
[server]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature
extendedKeyUsage = serverAuth
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid:always
subjectAltName = ${names.map((name) => `${isNumber(name) ? "IP" : "DNS"}:${name}`).join(",")}
`;

/** As `openssl ca` reads a time. Certificates write years from 2050 on with four digits. */
const stamp = (time: number): string => {
  const text = `${new Date(time).toISOString().replace(/\D/g, "").slice(0, 14)}Z`;
  return Number(text.slice(0, 4)) < 2050 ? text.slice(2) : text;
};

/**
 * Makes an authority that can sign only for these names, lets it sign all certificates the server will need, and forgets its key. That key is never
 * more than a variable here and the input of `openssl`. What lies in the folder meanwhile is what every visitor of the server may see.
 */
async function makeAuthority(names: readonly string[], now: number): Promise<{ authority: string; certificates: string[]; key: string }> {
  const folder = mkdtempSync(join(tmpdir(), "nh-authority-"));
  const at = (name: string): string => join(folder, name);
  try {
    mkdirSync(at("made"));
    writeFileSync(at("settings"), settings(folder, names));
    writeFileSync(at("index"), "");
    // Positive, and of the same length every time.
    writeFileSync(at("serial"), `4${randomBytes(16).toString("hex").slice(1)}\n`);
    const authorityKey = pemOf(newKey()), key = pemOf(newKey());
    const ask = async (file: string, subject: string, signer: string): Promise<string> => {
      writeFileSync(at(file), await runOpenssl(["req", "-config", at("settings"), "-new", "-sha256", "-key", "/dev/stdin", "-subj", `/CN=${subject}`], signer));
      return at(file);
    };
    const sign = async (request: string, from: number, until: number, more: string[]): Promise<string> =>
      (await runOpenssl(["ca", "-config", at("settings"), "-batch", "-notext", "-keyfile", "/dev/stdin", "-in", request, "-startdate", stamp(from), "-enddate", stamp(until), ...more], authorityKey)).toString();

    const begin = now - early, step = lasts - overlap;
    const last = begin + (count - 1) * step + lasts;
    // The name a phone lists it under. A name in a certificate has 64 characters at most.
    const title = `NewHarness ${new Date(now).toISOString().slice(0, 10)} ${names[0]}`.slice(0, 64);
    const authority = await sign(await ask("authority.request", title, authorityKey), begin, last, ["-selfsign", "-extensions", "authority"]);
    writeFileSync(at("authority"), authority);
    const request = await ask("server.request", "NewHarness", key);
    const certificates: string[] = [];
    // One after the other, because `openssl` keeps a list of them.
    for (let from = begin; certificates.length < count; from += step) certificates.push(await sign(request, from, from + lasts, ["-cert", at("authority"), "-extensions", "server"]));
    return { authority, certificates, key };
  } finally { rmSync(folder, { recursive: true, force: true }); }
}

const usedFrom = (certificate: string): number => new X509Certificate(certificate).validFromDate.getTime() + early;
/** The certificate to use now, and when the one after it takes its place. */
function turn({ certificates = [] }: SavedAddress): Pick<SavedAddress, "certificate" | "renewsAt"> {
  const next = certificates.findIndex((certificate) => usedFrom(certificate) > Date.now());
  const certificate = certificates.at(next === -1 ? -1 : Math.max(0, next - 1));
  const following = next === -1 ? undefined : certificates[Math.max(1, next)];
  return { ...(certificate && { certificate }), ...(following && { renewsAt: new Date(usedFrom(following)).toISOString() }) };
}

export const ownWay = (address: Address): WayWork<"own"> => ({
  propose: async ({ names: entered }, caller) => {
    const names = [...new Set(entered.map(nameFrom))];
    const [first = ""] = names;
    // A browser is shown one certificate for a name, and for all numbers together. While the old one is in use, the new one could never pass its check.
    const { current } = address.saved();
    const inUse = current?.certificate === undefined ? [] : [new URL(current.url).hostname.replace(/^\[|\]$/g, ""), ...(current.names ?? [])];
    const clash = names.find((name) => inUse.includes(name) || (isNumber(name) && inUse.some(isNumber)));
    if (clash !== undefined) throw new UserError("conflict", `The certificate in use is for ${clash}${isNumber(clash) ? " or another address of this kind" : ""} already. Remove the address in use first, then make a new authority.`);
    const url = addressAt(isSix(first) ? `[${first}]` : first, caller, address.fronts());
    const { authority, certificates, key } = await makeAuthority(names, Date.now());
    const proposed = { url, way: "own" as const, names, authority, certificates, fingerprint: new X509Certificate(authority).fingerprint256, step: "check" as const, checks: [] };
    return { proposed: { ...proposed, ...turn(proposed) }, secrets: { "address-key": key } };
  },
  look: async () => {
    const isDue = (current: SavedAddress | null): current is SavedAddress => current?.way === "own" && turn(current).certificate !== current.certificate;
    if (!isDue(address.saved().current)) return;
    await address.change(({ current }) => {
      if (!isDue(current)) return {};
      const { renewsAt: _before, ...rest } = current;
      return { current: { ...rest, ...turn(current) } };
    });
  },
  // The certificates went with the record, and the key with the secrets.
  remove: async () => undefined,
});

/** `GET /certificate.crt`: the authority for a phone that shall trust it, the one being tried before the one in use. Nobody is signed in on that phone yet. */
export const certificateRoute = (address: Address): Route => async (request, response, url) => {
  if (url.pathname !== certificatePath || (request.method !== "GET" && request.method !== "HEAD")) return false;
  const { current, proposed } = address.saved();
  const authority = proposed?.authority ?? current?.authority;
  const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
  if (authority === undefined) response.writeHead(404, headers).end();
  // The bytes of the certificate itself, so that the SHA-256 of the file is its fingerprint.
  else { const { raw } = new X509Certificate(authority); response.writeHead(200, { ...headers, "content-type": "application/x-x509-ca-cert", "content-length": raw.length }).end(request.method === "HEAD" ? undefined : raw); }
  return true;
};
