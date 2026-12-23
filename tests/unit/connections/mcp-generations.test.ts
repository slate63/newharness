import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterAll, expect, it } from "vitest";

const children: { kill: () => void }[] = [];
afterAll(() => children.forEach((child) => child.kill()));
const start = (file: string) => new Promise<number>((resolve, reject) => {
  const child = spawn(process.execPath, [fileURLToPath(new URL(`../../fixtures/mcp/${file}`, import.meta.url))], { stdio: ["ignore", "pipe", "inherit"] });
  children.push(child);
  child.stdout.once("data", (line: Buffer) => resolve((JSON.parse(line.toString()) as { port: number }).port));
  child.once("exit", (code) => reject(new Error(`exited ${code}`)));
});
const client = () => new Client({ name: "newharness", version: "0.1.0" }, { versionNegotiation: { mode: "auto", probe: { timeoutMs: 5000 } } });

it.each([["current-http.ts", "modern", "add", { a: 2, b: 3 }, "5"], ["older-http.ts", "legacy", "echo", { text: "hi" }, "echo: hi"]] as const)(
  "%s connects as %s", async (file, era, name, args, expected) => {
    const mcp = client();
    await mcp.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${await start(file)}/mcp`)));
    expect(mcp.getProtocolEra()).toBe(era);
    expect((await mcp.listTools()).tools.map((tool: { name: string }) => tool.name)).toContain(name);
    expect(JSON.stringify((await mcp.callTool({ name, arguments: args })).content)).toContain(expected);
    await mcp.close();
  });

it("the public everything server connects over standard input and output", async () => {
  const mcp = client();
  const script = fileURLToPath(new URL("../../../node_modules/@modelcontextprotocol/server-everything/dist/index.js", import.meta.url));
  await mcp.connect(new StdioClientTransport({ command: process.execPath, args: [script, "stdio"], stderr: "ignore" }));
  expect((await mcp.listTools()).tools.length).toBeGreaterThan(3);
  expect(JSON.stringify((await mcp.callTool({ name: "echo", arguments: { message: "hello" } })).content)).toContain("hello");
  await mcp.close();
});
