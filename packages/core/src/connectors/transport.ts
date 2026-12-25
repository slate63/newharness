import type { ChildProcess } from "node:child_process";
import { deserializeMessage, type JSONRPCMessage, type Transport } from "@modelcontextprotocol/client";
import { endProgram } from "../workspace/programs.ts";

const longestLine = 32 * 1024 * 1024;

/** Speaks the protocol with a program that is already running in the sandbox, one JSON message per line. */
export class ProgramTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  readonly #child: ChildProcess;
  #rest = "";
  #closed = false;

  constructor(child: ChildProcess, log: (line: string) => void) {
    this.#child = child;
    child.stderr?.setEncoding("utf8").on("data", (text: string) => text.split("\n").filter(Boolean).forEach(log));
    child.stdin?.on("error", () => { /* reported by close */ });
  }
  async start(): Promise<void> {
    this.#child.stdout?.setEncoding("utf8").on("data", (text: string) => {
      const lines = (this.#rest + text).split("\n");
      this.#rest = lines.pop() ?? "";
      if (this.#rest.length > longestLine) { this.onerror?.(new Error("The MCP server sent a message that is too long.")); void this.close(); return; }
      for (const line of lines) {
        if (!line.trim()) continue;
        try { this.onmessage?.(deserializeMessage(line)); } catch { this.onerror?.(new Error(`The MCP server wrote something that is not a message: ${line.slice(0, 200)}`)); }
      }
    });
    this.#child.once("close", () => this.#ended());
    this.#child.once("error", (error) => { this.onerror?.(error); this.#ended(); });
    if (this.#child.exitCode !== null || this.#child.signalCode !== null) this.#ended();
  }
  #ended(): void { if (!this.#closed) { this.#closed = true; this.onclose?.(); } }
  async send(message: JSONRPCMessage): Promise<void> {
    if (this.#closed || !this.#child.stdin?.writable) throw new Error("The MCP server's program has stopped.");
    this.#child.stdin.write(`${JSON.stringify(message)}\n`);
  }
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#child.stdin?.end();
    const force = setTimeout(() => endProgram(this.#child), 1500);
    await new Promise<void>((resolve) => { if (this.#child.exitCode !== null || this.#child.signalCode !== null) resolve(); else this.#child.once("close", () => resolve()); });
    clearTimeout(force);
    this.#ended();
  }
}
