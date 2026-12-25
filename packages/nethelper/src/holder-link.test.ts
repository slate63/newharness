import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { meetHelper, openHolderLink } from "./holder-link.ts";
const dir = mkdtempSync(join(tmpdir(), "nh-link-"));
it("tries again after 1, 2, 4, 8, 16, 30 and 30 seconds, and only while a holder is there", async () => {
  const waited: number[] = []; let dials = 0; const lines: string[] = [];
  const link = openHolderLink({ address: "http://nas.lan:8080", socket: join(dir, "a.sock"), log: (l) => lines.push(l), dial: async (t) => { dials++; expect(t).toMatchObject({ host: "nas.lan", port: 8080, purpose: "server" }); throw new Error("nobody is there"); },
    wait: async (ms) => { waited.push(ms / 1000); if (waited.length > 7) await new Promise(() => {}); } });
  await new Promise((r) => setTimeout(r, 100)); expect(dials).toBe(0);
  void meetHelper(join(dir, "a.sock")); await expect.poll(() => waited).toEqual([1, 2, 4, 8, 16, 30, 30, 30]); expect(lines.length).toBe(1); void link;
});
it("passes frames both ways as they are, large ones too, and the last ones before an end", async () => {
  const http = createServer(); const sockets = new WebSocketServer({ server: http, maxPayload: 1_100_000 }); const headers: unknown[] = [];
  sockets.on("connection", (s, q) => { headers.push([q.url, q.headers.origin]); s.on("message", (d: Buffer, binary) => { s.send(d, { binary }); if (!binary && d.toString() === "bye") s.close(); }); });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r)); const { port } = http.address() as { port: number };
  let released: (() => void) | undefined;
  const link = openHolderLink({ address: `http://127.0.0.1:${port}`, socket: join(dir, "b.sock"), dial: ({ host, port: p }) => new Promise((r) => { const s = connect(p, host, () => r(s)); }), wait: () => new Promise((r) => { released = r; }) });
  let wire = await meetHelper(join(dir, "b.sock"));
  const large = Buffer.alloc(1_048_592, 7); wire.send("hello"); wire.send(large); for (let i = 0; i < 50; i++) wire.send(large); wire.send("bye");
  expect(await wire.next()).toBe("hello"); for (let i = 0; i < 51; i++) expect(large.equals(await wire.next() as Buffer)).toBe(true); expect(await wire.next()).toBe("bye"); await expect(wire.next()).rejects.toThrow();
  const again = meetHelper(join(dir, "b.sock")); await expect.poll(() => released).toBeTruthy(); released?.(); wire = await again; wire.send("x"); expect(await wire.next()).toBe("x"); expect(headers).toEqual([["/api/holder", undefined], ["/api/holder", undefined]]);
  const closing = link.close(); wire.send("bye"); wire.close(); await closing; sockets.close(); http.close();
});
