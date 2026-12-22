import { createServer, type Server } from "node:net";
import { connectFirst, type ConnectionRecord, resolveAll } from "./egress.ts";

/** How long an answer may take before the server is checked, and how long that check may take. */
const answerWait = 5000;

/**
 * The way to the external database: a socket that leads to one address and nowhere else. The address is in the server's own
 * settings, not in what the core asks for, because the core keeps those settings and the network policy in that database.
 */
export function createDatabaseServer(target: { host: string; port: number }, record: (entry: ConnectionRecord) => void, log: (line: string) => void): Server {
  // Only a change is noted: while the database is away, it is tried every second.
  let problem = "";
  let brief = false;
  return createServer((client) => {
    client.on("error", () => client.destroy());
    client.pause();
    const note = (allowed: boolean, reason: string, bytesUp = 0, bytesDown = 0) =>
      record({ at: new Date().toISOString(), user: "server", purpose: "database", ...target, allowed, reason, bytesUp, bytesDown });
    void resolveAll(target.host).then((addresses) => connectFirst(addresses, target.port)).then((upstream) => {
      if (problem) log(`The database at ${target.host}:${target.port} is back.`);
      problem = "";
      upstream.setNoDelay(true);
      // A connection that died without a word is noticed within a minute or two.
      upstream.setKeepAlive(true, 30_000);
      upstream.on("error", () => client.destroy());
      const since = Date.now();
      let silent: NodeJS.Timeout | undefined;
      upstream.once("close", () => {
        clearTimeout(silent);
        client.end();
        // A server that takes connections and ends them at once, as while it repairs itself, is noted the first time only.
        const wasBrief = Date.now() - since < 5000;
        if (!wasBrief || !brief) note(true, "", upstream.bytesWritten, upstream.bytesRead);
        brief = wasBrief;
      });
      // The core waits for each answer. When none comes, a second connection tells a slow statement from a server that is gone.
      const listen = () => {
        silent ??= setTimeout(() => {
          void connectFirst([upstream.remoteAddress ?? target.host], target.port, answerWait).then((probe) => { probe.on("error", () => {}); probe.destroy(); if (silent) { silent = undefined; listen(); } }, () => { if (silent) upstream.destroy(); });
        }, answerWait);
      };
      client.on("data", listen);
      upstream.on("data", () => { clearTimeout(silent); silent = undefined; });
      client.once("close", () => upstream.destroy());
      if (client.destroyed) { upstream.destroy(); return; }
      client.pipe(upstream);
      upstream.pipe(client);
    }, (error: Error & { code?: string }) => {
      const reason = error.message || error.code || "connection failed";
      client.destroy();
      if (reason === problem) return;
      problem = reason;
      log(`The database at ${target.host}:${target.port} cannot be reached: ${reason}`);
      note(false, reason);
    });
  });
}
