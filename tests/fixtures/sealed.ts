import { execFileSync } from "node:child_process";
import dgram from "node:dgram";
import dns from "node:dns";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import net, { type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";

export type Sealed = {
  /** Opens a connection to this computer, whatever the name, as the network helper would. The only way left. */
  dial: (target: { host: string; port: number }) => Promise<Socket>;
  /** What was asked for through `dial`. */
  dialled: string[];
  /** What else tried to reach the network. */
  tried: string[];
  restore: () => void;
};

/**
 * Replaces every way a library has to open a connection or to look up a name by one that throws.
 * `Socket.prototype.connect` lies below all of them, so a library that kept its own reference to `net.connect` is caught as well.
 * Encryption around a socket that is already open is ours alone: `tls.connect` throws for libraries even then.
 */
export function seal(): Sealed {
  const [dialled, tried]: [string[], string[]] = [[], []];
  const ours = new WeakSet<Socket>();
  const undo: (() => void)[] = [];
  const replace = (holder: object, name: string) => {
    const place = holder as Record<string, unknown>;
    const before = place[name];
    if (typeof before !== "function") return;
    place[name] = function (this: unknown, ...args: unknown[]) {
      // Node looks up the number a test server listens on. Nobody is asked for a number.
      const harmless = (this instanceof net.Socket && ours.has(this)) || (name === "lookup" && net.isIP(String(args[0])) > 0);
      if (harmless) return (before as (...all: unknown[]) => unknown).apply(this, args);
      tried.push(name);
      throw new Error(`sealed: ${name}`);
    };
    undo.push(() => { place[name] = before; });
  };
  for (const name of ["connect", "createConnection"]) replace(net, name);
  replace(net.Socket.prototype, "connect");
  replace(tls, "connect");
  replace(dgram, "createSocket");
  for (const holder of [dns, dns.promises, dns.Resolver.prototype, dns.promises.Resolver.prototype]) {
    for (const name of ["lookup", "resolve", "resolve4", "resolve6", "resolveAny", "resolveMx", "resolveSrv", "resolveTxt"]) replace(holder, name);
  }
  replace(globalThis, "fetch");
  return {
    dialled, tried,
    dial: ({ host, port }) => new Promise((resolve, reject) => {
      dialled.push(`${host}:${port}`);
      const socket = new net.Socket();
      ours.add(socket);
      socket.once("error", reject);
      socket.connect(port, "127.0.0.1", () => { socket.off("error", reject); resolve(socket); });
    }),
    restore: () => { for (const step of undo.splice(0).reverse()) step(); },
  };
}

export type Certificate = { key: string; cert: string; /** SHA-256, as `openssl` and browsers write it. */ fingerprint: string };

/** Made anew each time, so that no key lies in the repository. `names` as in `DNS:mail.test,IP:127.0.0.1`. */
export function makeCertificate(names: string): Certificate {
  const folder = mkdtempSync(join(tmpdir(), "nh-certificate-"));
  try {
    const [key, cert] = [join(folder, "key.pem"), join(folder, "cert.pem")];
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=test", "-addext", `subjectAltName=${names}`, "-keyout", key, "-out", cert], { stdio: "ignore" });
    const fingerprint = execFileSync("openssl", ["x509", "-in", cert, "-noout", "-fingerprint", "-sha256"], { encoding: "utf8" }).trim().replace(/^.*=/, "");
    return { key: readFileSync(key, "utf8"), cert: readFileSync(cert, "utf8"), fingerprint };
  } finally { rmSync(folder, { recursive: true, force: true }); }
}

/** Lets this process trust `certificate` as if a public authority had signed it, until the returned function is called. */
export function trust(certificate: Certificate): () => void {
  const usual = tls.getCACertificates("default");
  tls.setDefaultCACertificates([...usual, certificate.cert]);
  return () => tls.setDefaultCACertificates(usual);
}
