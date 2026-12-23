import { describe, expect, it } from "vitest";
import { limited } from "./answer-size.ts";

const encode = (text: string) => new TextEncoder().encode(text);
const answer = (parts: string[], type: string, status = 200) => new Response(new ReadableStream({ start(controller) { for (const part of parts) controller.enqueue(encode(part)); controller.close(); } }), { status, headers: { "content-type": type } });
/** What arrives of an answer when 10 bytes are the most, and how often it was cut off. */
async function read(parts: string[], type: string) {
  let cut = 0;
  const response = limited(answer(parts, type), () => cut++, 10);
  return { text: await response.text().catch((error: Error) => error.message), cut };
}

describe("the size of an answer", () => {
  it("is counted as a whole", async () => {
    expect(await read(["12345", "67890"], "application/json")).toEqual({ text: "1234567890", cut: 0 });
    expect(await read(["12345", "678901"], "application/json")).toEqual({ text: "The answer was too large.", cut: 1 });
    expect(await read(["123\n\n", "678901"], "application/json")).toMatchObject({ cut: 1 });
  });

  it("is counted anew for each event of a stream, however its lines end and wherever it is cut", async () => {
    for (const end of ["\n\n", "\r\n\r\n", "\r\r"]) {
      const most = `12345${end}`;
      expect(await read(Array.from({ length: 5 }, () => most), "text/event-stream; charset=utf-8")).toEqual({ text: most.repeat(5), cut: 0 });
      expect(await read([...most.repeat(5)], "text/event-stream")).toEqual({ text: most.repeat(5), cut: 0 });
      expect(await read([most.repeat(5)], "text/event-stream")).toEqual({ text: most.repeat(5), cut: 0 });
    }
    expect(await read(["12\n45\n78\n01"], "text/event-stream")).toMatchObject({ cut: 1 });
    expect(await read(["12\r\n45\r\n89\r\n"], "text/event-stream")).toMatchObject({ cut: 1 });
  });

  it("ends a stream that is cut off with an answer, so that nobody asks for the same again", async () => {
    const { text } = await read(["ok\n\n", "data: 78901234"], "text/event-stream");
    expect(text).toMatch(/^ok\n\n[^]*\n\ndata: \{"jsonrpc":"2.0","id":"[^"]+","error":\{"code":-32000,"message":"The answer was too large\."\}\}\n\n$/);
  });

  it("keeps the status and the headers, also of an answer without a body", async () => {
    const refused = limited(new Response("no", { status: 401, headers: { "www-authenticate": "Bearer" } }), () => undefined);
    expect([refused.status, refused.headers.get("www-authenticate"), await refused.text()]).toEqual([401, "Bearer", "no"]);
    expect(limited(new Response(null, { status: 204 }), () => undefined).status).toBe(204);
  });
});
