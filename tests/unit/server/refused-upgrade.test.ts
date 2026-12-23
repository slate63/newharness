import { request } from "node:http";
import { expect, it } from "vitest";
import { startTestServer } from "../../fixtures/server.ts";

it("a refused connection says that it closes, so that the next request is not sent on it and lost", async () => {
  const server = await startTestServer();
  try {
    const ask = (upgrade: boolean) => new Promise<{ status: number | undefined; connection: string | undefined }>((resolve, reject) => {
      const sent = request({ host: "127.0.0.1", port: server.port, path: upgrade ? "/api/protocol" : "/health", headers: { host: `localhost:${server.port}`, ...(upgrade ? { connection: "Upgrade", upgrade: "websocket" } : {}) } }, (answer) => {
        answer.resume();
        answer.on("end", () => resolve({ status: answer.statusCode, connection: answer.headers.connection }));
      });
      sent.on("error", reject);
      sent.end();
    });
    const lost: string[] = [];
    for (let turn = 0; turn < 300; turn++) {
      const refused = await ask(true);
      expect(refused.status).toBe(401);
      if (turn === 0) expect.soft(refused.connection).toBe("close");
      await ask(false).then(({ status }) => { if (status !== 200) lost.push(String(status)); }, (error: Error) => { lost.push(error.message); });
    }
    expect(lost).toEqual([]);
  } finally { await server.stop(); }
});
