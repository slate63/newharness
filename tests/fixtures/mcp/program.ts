/** Stands in for a program that is an MCP server, for tests that start none. */
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";

/** It has one tool, `query`, and keeps the calls it gets. */
export function answeringProgram(calls: string[]): ChildProcess {
  const [stdin, stdout] = [new PassThrough(), new PassThrough()];
  const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr: new PassThrough(), kill: () => true, exitCode: null, signalCode: null });
  stdin.on("end", () => child.emit("close"));
  createInterface({ input: stdin }).on("line", (line) => {
    const { id, method, params } = JSON.parse(line) as { id?: number; method: string; params?: { protocolVersion?: string } };
    if (id === undefined) return;
    if (method === "tools/call") calls.push(line);
    const results: Record<string, unknown> = {
      initialize: { protocolVersion: params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "db", version: "1" } },
      "tools/list": { tools: [{ name: "query", inputSchema: { type: "object" } }] }, "tools/call": { content: [{ type: "text", text: "Said by the program." }] },
    };
    stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, ...(results[method] ? { result: results[method] } : { error: { code: -32601, message: "Method not found" } }) })}\n`);
  });
  return child as unknown as ChildProcess;
}
