import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { fetchPinned } from "./fetch-runtime.ts";

it("keeps only the file it should be, and tries again when a connection breaks", async () => {
  const file = Buffer.from("a runtime");
  const sha256 = createHash("sha256").update(file).digest("hex");
  let asked = 0;
  const server = createServer((request, response) => {
    asked++;
    if (request.url === "/breaks" && asked === 1) request.socket.destroy();
    else { response.statusCode = request.url === "/gone" ? 404 : 200; response.end(file); }
  });
  await new Promise<void>((done) => { server.listen(0, "127.0.0.1", done); });
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    expect(await fetchPinned({ url: `${at}/breaks`, sha256 })).toEqual(file);
    expect(asked).toBe(2);
    await expect(fetchPinned({ url: `${at}/changed`, sha256: sha256.replace(/^./, (first) => (first === "0" ? "1" : "0")) })).rejects.toThrow("is not the file it should be");
    expect(asked).toBe(3);
    await expect(fetchPinned({ url: `${at}/gone`, sha256 })).rejects.toThrow("it answers 404");
    expect(asked).toBe(6);
  } finally { server.close(); }
});
