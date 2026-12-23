import { createPrivateKey, X509Certificate } from "node:crypto";
import { createServer as createHttpServer, type IncomingMessage } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { createServer, isIP, isIPv6, type Server, type Socket } from "node:net";
import { createSecureContext, type SecureContext } from "node:tls";
import { addressInRanges } from "./addresses.ts";
import type { AddressSetting } from "./control.ts";
import { hostOf, type IngressOptions, isEncrypted, notHere, oneOf, passToCore } from "./ingress.ts";
import { isHomeHost } from "./public-address.ts";

/** In milliseconds: how long a client may take for its first byte and again for its TLS greeting, for all headers, and for a whole request; and how often the last two are looked at. */
export type HomeLimits = { greeting: number; headers: number; request: number; look: number };
/** The last three are those of every Node server. */
export const usualLimits: HomeLimits = { greeting: 10_000, headers: 60_000, request: 300_000, look: 30_000 };

export type HomeIngressOptions = Pick<IngressOptions, "coreSocket" | "hosts" | "discardMs"> & { limits?: HomeLimits };

/** The first byte of every TLS connection. No HTTP request can begin with it. */
const tlsHandshake = 0x16;

type Pair = NonNullable<AddressSetting["tls"]>;
type Shown = { pair: Pair; certificate: X509Certificate; context: SecureContext };
/** Throws when the two do not work together. */
function read(pair: Pair): Shown {
  const certificate = new X509Certificate(pair.cert);
  // Without this a certificate with no key would be taken, and then answer nobody.
  if (!certificate.checkPrivateKey(createPrivateKey(pair.key))) throw new Error("The key does not belong to the certificate.");
  return { pair, certificate, context: createSecureContext(pair) };
}

function checkProxies(proxies: readonly string[]): void {
  for (const proxy of proxies) {
    const network = proxy.split("/")[0] ?? "";
    let isRange = false;
    try { isRange = isIP(network) !== 0 && addressInRanges(network, [proxy]); } catch { /* the length of the range is impossible */ }
    if (!isRange) throw new Error(`The proxy "${proxy}" is not an address or range.`);
  }
}

/**
 * The only listener of a server on a home network. One port speaks http and https: the first byte of a connection decides, once, which of two
 * servers gets it. Neither of them listens anywhere itself.
 */
export function createHomeIngress(options: HomeIngressOptions): { server: Server; use: (setting: AddressSetting) => void } {
  const limits = options.limits ?? usualLimits;
  let setting: AddressSetting = { hosts: [], proxies: [], tls: null, plain: true };
  let isOwn = oneOf(options.hosts);
  let valid: { from: number; to: number } | undefined;
  /** The certificate in use, and then the one that is being tried. */
  let shown: Shown[] = [];

  /** Nobody is locked out by a certificate that ended: plain requests are refused only while an encrypted one would work. */
  const answersPlain = () => setting.plain || !valid || Date.now() < valid.from || Date.now() > valid.to;
  const refusal = (request: IncomingMessage): string | undefined => {
    const host = hostOf(request);
    if (!isOwn(host) && !isHomeHost(host)) return notHere;
    if (isEncrypted(request) || answersPlain()) return undefined;
    const name = setting.hosts[0] ?? host;
    // The browser's own port is the right one: Docker may publish another than the one listened on here.
    return `Open https://${isIPv6(name) ? `[${name}]` : name}${/:\d+$/.exec(request.headers.host ?? "")?.[0] ?? ""} instead.`;
  };
  const { handler, upgrade } = passToCore({
    coreSocket: options.coreSocket, ...(options.discardMs === undefined ? {} : { discardMs: options.discardMs }),
    refusal, trustedProxies: () => setting.proxies,
  });

  const slow = { headersTimeout: limits.headers, requestTimeout: limits.request, connectionsCheckingInterval: limits.look };
  const plain = createHttpServer(slow, handler);
  const safe = createHttpsServer({ ...slow, handshakeTimeout: limits.greeting, SNICallback: (name, done) => done(null, shown.find(({ certificate }) => certificate.checkHost(name) !== undefined)?.context) }, handler);
  for (const inner of [plain, safe]) {
    inner.on("upgrade", upgrade);
    // Node watches for slow clients only from this event on, and a server that never listens would not have it.
    inner.emit("listening");
  }

  // As Node's own http server does, so that a client that has sent all it wants to say still hears the answer.
  const server = createServer({ allowHalfOpen: true, noDelay: true }, (socket: Socket) => {
    const drop = () => { socket.destroy(); };
    // It stays for as long as the connection lasts: an error that nobody listens for would end the helper.
    socket.on("error", drop);
    const silent = setTimeout(drop, limits.greeting);
    socket.once("close", () => clearTimeout(silent));
    socket.once("end", drop);
    socket.once("data", (start: Buffer) => {
      clearTimeout(silent);
      socket.off("end", drop);
      socket.pause();
      socket.unshift(start);
      if (start[0] !== tlsHandshake) {
        plain.emit("connection", socket);
        socket.resume();
      } else if (shown.length) {
        socket.allowHalfOpen = false;
        safe.emit("connection", socket);
      } else drop();
    });
  });
  server.once("close", () => { plain.close(); safe.close(); });

  return {
    server,
    use: (next) => {
      // All of it is tried before any of it counts.
      checkProxies(next.proxies);
      const own = oneOf([...options.hosts, ...next.hosts]);
      const inUse = next.tls && read(next.tls), tried = next.tried ? read(next.tried) : null;
      const all = [inUse, tried].filter((one) => one !== null);
      // A browser that was given a number names no host. Then the certificate that holds for numbers is meant.
      const usual = all.find(({ certificate }) => certificate.subjectAltName?.includes("IP Address:")) ?? all[0];
      if (usual) safe.setSecureContext(usual.pair);
      shown = all;
      setting = next;
      isOwn = own;
      valid = inUse ? { from: inUse.certificate.validFromDate.getTime(), to: inUse.certificate.validToDate.getTime() } : undefined;
    },
  };
}
