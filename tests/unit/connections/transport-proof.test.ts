import { expect, it } from "vitest";
import { RunnerTransport } from "../../../packages/core/src/connectors/runner-transport.ts";

// Temporary: what a runner that keeps to no rule can do with the lines of a program.
function road(chunks: (string | Buffer | Error)[]) {
  const said: string[] = [];
  const stream = (from: (string | Buffer | Error)[]) => ({ number: 1, write: async () => undefined, end: (problem?: string) => { said.push(problem ?? "end"); }, read: async function* () { for (const each of from) { if (each instanceof Error) throw each; yield Buffer.from(each); } } });
  const errors: string[] = [], messages: unknown[] = [], log: string[] = [];
  const transport = new RunnerTransport({ input: stream([]), output: stream(chunks), errors: stream(["a\nlong ", "line\nrest"]), stop: async () => { said.push("stop"); } } as never, (line) => log.push(line));
  transport.onerror = (error) => errors.push(error.message);
  transport.onmessage = (message) => messages.push(message);
  const closed = new Promise<void>((resolve) => { transport.onclose = resolve; });
  return { transport, said, errors, messages, log, closed };
}
const line = (bytes: number) => `${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { t: "x".repeat(bytes) } })}\n`;
const inPieces = (text: string) => Array.from({ length: Math.ceil(text.length / 65_536) }, (_, i) => text.slice(i * 65_536, (i + 1) * 65_536));
it("takes a line of 31 MB in pieces, and ends at one of 33 MB", async () => {
  const good = road(inPieces(line(31 * 1024 * 1024))); await good.transport.start(); await good.closed;
  expect(good.messages).toHaveLength(1); expect(good.errors).toEqual([]); expect(good.transport.lost).toBe(false);
  const bad = road([...inPieces(line(33 * 1024 * 1024)), line(1)]); await bad.transport.start(); await bad.closed;
  expect(bad.messages).toEqual([]); expect(bad.errors).toEqual(["The MCP server sent a message that is too long."]); expect(bad.said).toEqual(["Not needed any more.", "stop"]);
}, 60_000);
it("does not repeat what is no message, goes on after it, and knows a lost connection from an end", async () => {
  const r = road(["{\"a\":\"private\"}\nnot json\n\n", line(1), new Error("lost")]); await r.transport.start(); await r.closed;
  expect(r.errors.join()).not.toMatch(/private|not json/); expect(r.messages).toHaveLength(1); expect(r.transport.lost).toBe(true); expect(r.log).toEqual(["a", "long line", "rest"]);
});
