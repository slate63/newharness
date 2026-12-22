#!/usr/bin/env node
/** Stands in for the bundled llama.cpp server: one model, one slot, a private socket, and a reply that takes a while. */
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
const [socket, window, states, model] = [arg("--host"), Number(arg("-c")), arg("--slot-save-path"), basename(arg("-m"))];
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let slot = "";
createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const url = new URL(request.url, "http://model");
  const json = (value) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
  if (url.pathname === "/health") return json({ status: "ok" });
  if (url.pathname === "/props") return json({ default_generation_settings: { n_ctx: window } });
  if (url.pathname.startsWith("/slots/")) {
    const action = url.searchParams.get("action");
    if (action === "erase") slot = "";
    if (action === "save") writeFileSync(join(states, JSON.parse(body).filename), slot);
    return json({});
  }
  slot = body;
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (let step = 0; step < 10; step++) { response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: `${model} ` } }] })}\n\n`); await wait(60); }
  response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 10 } })}\n\ndata: [DONE]\n\n`);
}).listen(socket);
process.on("SIGTERM", () => process.exit(0));
