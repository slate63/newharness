import { mkdtempSync, readdirSync, rmSync, truncateSync, writeFileSync, appendFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { createServer, type IncomingMessage, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { entriesOf, writeArchive } from "../../../packages/core/src/archive/archive.ts";
import { archivesOf } from "../../../packages/core/src/archive/places.ts";
import { walk } from "../../../packages/core/src/archive/walk.ts";
import { sendDownload, type TicketContent, Tickets } from "../../../packages/core/src/server/tickets.ts";
import type { TestClient } from "../../fixtures/client.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

const openFiles = () => readdirSync(process.platform === "linux" ? "/proc/self/fd" : "/dev/fd").length;
const never = new AbortController().signal;
const zip = { name: "a.zip", mediaType: "application/zip" };

describe("downloads", () => {
  let server: TestServer, ada: TestClient, userId: string, folder: string;
  beforeAll(async () => {
    server = await startTestServer();
    ada = await server.administrator();
    userId = (await ada.call("server.info", {})).user.id;
    folder = mkdtempSync(join(tmpdir(), "nh-download-"));
  });
  afterAll(async () => { ada.close(); await server.stop(); rmSync(folder, { recursive: true, force: true }); });

  const issue = (content: TicketContent) => server.core.services.tickets.issue(userId, content).ticket;
  /** The answer as soon as it begins, so that a test can leave it or read it slowly. */
  const begin = (ticket: string) => new Promise<IncomingMessage>((resolve, reject) => {
    request({ host: "127.0.0.1", port: server.port, path: `/api/download/${ticket}`, agent: false, headers: { host: ada.host, origin: ada.origin, cookie: ada.cookie } }, resolve).on("error", reject).end();
  });
  /** A file as it is when it is opened. */
  const fileAt = (path: string): TicketContent["open"] => async () => { const file = await open(path); return { body: file.createReadStream(), bytes: (await file.stat()).size }; };

  it("sends a file with the length it had when it was opened", async () => {
    const path = join(folder, "grows");
    writeFileSync(path, "1234");
    const done = vi.fn();
    const ticket = issue({ name: "grows", mediaType: "application/octet-stream", done, open: async () => {
      const { body, bytes } = await fileAt(path)() as { body: Readable; bytes: number };
      appendFileSync(path, "never sent");
      return { body, bytes };
    } });
    appendFileSync(path, "5678");
    const answer = await begin(ticket);
    expect(answer.headers["content-length"]).toBe("8");
    expect(String(await buffer(answer))).toBe("12345678");
    await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1));
    writeFileSync(path, "");
    const empty = await begin(issue({ name: "empty", mediaType: "application/octet-stream", open: fileAt(path) }));
    expect(empty.headers["content-length"]).toBe("0");
    expect(await buffer(empty)).toHaveLength(0);
  });

  it("is done before the browser learns that it has everything, so that the next one can follow at once", async () => {
    const done = vi.fn();
    let before = -1;
    const answering = createServer((_asked, response) => {
      const end = response.end.bind(response);
      response.end = ((...how: []) => { before = done.mock.calls.length; return end(...how); }) as typeof response.end;
      void sendDownload({ ...zip, open: () => Readable.from([Buffer.from("all")]), done }, response);
    });
    await new Promise<void>((ready) => { answering.listen(0, "127.0.0.1", ready); });
    try {
      const answer = await fetch(`http://127.0.0.1:${(answering.address() as AddressInfo).port}/`);
      expect(await answer.text()).toBe("all");
      expect(before).toBe(1);
      expect(done).toHaveBeenCalledTimes(1);
    } finally { answering.close(); }
  });

  it("breaks off when a file became shorter while it was sent, so that half of it does not pass for all", async () => {
    const path = join(folder, "shrinks");
    writeFileSync(path, Buffer.alloc(20_000_000, "x"));
    const done = vi.fn();
    const before = openFiles();
    const answer = await begin(issue({ name: "shrinks", mediaType: "application/octet-stream", open: fileAt(path), done }));
    truncateSync(path, 1000);
    expect(answer.headers["content-length"]).toBe("20000000");
    await expect(buffer(answer)).rejects.toThrow();
    await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1));
    await expect.poll(openFiles, { timeout: 1000 }).toBeLessThanOrEqual(before);
  });

  it("closes every file and writes nothing in the log when the browser cancels", async () => {
    for (let i = 0; i < 30; i++) writeFileSync(join(folder, `random-${i}`), crypto.getRandomValues(Buffer.alloc(65_536)));
    writeFileSync(join(folder, "much"), Buffer.concat(Array.from({ length: 300 }, () => crypto.getRandomValues(Buffer.alloc(65_536)))));
    const before = openFiles();
    const lines = server.log.length;
    const done = vi.fn();
    const answer = await begin(issue({ ...zip, open: () => writeArchive(entriesOf(walk(folder), ""), never), done }));
    expect(answer.headers["content-length"]).toBeUndefined();
    let got = 0;
    for await (const chunk of answer) if ((got += (chunk as Buffer).length) > 1_000_000) break;
    await expect.poll(openFiles, { timeout: 1000 }).toBeLessThanOrEqual(before);
    await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1));
    expect(server.log.slice(lines)).toEqual([]);
  });

  it("still says in the log what went wrong in the server itself", async () => {
    const done = vi.fn();
    async function* failing() { yield Buffer.alloc(10); throw new Error("The disk is gone."); }
    await expect(begin(issue({ ...zip, open: () => Readable.from(failing()), done })).then(buffer)).rejects.toThrow();
    await vi.waitFor(() => expect(server.log.join("\n")).toContain("The disk is gone."));
    const refused = await begin(issue({ ...zip, open: () => { throw new Error("It cannot be opened."); }, done }));
    expect(refused.statusCode).toBe(500);
    expect(server.log.join("\n")).toContain("It cannot be opened.");
    expect(done).toHaveBeenCalledTimes(2);
  });

  it("packs a third archive once one of the first two has ended", async () => {
    const { places } = archivesOf(server.core.services);
    const mine = places.take(userId);
    places.take("bob");
    expect(() => places.take("eve")).toThrow("The server is packing two downloads for other people. Try again in a few minutes.");
    await buffer(await begin(issue({ ...zip, open: () => "PK", done: mine.free })));
    await vi.waitFor(() => places.take("eve"));
  });
});

describe("a ticket that nobody opens", () => {
  afterEach(() => { vi.useRealTimers(); });
  it("gives its place back after a minute, and one that was opened does not do so twice", () => {
    vi.useFakeTimers();
    const tickets = new Tickets();
    const done = vi.fn(), taken = vi.fn();
    const { ticket } = tickets.issue("ada", { ...zip, open: () => "", done });
    const other = tickets.issue("ada", { ...zip, open: () => "", done: taken });
    expect(tickets.take(other.ticket, "bob")).toBeUndefined();
    expect(tickets.take(other.ticket, "ada")).toBeDefined();
    vi.advanceTimersByTime(59_000);
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_001);
    expect(done).toHaveBeenCalledTimes(1);
    expect(tickets.take(ticket, "ada")).toBeUndefined();
    // Whoever opened it says when it has ended.
    expect(taken).not.toHaveBeenCalled();
  });
});

it("lets a slow browser take a large file that comes in one piece, and counts its length in bytes", async () => {
  const large = Buffer.alloc(30_000_000, "x");
  const server = createServer((asked, response) => {
    const body = asked.url === "/words" ? { body: Readable.from(["é", "é", "é"]), bytes: 4 } : large;
    void sendDownload({ ...zip, open: () => body }, response, 400).catch(() => {});
  });
  await new Promise<void>((ready) => { server.listen(0, "127.0.0.1", ready); });
  const get = (path: string) => new Promise<IncomingMessage>((resolve, reject) => { request({ host: "127.0.0.1", port: (server.address() as AddressInfo).port, path, agent: false }, resolve).on("error", reject).end(); });
  try {
    let got = 0;
    let rested = 0;
    // Takes about a second, and never pauses for as long as the limit.
    for await (const chunk of await get("/large")) {
      got += (chunk as Buffer).length;
      if (got > (rested + 1) * 1_500_000) { rested++; await new Promise((next) => setTimeout(next, 50)); }
    }
    expect(got).toBe(large.length);
    expect(String(await buffer(await get("/words")))).toBe("éé");
  } finally { server.close(); }
});

it("ends a download that takes nothing for too long, and not one that is only slow", async () => {
  let given = 0;
  const done = vi.fn();
  async function* endless() { for (;;) { given++; yield Buffer.alloc(100_000); } }
  const slowly = async function* () { for (let i = 0; i < 6; i++) { await new Promise((next) => setTimeout(next, 100)); yield Buffer.from("x"); } };
  const results: unknown[] = [];
  const server = createServer((asked, response) => {
    void sendDownload({ ...zip, open: () => Readable.from(asked.url === "/slow" ? slowly() : endless()), done }, response, 300).then(() => results.push("sent"), (error) => results.push(error));
  });
  await new Promise<void>((ready) => { server.listen(0, "127.0.0.1", ready); });
  const get = (path: string) => new Promise<IncomingMessage>((resolve, reject) => { request({ host: "127.0.0.1", port: (server.address() as AddressInfo).port, path, agent: false }, resolve).on("error", reject).end(); });
  try {
    expect(String(await buffer(await get("/slow")))).toBe("xxxxxx");
    const stuck = await get("/stuck");
    stuck.on("error", () => {});
    await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(2), { timeout: 3000 });
    const then = given;
    await new Promise((later) => setTimeout(later, 100));
    expect(given).toBe(then);
    stuck.destroy();
    // Neither is a fault of the server.
    expect(results).toEqual(["sent", "sent"]);
  } finally { server.close(); }
});
