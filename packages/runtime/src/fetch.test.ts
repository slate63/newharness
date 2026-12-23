import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import { type AddressInfo, connect as openSocket, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { afterEach, expect, it } from "vitest";
import { fetchThrough } from "./fetch.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

/** A server with a certificate for these names, made anew each time so that no key lies in the repository. */
async function secureServer(names: string, trusted = true): Promise<{ port: number; asked: (string | undefined)[]; fingerprint: string }> {
  const folder = mkdtempSync(join(tmpdir(), "nh-certificate-"));
  cleanup.push(() => rmSync(folder, { recursive: true, force: true }));
  const [key, cert] = [join(folder, "key.pem"), join(folder, "cert.pem")];
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=test", "-addext", `subjectAltName=${names}`, "-keyout", key, "-out", cert], { stdio: "ignore" });
  if (trusted) {
    const usual = getCACertificates("default");
    setDefaultCACertificates([...usual, readFileSync(cert, "utf8")]);
    cleanup.push(() => setDefaultCACertificates(usual));
  }
  const asked: (string | undefined)[] = [];
  const server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (request, response) => { asked.push(request.headers.host); response.end("here"); });
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  cleanup.push(() => { server.closeAllConnections(); server.close(); });
  return { port: (server.address() as AddressInfo).port, asked, fingerprint: new X509Certificate(readFileSync(cert)).fingerprint256 };
}
/** Every name leads to this computer, as the network helper would connect it. */
function throughHere(certificate?: string) {
  const fetch = fetchThrough(({ port }) => new Promise<Socket>((resolve, reject) => { const socket = openSocket({ host: "127.0.0.1", port }, () => resolve(socket)); socket.once("error", reject); }), certificate);
  cleanup.push(() => fetch.close());
  return fetch;
}

it.each([["a name", "DNS:models.home", "models.home"], ["a number", "IP:127.0.0.1", "127.0.0.1"], ["a long number", "IP:::1", "[::1]"]])("reaches an encrypted address that is %s", async (_kind, names, host) => {
  const { port, asked } = await secureServer(names);
  const response = await throughHere()(`https://${host}:${port}/v1/models`, { signal: AbortSignal.timeout(5000) });
  expect(await response.text()).toBe("here");
  expect(asked).toEqual([`${host}:${port}`]);
});

it.each([["models.home", "DNS:other.home"], ["127.0.0.1", "IP:127.0.0.2"], ["127.0.0.1", "DNS:models.home"]])("refuses a certificate at %s that is for %s", async (host, names) => {
  const { port, asked } = await secureServer(names);
  await expect(throughHere()(`https://${host}:${port}/`, { signal: AbortSignal.timeout(5000) })).rejects.toMatchObject({ cause: { code: "ERR_TLS_CERT_ALTNAME_INVALID" } });
  expect(asked).toEqual([]);
});

it("refuses a certificate that nobody vouches for, also at a number", async () => {
  const { port, asked } = await secureServer("IP:127.0.0.1", false);
  await expect(throughHere()(`https://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(5000) })).rejects.toMatchObject({ cause: { code: "DEPTH_ZERO_SELF_SIGNED_CERT" } });
  expect(asked).toEqual([]);
});

it.each(["models.home", "127.0.0.1", "[::1]"])("takes the one agreed certificate at %s, whoever signed it, and gives any other no request", async (host) => {
  const [own, trusted] = [await secureServer("DNS:other.home", false), await secureServer("DNS:models.home,IP:127.0.0.1,IP:::1")];
  const agreed = throughHere(own.fingerprint);
  expect(await (await agreed(`https://${host}:${own.port}/`, { signal: AbortSignal.timeout(5000) })).text()).toBe("here");
  await expect(agreed(`https://${host}:${trusted.port}/`, { signal: AbortSignal.timeout(5000) })).rejects.toMatchObject({ cause: { code: "certificate", offered: trusted.fingerprint } });
  // Nothing at all is not an agreement.
  await expect(throughHere("")(`https://${host}:${own.port}/`, { signal: AbortSignal.timeout(5000) })).rejects.toMatchObject({ cause: { code: "certificate", offered: own.fingerprint } });
  expect([own.asked.length, trusted.asked.length]).toEqual([1, 0]);
});
