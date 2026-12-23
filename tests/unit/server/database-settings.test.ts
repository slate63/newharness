import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readConfig } from "../../../apps/server/src/config.ts";
import { type ConnectionRecord, privateStream } from "../../../packages/nethelper/src/index.ts";
import { createDatabaseServer } from "../../../packages/nethelper/src/database.ts";

const settings = (env: Record<string, string>) => { const read = readConfig(env); if (!read.ok) throw new Error(read.reason); return read.config; };

describe("NH_DATABASE", () => {
  it("runs PostgreSQL inside unless told otherwise, and tells the helper nothing", () => {
    const config = settings({});
    expect(config.postgres).toMatchObject({ folder: "/database" });
    expect(config.core.database).toMatchObject({ kind: "server", external: false, tls: null });
    expect(config.helper.database).toBeUndefined();
  });
  it("uses an external server, encrypted and checked by default, and gives the helper only its address", () => {
    const config = settings({ NH_DATABASE: "external", NH_DATABASE_HOST: "db.lan", NH_DATABASE_PASSWORD: "hunter2" });
    expect(config.postgres).toBeNull();
    expect(config.core.database).toMatchObject({ external: true, name: "newharness", user: "newharness", password: "hunter2", tls: { host: "db.lan", verify: true } });
    expect(config.helper.database).toEqual({ host: "db.lan", port: 5432 });
    expect(JSON.stringify(config.helper)).not.toContain("hunter2");
  });
  it("reads the password and the authority from files", () => {
    const dir = mkdtempSync(join(tmpdir(), "nh-set-"));
    writeFileSync(join(dir, "password"), "from a file\n");
    writeFileSync(join(dir, "ca"), "CERT");
    expect(settings({ NH_DATABASE: "external", NH_DATABASE_HOST: "h", NH_DATABASE_PASSWORD_FILE: join(dir, "password"), NH_DATABASE_CA_FILE: join(dir, "ca") }).core.database).toMatchObject({ password: "from a file", tls: { ca: "CERT" } });
    expect(readConfig({ NH_DATABASE: "external", NH_DATABASE_HOST: "h", NH_DATABASE_PASSWORD_FILE: join(dir, "none") })).toMatchObject({ ok: false });
  });
  it.each([
    [{ NH_DATABASE: "mysql" }, /internal or external/], [{ NH_DATABASE: "external" }, /NH_DATABASE_HOST/], [{ NH_DATABASE_HOST: "h" }, /NH_DATABASE=external/],
    [{ NH_DATABASE: "external", NH_DATABASE_HOST: "postgres://u:p@h/db" }, /only a name or address/], [{ NH_DATABASE: "external", NH_DATABASE_HOST: "h", NH_DATABASE_PORT: "x" }, /port number/],
    [{ NH_DATABASE: "external", NH_DATABASE_HOST: "h", NH_DATABASE_TLS: "yes" }, /on, unverified or off/],
  ])("refuses %j", (env, reason) => { expect(readConfig(env as unknown as Record<string, string>)).toMatchObject({ ok: false, reason: expect.stringMatching(reason) }); });
});

it("the helper's database socket leads to that address only, and is logged", async () => {
  const target = createServer((socket) => { socket.on("data", (data) => { socket.end(`got ${data.toString()}`); }); });
  await new Promise<void>((done) => { target.listen(0, "127.0.0.1", done); });
  const { port } = target.address() as { port: number };
  const entries: ConnectionRecord[] = [];
  const lines: string[] = [];
  const serve = async (to: { host: string; port: number }) => {
    const path = join(mkdtempSync(join(tmpdir(), "nh-db-")), "s");
    const server = createDatabaseServer(to, (entry) => entries.push(entry), (line) => lines.push(line));
    await new Promise<void>((done) => { server.listen(path, done); });
    return { path, server };
  };
  const ask = (path: string) => new Promise<string>((done) => {
    let text = "";
    // Whatever address the client library asks for, it gets the socket.
    const socket = privateStream(path).connect(5432, "elsewhere.example");
    socket.on("data", (data) => { text += data.toString(); }).on("close", () => done(text)).on("error", () => undefined);
    socket.write("hello");
  });
  const good = await serve({ host: "127.0.0.1", port });
  expect(await ask(good.path)).toBe("got hello");
  await expect.poll(() => entries.at(-1)).toMatchObject({ purpose: "database", user: "server", allowed: true, bytesUp: 5 });
  target.close();
  const bad = await serve({ host: "127.0.0.1", port });
  expect(await ask(bad.path)).toBe("");
  expect(entries.at(-1)).toMatchObject({ allowed: false });
  expect(lines.join()).toMatch(/cannot be reached: .*ECONNREFUSED/);
  good.server.close();
  bad.server.close();
});
