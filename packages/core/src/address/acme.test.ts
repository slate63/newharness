import { execFileSync } from "node:child_process";
import { createPrivateKey, generateKeyPairSync, X509Certificate } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSecureContext } from "node:tls";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeAuthority, makeCertificate, readRequest } from "../../../../tests/fixtures/fake-authority.ts";
import { Authority, type AuthorityError, type Order } from "./acme.ts";
import { certificateRequest, runOpenssl } from "./openssl.ts";

const newKey = () => generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
const pemOf = (key: ReturnType<typeof newKey>) => key.export({ type: "pkcs8", format: "pem" }).toString();
/** The middle of a key, as it would stand in a text that gives it away. */
const heartOf = (key: ReturnType<typeof newKey>) => pemOf(key).split("\n")[1]!.slice(20);
const names = ["ada.example", "*.ada.example"];

let fake: FakeAuthority, log: string[], account: ReturnType<typeof newKey>, authority: Authority;
const withKey = (key = account) => new Authority({ directory: fake.directory, fetch: fake.fetch, key, log: (line) => log.push(line) });
const failure = async (work: Promise<unknown>) => work.then(() => { throw new Error("It did not fail."); }, (error: AuthorityError) => error);
const publish = (order: Order, name: string) => { const { record, value } = order.proofs.find((proof) => proof.name === name)!; fake.records.set(record, [value]); };
async function provenOrder(): Promise<Order> {
  let order = await authority.order(names);
  for (const name of names) { publish(order, name); order = await authority.prove(order, name); }
  return order;
}

beforeEach(() => { fake = new FakeAuthority(); log = []; account = newKey(); authority = withKey(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe("a certificate from a public authority", () => {
  it("is made for a name and all names below it, one proof after the other", async () => {
    expect(await authority.account(true)).toEqual({ terms: fake.terms });
    let order = await authority.order(names);
    expect(order.status).toBe("pending");
    expect(order.proofs.map(({ name, record, status }) => [name, record, status]).toSorted()).toEqual([["*.ada.example", "_acme-challenge.ada.example", "pending"], ["ada.example", "_acme-challenge.ada.example", "pending"]]);
    // One value stands in the record at a time, as with a name service that holds only one.
    publish(order, "ada.example");
    order = await authority.prove(order, "ada.example");
    expect([order.status, order.proofs.find(({ name }) => name === "ada.example")!.status]).toEqual(["pending", "valid"]);
    publish(order, "*.ada.example");
    order = await authority.prove(order, "*.ada.example");
    expect(order.status).toBe("ready");
    const key = newKey();
    order = await authority.finish(order, await certificateRequest(key, names));
    expect(order.status).toBe("valid");
    const chain = await authority.certificate(order, key);
    const [leaf, root] = chain.match(/-----BEGIN[^]+?-----END CERTIFICATE-----/g)!.map((pem) => new X509Certificate(pem));
    expect(leaf!.subjectAltName!.split(", ").toSorted()).toEqual(["DNS:*.ada.example", "DNS:ada.example"]);
    expect(leaf!.checkIssued(root!) && leaf!.verify(root!.publicKey)).toBe(true);
    expect(() => createSecureContext({ cert: chain, key: pemOf(key) })).not.toThrow();
    expect(log).toEqual([]);
  });

  it("asks nobody but the authority, and says who asks", async () => {
    await authority.account(true);
    await provenOrder();
    expect(fake.requests.every(({ headers }) => headers["user-agent"] === "NewHarness")).toBe(true);
    expect(fake.requests.filter(({ method }) => method === "POST").length).toBeGreaterThan(5);
  });

  it("can take a while", async () => {
    fake.slow = true;
    await authority.account(true);
    const key = newKey();
    let order = await authority.finish(await provenOrder(), await certificateRequest(key, names));
    expect([order.status, order.certificate]).toEqual(["processing", null]);
    expect(Date.parse(order.askAt!) - Date.now()).toBeGreaterThan(3000);
    await expect(authority.certificate(order, key)).rejects.toThrow("no certificate yet");
    order = await authority.refresh(await authority.refresh(order));
    expect(await authority.certificate(order, key)).toContain("BEGIN CERTIFICATE");
  });

  it("needs no new proof where the authority remembers the last one", async () => {
    await authority.account(true);
    await provenOrder();
    const again = await authority.order(names);
    expect(again.status).toBe("ready");
    expect(again.proofs.map(({ status, value }) => [status, value])).toEqual([["valid", ""], ["valid", ""]]);
  });
});

describe("the work goes on after a restart", () => {
  it("with an order that was saved after the first proof", async () => {
    await authority.account(true);
    const first = await authority.order(names);
    publish(first, "ada.example");
    const saved = JSON.stringify(await authority.prove(first, "ada.example"));
    authority = withKey(createPrivateKey(pemOf(account)));
    let order = JSON.parse(saved) as Order;
    publish(order, "*.ada.example");
    order = await authority.prove(order, "*.ada.example");
    const key = newKey();
    order = await authority.finish(order, await certificateRequest(key, names));
    expect(await authority.certificate(order, key)).toContain("BEGIN CERTIFICATE");
    expect(fake.accounts).toBe(1);
    expect(fake.requests.filter(({ path }) => path === "/new-order")).toHaveLength(1);
  });

  it("and never makes an account without the person's yes to the terms", async () => {
    const error = await failure(authority.order(names));
    expect([error.reason, error.type]).toEqual(["refused", "accountDoesNotExist"]);
    expect(fake.accounts).toBe(0);
    expect(fake.requests.find(({ path }) => path === "/new-account")!.payload).toEqual({ onlyReturnExisting: true });
  });
});

describe("when the authority says no", () => {
  it("sends a request once more after a number it did not know, and not a third time", async () => {
    fake.badNonces = 1;
    await authority.account(true);
    expect(fake.requests.filter(({ path }) => path === "/new-account")).toHaveLength(2);
    // The number that came with the refusal is the one used.
    expect(fake.requests.filter(({ path }) => path === "/new-nonce")).toHaveLength(1);
    fake.badNonces = 2;
    expect((await failure(authority.order(names))).type).toBe("badNonce");
    expect(fake.requests.filter(({ path }) => path === "/new-order")).toHaveLength(2);
  });

  it("says until when to wait: by seconds, by a date, and an hour if it does not say", async () => {
    vi.useFakeTimers({ now: new Date("2027-01-10T10:00:00Z"), toFake: ["Date"] });
    await authority.account(true);
    for (const [header, until] of [["120", "10:02:00"], ["Sun, 10 Jan 2027 14:20:00 GMT", "14:20:00"], ["soon", "11:00:00"], ["", "11:00:00"]] as const) {
      fake.busy = header ? { "retry-after": header } : {};
      const error = await failure(authority.order(names));
      expect([error.reason, error.until!.toISOString()]).toEqual(["wait", `2027-01-10T${until}.000Z`]);
    }
    fake.busy = { "retry-after": "9".repeat(30) };
    expect((await failure(authority.order(names))).until!.toISOString()).toBe("2027-02-09T10:00:00.000Z");
  });

  it("names the reason for a refused proof", async () => {
    await authority.account(true);
    const order = await authority.prove(await authority.order(names), "ada.example");
    expect(order.status).toBe("invalid");
    expect(order.proofs.find(({ name }) => name === "ada.example")).toMatchObject({ status: "invalid", problem: "No TXT record found at _acme-challenge.ada.example" });
  });

  it("lets a patient authority look again at the same proof", async () => {
    fake.patient = true;
    await authority.account(true);
    let order = await authority.prove(await authority.order(names), "ada.example");
    expect(order.proofs.find(({ name }) => name === "ada.example")).toMatchObject({ status: "processing", problem: expect.stringContaining("No TXT record") });
    expect(order.askAt).not.toBeNull();
    publish(order, "ada.example");
    order = await authority.prove(order, "ada.example");
    expect(order.proofs.find(({ name }) => name === "ada.example")).toMatchObject({ status: "valid", problem: "" });
  });

  it("names the reason for a refused request, and the order stays", async () => {
    await authority.account(true);
    const order = await provenOrder();
    const error = await failure(authority.finish(order, await certificateRequest(newKey(), ["ada.example"])));
    expect([error.reason, error.type, error.message]).toEqual(["refused", "badCSR", "The certificate authority refused: The names are not those of the order."]);
    expect((await authority.refresh(order)).status).toBe("ready");
    expect(log).toEqual([expect.stringContaining("badCSR")]);
  });

  it("says that it cannot be reached, and keeps the cause", async () => {
    const away = new Authority({ directory: fake.directory, key: account, log: (line) => log.push(line), fetch: async () => { throw new TypeError("fetch failed", { cause: new Error("the server's offline switch is on") }); } });
    const error = await failure(away.account(true));
    expect([error.reason, error.message]).toEqual(["unreachable", "The certificate authority cannot be reached."]);
    expect(log).toEqual(["The certificate authority cannot be reached: the server's offline switch is on"]);
  });
});

describe("what the authority answers is not believed", () => {
  const change = (path: string, edit: (body: Record<string, unknown>) => void) => {
    fake.tamper = async (at, answer) => {
      if (!at.startsWith(path)) return answer;
      const body = await answer.json() as Record<string, unknown>;
      edit(body);
      return new Response(JSON.stringify(body), { status: answer.status, headers: answer.headers });
    };
  };

  it.each(["https://elsewhere.example/new-order", "http://authority.example/new-order", "https://authority.example:8443/new-order", "https://ada@authority.example/new-order", "/new-order", "https://authority.example/new order"])("an address such as %s is not asked", async (address) => {
    change("/directory", (body) => { body.newOrder = address; });
    await authority.account(true);
    const asked = fake.requests.length;
    expect((await failure(authority.order(names))).reason).toBe("unexpected");
    expect(fake.requests).toHaveLength(asked);
  });

  it("an answer that leads elsewhere is not followed", async () => {
    fake.tamper = (path, answer) => (path === "/new-order" ? new Response(null, { status: 307, headers: { location: "https://elsewhere.example/" } }) : answer);
    await authority.account(true);
    expect((await failure(authority.order(names))).message).toBe("The certificate authority answered with 307.");
  });

  it("a long one is not read to its end", async () => {
    await authority.account(true);
    let sent = 0;
    const endless = () => new ReadableStream<Uint8Array>({ pull: (stream) => { sent++; stream.enqueue(Buffer.alloc(10_000, " ")); } });
    fake.tamper = (path, answer) => (path === "/new-order" ? new Response(endless(), { status: 201, headers: answer.headers }) : answer);
    expect((await failure(authority.order(names))).message).toContain("it is too long");
    expect(sent).toBeLessThan(20);
  });

  it.each([["no JSON", "<html>"], ["another shape", '{"status":"pending"}']])("an answer is refused that is %s", async (_, body) => {
    await authority.account(true);
    fake.tamper = (path, answer) => (path === "/new-order" ? new Response(body, { status: 201, headers: answer.headers }) : answer);
    expect((await failure(authority.order(names))).reason).toBe("unexpected");
  });

  it("no record is ever named that belongs to another name", async () => {
    await authority.account(true);
    change("/authorization/", (body) => { body.identifier = { type: "dns", value: "bank.example" }; });
    expect((await failure(authority.order(names))).message).toContain("the proof of another name");
    change("/new-order", (body) => { body.identifiers = ["ada.example", "bank.example"].map((value) => ({ type: "dns", value })); });
    expect((await failure(authority.order(names))).message).toContain("for other names");
  });

  it("its words are cut short and lose what cannot be seen", async () => {
    await authority.account(true);
    fake.tamper = (path, answer) => (path === "/new-order" ? Response.json({ type: "urn:ietf:params:acme:error:rejectedIdentifier", detail: `No.\n\u001b[31m\u202e${"a".repeat(5000)}` }, { status: 400, headers: answer.headers }) : answer);
    const { message } = await failure(authority.order(names));
    expect(message).toMatch(/^The certificate authority refused: No\. \[31ma+$/);
    expect(message.length).toBeLessThan(400);
    expect(log.join("").length).toBeLessThan(500);
  });

  it("a certificate for another key, for other names, or with something else beside it is not taken", async () => {
    await authority.account(true);
    const key = newKey(), order = await authority.finish(await provenOrder(), await certificateRequest(key, names));
    expect((await failure(authority.certificate(order, newKey()))).message).toContain("not the one that was asked for");
    const other = makeCertificate({ subject: "", key, names: ["ada.example"], from: new Date(), until: new Date(Date.now() + 1e9) }, { name: "Other", key: newKey() });
    for (const text of [other, "", `${pemOf(newKey())}${other}`]) {
      fake.tamper = (path, answer) => (path.startsWith("/certificate/") ? new Response(text, { headers: answer.headers }) : answer);
      expect((await failure(authority.certificate(order, key))).reason).toBe("unexpected");
    }
  });
});

describe("when a certificate is to be renewed", () => {
  const made = (serial?: string) => makeCertificate(
    { subject: "", key: newKey(), names, from: new Date(Date.now() - 1000), until: new Date(Date.now() + 1e10), ...(serial && { serial: Buffer.from(serial, "hex") }) }, { name: "Fake Authority", key: newKey() });

  it("is said by the authority, which is asked by the certificate's key and number", async () => {
    fake.renewalWindow = { start: "2027-02-01T04:00:00Z", end: "2027-02-03T04:00:00Z" };
    const pem = made("8765432100");
    expect(await authority.renewal(pem)).toEqual({ from: new Date("2027-02-01T04:00:00Z") });
    const [, keyPart, serialPart] = /^\/renewal\/([\w-]+)\.([\w-]+)$/.exec(fake.requests.at(-1)!.path)!;
    // The zero that keeps the number positive belongs to it.
    expect(Buffer.from(serialPart!, "base64url").toString("hex")).toBe("008765432100");
    const shown = execFileSync("openssl", ["x509", "-noout", "-text"], { input: pem, encoding: "utf8" });
    expect(shown.replaceAll(":", "").toLowerCase()).toContain(Buffer.from(keyPart!, "base64url").toString("hex"));
  });

  it("can be read whatever its number begins with", () => {
    for (const [serial, shown] of [["0012345678", "12345678"], ["0087654321", "87654321"], ["0000000001", "01"], ["8765432100", "8765432100"]]) expect(new X509Certificate(made(serial)).serialNumber, serial).toBe(shown);
  });

  it("is left to the caller when the authority says nothing that can be used", async () => {
    expect(await authority.renewal(made())).toBeNull();
    for (const renewalWindow of [{ start: "2027-02-03T04:00:00Z", end: "2027-02-01T04:00:00Z" }, { start: "soon", end: "later" }]) {
      fake.renewalWindow = renewalWindow;
      expect(await authority.renewal(made())).toBeNull();
    }
    expect(await authority.renewal("no certificate")).toBeNull();
    fake.busy = {};
    expect(await authority.renewal(made())).toBeNull();
  });

  it("is not asked for one that has ended", async () => {
    const pem = made();
    vi.useFakeTimers({ now: Date.now() + 2e10, toFake: ["Date"] });
    expect(await authority.renewal(pem)).toBeNull();
    expect(fake.requests.some(({ path }) => path.startsWith("/renewal/"))).toBe(false);
  });
});

describe("the request for a certificate", () => {
  it("holds the names and is signed by the key", async () => {
    const key = newKey(), request = readRequest(await certificateRequest(key, names));
    expect(request.names).toEqual(names);
    expect(request.key.export({ type: "spki", format: "pem" })).toBe(new X509Certificate(makeCertificate({ subject: "", key, names, from: new Date(), until: new Date() }, { name: "x", key })).publicKey.export({ type: "spki", format: "pem" }));
  });

  it.each(["ada.example,DNS:bank.example", "Ada.example", "ada", "a.*.example", "-a.example", "ada.example\n", ""])("is not made for %j", async (name) => {
    await expect(certificateRequest(newKey(), [name])).rejects.toThrow("cannot be asked for");
    await expect(authority.order([name])).rejects.toThrow("cannot be asked for");
  });
});

describe("a private key", () => {
  it("stands in no argument, setting, file, message or line of the log", async () => {
    const folder = mkdtempSync(join(tmpdir(), "nh-openssl-")), real = execFileSync("sh", ["-c", "command -v openssl"], { encoding: "utf8" }).trim();
    try {
      // Stands in for the program, writes down what others on the machine could see of it and of what started it, and runs the real one.
      writeFileSync(join(folder, "openssl"), `#!/bin/sh\n{ printf '%s\\n' "$@"; env; ps -o args= -p "$PPID"; } >> '${folder}/seen'\nexec '${real}' "$@"\n`);
      chmodSync(join(folder, "openssl"), 0o755);
      vi.stubEnv("PATH", `${folder}:${process.env.PATH}`);
      vi.stubEnv("TMPDIR", folder);
      await authority.account(true);
      const key = newKey(), request = await certificateRequest(key, names);
      const order = await authority.finish(await provenOrder(), request);
      fake.busy = {};
      const errors = [await failure(authority.certificate(order, key)), await failure(runOpenssl(["pkey", "-in", "/dev/stdin", "-nonsense"], pemOf(key))), await failure(runOpenssl(["x509", "-in", "/dev/stdin"], pemOf(key)))];
      expect(existsSync(join(folder, "seen"))).toBe(true);
      const seen = [readFileSync(join(folder, "seen"), "utf8"), ...log, ...errors.map((error) => `${error.message} ${error.stack}`), JSON.stringify([order, fake.requests])].join("\n");
      expect(seen.includes("cat | openssl")).toBe(true);
      // Compared without `toContain`, which would print all of it.
      const secrets = { pem: heartOf(key), "pem of the account": heartOf(account), title: "BEGIN PRIVATE KEY", number: key.export({ format: "jwk" }).d!, "number of the account": account.export({ format: "jwk" }).d! };
      expect(Object.entries(secrets).filter(([, secret]) => seen.includes(secret)).map(([name]) => name)).toEqual([]);
      expect(readdirSync(folder).toSorted()).toEqual(["openssl", "seen"]);
    } finally { rmSync(folder, { recursive: true, force: true }); }
  });
});

describe("the program openssl", () => {
  it("says what went wrong", async () => {
    await expect(runOpenssl(["x509", "-in", "/dev/stdin"], "nothing")).rejects.toThrow(/^openssl x509 failed: .+/);
    vi.stubEnv("PATH", "/nowhere");
    await expect(runOpenssl(["version"], "")).rejects.toThrow(/^openssl version failed: .+/);
  });
  it("is started again when it could not open its input, three times at most, and not for another reason", async () => {
    const folder = mkdtempSync(join(tmpdir(), "nh-openssl-")), runs = () => readFileSync(join(folder, "runs"), "utf8").length;
    const standIn = (fails: number, words: string) => {
      writeFileSync(join(folder, "runs"), "");
      writeFileSync(join(folder, "openssl"), `#!/bin/sh\nprintf x >> '${folder}/runs'\n[ "$(wc -c < '${folder}/runs')" -gt ${fails} ] && exec cat\necho '${words}' >&2\nexit 1\n`);
      chmodSync(join(folder, "openssl"), 0o755);
    };
    try {
      vi.stubEnv("PATH", `${folder}:${process.env.PATH}`);
      const closed = "Could not open file or uri for loading private key from /dev/stdin: Bad file descriptor";
      standIn(2, closed);
      expect((await runOpenssl(["req"], "the key")).toString()).toBe("the key");
      expect(runs()).toBe(3);
      standIn(9, closed);
      await expect(runOpenssl(["req"], "the key")).rejects.toThrow("Bad file descriptor");
      expect(runs()).toBe(3);
      standIn(9, "Could not read private key from /dev/stdin");
      await expect(runOpenssl(["req"], "the key")).rejects.toThrow("Could not read");
      expect(runs()).toBe(1);
    } finally { rmSync(folder, { recursive: true, force: true }); }
  });
  it("may end without reading everything, and may not write without end", async () => {
    expect((await runOpenssl(["version"], Buffer.alloc(5_000_000))).toString()).toMatch(/SSL/);
    await expect(runOpenssl(["enc", "-base64"], Buffer.alloc(5_000_000))).rejects.toThrow("it wrote too much");
  });
});
