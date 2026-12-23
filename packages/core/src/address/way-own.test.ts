import { execFileSync, spawnSync } from "node:child_process";
import { createHash, createPrivateKey, X509Certificate } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AddressSetting } from "@newharness/nethelper";
import type { MethodName } from "@newharness/protocol";
import { createHarness } from "../../../../tests/fixtures/harness.ts";
import type { Caller, Services } from "../server/services.ts";
import { FileSecretStore, SERVER_OWNER } from "../storage/secrets.ts";
import { addressOf } from "./address.ts";
import { addressFeature } from "./feature.ts";
import { type ProposedAddress, readAddress, type SavedAddress, writeAddress } from "./store.ts";

const day = 24 * 3600_000;
const home = "http://192.168.1.20:8080";

let h: Awaited<ReturnType<typeof createHarness>>, told: AddressSetting[], audited: string[], services: Services, secrets: FileSecretStore, feature: ReturnType<typeof addressFeature.create>, server: Server, folder: string;
beforeEach(async () => {
  h = await createHarness();
  folder = mkdtempSync(join(tmpdir(), "nh-own-"));
  [told, audited] = [[], []];
  secrets = new FileSecretStore(h.dir);
  services = {
    config: { homeNetwork: true, log: (line: string) => h.log.push(line) }, db: h.server, spaces: h.spaces, secrets, bus: { toUser: () => undefined },
    accounts: { users: () => [], sessions: () => [], audit: (_user: string, ...rest: string[]) => { audited.push(rest.join(": ")); } }, network: { useAddress: async (setting: AddressSetting) => { told.push(setting); }, apply: async () => undefined },
  } as unknown as Services;
  feature = addressFeature.create(services);
  server = createServer((asked, answer) => {
    void (async () => {
      for (const route of feature.routes ?? []) if (await route(asked, answer, new URL(asked.url ?? "/", home), () => undefined)) return;
      answer.writeHead(404, { "x-passed-on": "1" }).end();
    })();
  });
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
});
afterEach(() => {
  vi.useRealTimers(); vi.unstubAllEnvs();
  server.closeAllConnections(); server.close();
  void feature.close?.();
  h.spaces.close(); h.tables.close();
  rmSync(folder, { recursive: true, force: true });
});

const call = async (method: MethodName, params: object, origin = home) => feature.handlers?.[method]?.run(params as never, { origin, user: { id: "a", username: "ada" }, sessionId: "s" } as unknown as Caller, services) as unknown;
const propose = async (...names: string[]) => { await call("address.propose", { way: "own", names }); return readAddress(h.server).proposed as ProposedAddress & Required<Pick<SavedAddress, "authority" | "certificates" | "certificate">>; };
/** Takes the proposal into use as if a phone had found everything in order. */
const use = async () => {
  const { proposed } = readAddress(h.server);
  writeAddress(h.server, { proposed: { ...proposed!, checks: (["secure", "socket", "cookie", "worker"] as const).map((id) => ({ id, ok: true, problem: "" })) } });
  await call("address.use", { trustProxy: false });
};
const read = (pem: string) => new X509Certificate(pem);
const put = (name: string, text: string) => { writeFileSync(join(folder, name), text); return join(folder, name); };
/** What `openssl verify` says of a certificate at a moment. LibreSSL can end with 0 although it refused, so the words count too. */
const verify = (authority: string, certificate: string, at: number) => {
  const { status, stdout, stderr } = spawnSync("openssl", ["verify", "-CAfile", put("authority.pem", authority), "-purpose", "sslserver", "-attime", String(Math.floor(at / 1000)), put("one.pem", certificate)], { encoding: "utf8" });
  return { ok: status === 0 && stdout.trim().endsWith(": OK"), said: stdout + stderr };
};
const shown = (pem: string) => execFileSync("openssl", ["x509", "-noout", "-text"], { input: pem, encoding: "utf8" });
const get = (path: string, method = "GET") => new Promise<{ status: number | undefined; headers: Record<string, unknown>; body: Buffer }>((resolve, reject) => {
  const asked = request({ port: (server.address() as AddressInfo).port, method, path }, async (answer) => {
    const parts: Buffer[] = [];
    for await (const part of answer) parts.push(part as Buffer);
    resolve({ status: answer.statusCode, headers: answer.headers, body: Buffer.concat(parts) });
  });
  asked.on("error", reject);
  asked.end();
});
/** Puts a program in front of `openssl` that writes down what it was given, what it could see and what lay in the folder for temporary files. */
function watched(): { seen: () => string; inputs: () => string[]; temporary: string } {
  const real = execFileSync("sh", ["-c", "command -v openssl"], { encoding: "utf8" }).trim();
  const [bin, temporary, notes] = ["bin", "temporary", "notes"].map((name) => join(folder, name)) as [string, string, string];
  for (const each of [bin, temporary, notes]) mkdirSync(each);
  writeFileSync(join(bin, "openssl"), `#!/bin/sh
{ printf '%s\\n' "$@"; env; ps -o args= -p "$PPID"; find '${temporary}' -type f -exec cat {} +; } >> '${notes}/seen'
cat > '${notes}/input'.$$
'${real}' "$@" < '${notes}/input'.$$
status=$?
find '${temporary}' -type f -exec cat {} + >> '${notes}/seen'
exit $status
`);
  chmodSync(join(bin, "openssl"), 0o755);
  vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
  vi.stubEnv("TMPDIR", temporary);
  return {
    temporary, seen: () => readFileSync(join(notes, "seen"), "utf8"),
    inputs: () => [...new Set(readdirSync(notes).filter((name) => name.startsWith("input.")).map((name) => readFileSync(join(notes, name), "utf8")))],
  };
}

it("is not made for a name or a number whose certificate is in use, because a browser is shown only one of them", async () => {
  await propose("nas.lan", "192.168.1.20");
  await use();
  const before = readAddress(h.server);
  await expect(propose("nas.lan")).rejects.toThrow("The certificate in use is for nas.lan already. Remove the address in use first, then make a new authority.");
  await expect(propose("other.lan", "10.0.0.5")).rejects.toThrow("for 10.0.0.5 or another address of this kind already.");
  expect(readAddress(h.server)).toEqual(before);
  await propose("other.lan");
  await call("address.remove", {});
  await call("address.remove", {});
  // Removed only after the answer is on its way.
  await expect.poll(() => readAddress(h.server).current, { timeout: 10_000 }).toBeNull();
  await propose("nas.lan", "192.168.1.20");
});

describe("an authority of one's own", () => {
  it("signs five certificates that follow each other for more than ten years, and each is accepted for every name", async () => {
    const before = Date.now();
    const { authority, certificates, certificate, url } = await propose("nas.lan", "192.168.1.20", "fd00::5");
    expect([url, certificate === certificates[0], certificates.length]).toEqual(["https://nas.lan:8080", true, 5]);
    const times = certificates.map((each) => [read(each).validFromDate.getTime(), read(each).validToDate.getTime()] as const);
    const [begins] = times[0]!;
    // It holds already for a device whose clock is a little behind.
    expect(begins).toBeLessThanOrEqual(before - day);
    expect(times.map(([from, to]) => [(from - begins) / day, (to - from) / day])).toEqual([[0, 800], [770, 800], [1540, 800], [2310, 800], [3080, 800]]);
    expect((times[4]![1] - begins) / day).toBe(3880);
    for (const [index, each] of certificates.entries()) {
      const [from, to] = times[index]!;
      expect(verify(authority, each, index === 4 ? to - 1000 : from + 1000), `${index}`).toMatchObject({ ok: true });
      expect([read(each).checkHost("nas.lan"), read(each).checkIP("192.168.1.20"), read(each).checkIP("fd00::5"), read(each).checkHost("bank.example")]).toEqual(["nas.lan", "192.168.1.20", "fd00::5", undefined]);
      expect(read(each).ca).toBe(false);
    }
    expect(new Set(certificates.map((each) => read(each).serialNumber)).size).toBe(5);
    expect(read(certificate).checkPrivateKey(createPrivateKey(secrets.get(SERVER_OWNER, "address-key-next") ?? ""))).toBe(true);
  });

  it("is refused for any other name, also when somebody has its key", async () => {
    const { inputs } = watched();
    const { authority, certificates } = await propose("nas.lan", "192.168.1.20");
    const key = inputs().find((input) => input.includes("PRIVATE KEY") && read(authority).checkPrivateKey(createPrivateKey(input))) ?? "";
    expect(key).not.toBe("");
    const signed = (name: string) => {
      const [keyFile, request] = [put("key", key), join(folder, "request")];
      execFileSync("openssl", ["req", "-new", "-key", keyFile, "-subj", "/CN=other", "-out", request], { stdio: "ignore" });
      return execFileSync("openssl", ["x509", "-req", "-in", request, "-CA", put("ca.pem", authority), "-CAkey", keyFile, "-set_serial", "7", "-days", "5", "-extfile", put("names", `subjectAltName=${name}\nextendedKeyUsage=serverAuth\n`)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    };
    for (const wrong of ["DNS:bank.example", "IP:192.168.1.21", "IP:fd00::5"]) {
      const { ok, said } = verify(authority, signed(wrong), Date.now() + 60_000);
      expect(ok, wrong).toBe(false);
      expect(said).toContain("permitted subtree violation");
    }
    // The refusal was for the name and nothing else.
    expect(verify(authority, signed("DNS:nas.lan,IP:192.168.1.20"), Date.now() + 60_000)).toMatchObject({ ok: true });
    expect(verify(authority, certificates[0]!, Date.now())).toMatchObject({ ok: true });
  });

  it("mentions names and addresses in its limit, also when there are none of a kind", async () => {
    const numbers = shown((await propose("192.168.1.20")).authority);
    expect(numbers).toMatch(/Name Constraints: critical\s+Permitted:\s+DNS:name\.invalid\s+IP:192\.168\.1\.20\/255\.255\.255\.255\n/);
    const { authority, certificate } = await propose("nas");
    expect(shown(authority)).toMatch(/Name Constraints: critical\s+Permitted:\s+DNS:nas\s+Excluded:\s+IP:0\.0\.0\.0\/0\.0\.0\.0\s+IP:0:0:0:0:0:0:0:0\/0:0:0:0:0:0:0:0\n/);
    expect(verify(authority, certificate, Date.now())).toMatchObject({ ok: true });
  });

  it("leaves its key in no argument, setting, file, log, record or secret", async () => {
    const { seen, inputs, temporary } = watched();
    const { authority } = await propose("nas.lan");
    await use();
    const keys = inputs().filter((input) => input.includes("PRIVATE KEY")).map((input) => createPrivateKey(input));
    const own = keys.filter((key) => read(authority).checkPrivateKey(key));
    // The other is the key of the server itself.
    expect([keys.length, own.length]).toEqual([2, 1]);
    const everything = (at: string): string => readdirSync(at, { withFileTypes: true, recursive: true }).filter((entry) => entry.isFile()).map((entry) => readFileSync(join(entry.parentPath, entry.name), "latin1")).join("\n");
    const places = { "what others can see": seen(), "the server's folder": everything(h.dir), "the temporary folder": everything(temporary), "the record": JSON.stringify(readAddress(h.server)), "the log": [...h.log, ...audited].join("\n"), "the helper": JSON.stringify(told), "the secrets": ["address-key", "address-acme", "address-token"].flatMap((name) => [name, `${name}-next`]).map((name) => secrets.get(SERVER_OWNER, name) ?? "").join("\n") };
    expect(places["what others can see"]).toContain("BEGIN CERTIFICATE");
    const pem = own[0]!.export({ type: "pkcs8", format: "pem" }).toString();
    const forms = [pem.split("\n")[1]!.slice(20), own[0]!.export({ format: "jwk" }).d!, Buffer.from(own[0]!.export({ format: "jwk" }).d!, "base64url").toString("hex")];
    // Not with `toContain`, which would print all of it.
    expect(Object.entries(places).filter(([, text]) => forms.some((form) => text.includes(form))).map(([place]) => place)).toEqual([]);
    expect(places["what others can see"].includes("PRIVATE KEY")).toBe(false);
    expect(readdirSync(temporary)).toEqual([]);
  });

  it("leaves nothing behind when it cannot be made", async () => {
    const { temporary } = watched();
    writeFileSync(join(folder, "bin", "openssl"), "#!/bin/sh\necho no >&2\nexit 1\n");
    await expect(propose("nas.lan")).rejects.toThrow("openssl");
    expect([readdirSync(temporary), readAddress(h.server).proposed, secrets.get(SERVER_OWNER, "address-key-next")]).toEqual([[], null, undefined]);
  });

  it("takes only names of one server and private addresses", async () => {
    for (const wrong of ["https://nas.lan", "nas.lan:8080", "*.lan", "*", "nas lan", "nas.lan/x", "localhost", "app.localhost", "", "nas_1", "a,DNS:b", "x\ny", "$x", "fe80::1%en0"]) await expect(propose(wrong), wrong).rejects.toMatchObject({ code: "invalid" });
    for (const wrong of ["8.8.8.8", "127.0.0.1", "::1", "fe80::1", "192.168.1", "1.2.3.400", "2001:db8::1"]) await expect(propose("nas.lan", wrong), wrong).rejects.toThrow("Enter the private address");
    expect(readAddress(h.server).proposed).toBeNull();
    expect(await propose(" NAS.lan ", "nas.lan", "FD00:0:0::5")).toMatchObject({ url: "https://nas.lan:8080", names: ["nas.lan", "fd00::5"] });
    expect(await propose("fd00::5")).toMatchObject({ url: "https://[fd00::5]:8080" });
  });
});

describe("the certificates of an authority of one's own", () => {
  it("are used one after the other, and the server answers to every name they are for", async () => {
    const { certificates } = await propose("nas.lan", "nas", "192.168.1.20");
    await use();
    const start = Date.now();
    const inUse = () => certificates.indexOf(readAddress(h.server).current?.certificate ?? "");
    expect(inUse()).toBe(0);
    expect(told.at(-1)).toMatchObject({ hosts: ["nas.lan", "nas", "192.168.1.20"], tls: { cert: certificates[0], key: secrets.get(SERVER_OWNER, "address-key") } });
    vi.useFakeTimers({ toFake: ["Date"] });
    const after = async (days: number) => { vi.setSystemTime(start + days * day); await feature.upkeep?.(); return inUse(); };
    const before = told.length;
    expect(await after(769)).toBe(0);
    // Nothing changed, so the network helper was not asked for anything.
    expect(told).toHaveLength(before);
    expect(await after(771)).toBe(1);
    expect(told.at(-1)?.tls?.cert).toBe(certificates[1]);
    expect(await call("address.status", {})).toMatchObject({ current: { until: read(certificates[1]!).validToDate.toISOString(), renewsAt: new Date(read(certificates[2]!).validFromDate.getTime() + day).toISOString() } });
    // A server that was off for years goes on with the one for today.
    expect(await after(2400)).toBe(3);
    expect(await after(3850)).toBe(4);
    expect(await call("address.status", {})).toMatchObject({ current: { renewsAt: null } });
  });
});

describe("the file for a phone", () => {
  it("is the authority whose fingerprint is shown, needs no sign-in, and is gone with the address", async () => {
    expect((await get("/certificate.crt")).status).toBe(404);
    const matches = async () => {
      const { status, headers, body } = await get("/certificate.crt");
      expect([status, headers["content-type"], headers["cache-control"]]).toEqual([200, "application/x-x509-ca-cert", "no-store"]);
      const { fingerprint } = await call("address.status", {}) as { fingerprint: string };
      expect(createHash("sha256").update(body).digest("hex").toUpperCase()).toBe(fingerprint.replaceAll(":", ""));
      return new X509Certificate(body);
    };
    const { authority } = await propose("nas.lan");
    expect((await matches()).raw).toEqual(read(authority).raw);
    await use();
    expect((await matches()).raw).toEqual(read(authority).raw);
    // A phone needs the new one before the new address can be checked.
    const next = await propose("nas.home");
    expect((await matches()).raw).toEqual(read(next.authority).raw);
    await call("address.remove", {});
    expect((await matches()).raw).toEqual(read(authority).raw);
    const head = await get("/certificate.crt", "HEAD");
    expect([head.status, Number(head.headers["content-length"]), head.body.length]).toEqual([200, read(authority).raw.length, 0]);
    for (const [method, path] of [["POST", "/certificate.crt"], ["GET", "/certificate.crt/"], ["GET", "/certificate"]] as const) expect((await get(path, method)).headers["x-passed-on"], `${method} ${path}`).toBe("1");
    await call("address.remove", {});
    await expect.poll(() => readAddress(h.server).current, { timeout: 5000 }).toBeNull();
    expect([(await get("/certificate.crt")).status, secrets.get(SERVER_OWNER, "address-key")]).toEqual([404, undefined]);
  });
  it("does not exist on a server whose address is set where it is started", async () => {
    await propose("nas.lan");
    services.config.homeNetwork = false;
    expect((await get("/certificate.crt")).status).toBe(404);
    expect(addressOf(services).saved().proposed).toBeNull();
  });
});
