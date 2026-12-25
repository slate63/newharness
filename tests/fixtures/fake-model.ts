import { createServer, type Server } from "node:http";
import type { ChatMessage, Fetch, ToolDefinition } from "../../packages/runtime/src/index.ts";

export type FakeRequest = { messages: ChatMessage[]; tools?: ToolDefinition[]; max_tokens?: number; response_format?: unknown; chat_template_kwargs?: { enable_thinking: boolean }; reasoning_effort?: string; model: string };
export type FakeReply = { text?: string; reasoning?: string; calls?: { name: string; args: unknown }[]; finish?: string; dieAfter?: number; error?: { status: number; message: string; code?: string; /** In seconds. */ retryAfter?: number }; delayMs?: number; /** What it says the request took, instead of an estimate. */ promptTokens?: number };
export type Script = (request: FakeRequest, index: number) => FakeReply;

const perToken = 4;

/** A scripted stand-in for a model backend. It reports cached tokens the way a real prompt cache behaves: by common prefix. */
export class FakeModel {
  readonly requests: FakeRequest[] = [];
  /** Titles and other utility requests, kept apart so scripts see only the conversation. */
  readonly utilityRequests: FakeRequest[] = [];
  script: Script;
  /** What utility requests are answered with, such as the title or the review of a conversation. */
  utility: (request: FakeRequest) => string = () => "A short title";
  contextSize = 32_768;
  /** What it lists its chat model as. */
  modelName = "fake-model";
  /** Nothing listens at its address, so every request fails to connect. */
  away = false;
  /** How many slots it says it has, like a llama.cpp server. Undefined: it does not say. */
  slots: number | undefined;
  /** Whether it says it can see, like a llama.cpp server. Undefined: it does not say. */
  vision: boolean | undefined;
  /** Its list of models states the length too, as that of a llama.cpp server does. */
  listsLength = false;
  /** What it calls the model in each piece of a reply. Undefined: it does not say. */
  answersAs: string | undefined;
  /** Chat requests it is answering now. */
  working: FakeRequest[] = [];
  /** How long it takes to say which models it has. */
  listingMs = 0;
  /** Waited for before an embedding request is answered. The signal says that whoever asked has gone. */
  beforeEmbedding: (input: string[], signal: AbortSignal | undefined) => Promise<void> = async () => {};
  /** What was sent to be written down, and what was sent to be read aloud. It hears the length of the sound. */
  readonly heard: Buffer[] = [];
  readonly spoken: { input: string; voice: string; speed: number }[] = [];
  /** Waited for before it says what it heard. */
  beforeHearing: () => Promise<void> = async () => {};
  #cached = "";
  #calls = 0;
  constructor(script: Script = () => ({ text: "Hello." })) { this.script = script; }

  readonly fetch: Fetch = async (url, init) => {
    const { pathname } = new URL(url);
    if (this.away) throw new TypeError("fetch failed: connect ECONNREFUSED");
    if (pathname === "/v1/models" && this.listingMs) await new Promise((resolve) => setTimeout(resolve, this.listingMs));
    if (pathname === "/v1/models") return Response.json({ data: [this.modelName, "fake-embed"].map((id) => ({ id, ...(this.listsLength ? { meta: { n_ctx: this.contextSize } } : {}) })) });
    if (pathname === "/props") return Response.json({ default_generation_settings: { n_ctx: this.contextSize }, ...(this.slots === undefined ? {} : { total_slots: this.slots }), ...(this.vision === undefined ? {} : { modalities: { vision: this.vision } }) });
    if (pathname.startsWith("/slots/")) {
      const slot = Number(pathname.slice(7));
      if (this.slots !== undefined && slot >= this.slots) return Response.json({ error: { message: "Invalid slot ID" } }, { status: 400 });
      this.#cached = "";
      return Response.json(this.slots === undefined ? {} : { id_slot: slot, n_erased: 1 });
    }
    if (pathname === "/v1/embeddings") {
      const { input } = JSON.parse(String(init?.body ?? "{}")) as { input: string[] };
      await this.beforeEmbedding(input, init?.signal);
      return Response.json({ data: input.map((text, index) => ({ index, embedding: embedWords(text) })) });
    }
    if (pathname === "/v1/audio/transcriptions") {
      this.heard.push(Buffer.from(init?.body ?? ""));
      await this.beforeHearing();
      return Response.json({ text: `quokka ${this.heard.length}` });
    }
    if (pathname === "/v1/audio/voices") return Response.json({ voices: ["anna", "ben"] });
    if (pathname === "/v1/audio/speech") {
      this.spoken.push(JSON.parse(String(init?.body ?? "{}")) as { input: string; voice: string; speed: number });
      return new Response(Buffer.from("RIFF....WAVEsound"), { headers: { "content-type": "audio/wav" } });
    }
    if (pathname !== "/v1/chat/completions") return new Response("not found", { status: 404 });
    return this.#chat(JSON.parse(String(init?.body ?? "{}")) as FakeRequest, init?.signal);
  };

  #chat(request: FakeRequest, signal?: AbortSignal): Response {
    const first = String(request.messages[0]?.content ?? "");
    const utility = first.startsWith("[utility]");
    let reply: FakeReply;
    const last = request.messages.at(-1);
    if (JSON.stringify(last).includes("record the number 42")) reply = { calls: [{ name: "record_number", args: { value: 42 } }] };
    else if (utility) { this.utilityRequests.push(request); reply = { text: this.utility(request) }; }
    else { this.requests.push(structuredClone(request)); reply = this.script(request, this.requests.length - 1); }
    if (reply.error) {
      const { status, message, code, retryAfter } = reply.error;
      return Response.json({ error: { message, code } }, { status, headers: retryAfter === undefined ? {} : { "retry-after": String(retryAfter) } });
    }

    const text = JSON.stringify(request.tools ?? []) + request.messages.map((m) => JSON.stringify(m)).join("\n");
    let common = 0;
    while (common < text.length && text[common] === this.#cached[common]) common++;
    if (!utility) this.#cached = text;
    const usage = { prompt_tokens: reply.promptTokens ?? Math.ceil(text.length / perToken), completion_tokens: 10, prompt_tokens_details: { cached_tokens: Math.floor(common / perToken) } };

    const chunks: unknown[] = [];
    if (reply.reasoning) chunks.push({ choices: [{ delta: { reasoning_content: reply.reasoning } }] });
    for (const part of reply.text?.match(/[\s\S]{1,12}/g) ?? []) chunks.push({ choices: [{ delta: { content: part } }] });
    reply.calls?.forEach((call, index) => {
      const args = typeof call.args === "string" ? call.args : JSON.stringify(call.args);
      chunks.push({ choices: [{ delta: { tool_calls: [{ index, id: `call_${this.#calls++}`, function: { name: call.name, arguments: "" } }] } }] });
      for (const part of args.match(/[\s\S]{1,16}/g) ?? []) chunks.push({ choices: [{ delta: { tool_calls: [{ index, function: { arguments: part } }] } }] });
    });
    const complete = reply.dieAfter === undefined;
    if (complete) chunks.push({ choices: [{ delta: {}, finish_reason: reply.finish ?? (reply.calls ? "tool_calls" : "stop") }] }, { choices: [], usage, timings: { prompt_ms: 5, predicted_per_second: 50 } });
    else chunks.length = Math.min(chunks.length, reply.dieAfter ?? 0);
    if (this.answersAs !== undefined) for (const chunk of chunks) Object.assign(chunk as object, { model: this.answersAs });
    const encoder = new TextEncoder();
    this.working.push(request);
    const ended = () => { this.working = this.working.filter((each) => each !== request); };
    return new Response(new ReadableStream({
      async start(controller) {
        for (const chunk of chunks) {
          if (reply.delayMs) await new Promise((r) => setTimeout(r, reply.delayMs));
          if (signal?.aborted) { ended(); controller.error(new Error("aborted")); return; }
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
        }
        ended();
        if (complete) controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    }), { headers: { "content-type": "text/event-stream" } });
  }

  /** The same model behind a real port, for tests that go through the whole server. */
  listen(port = 0, host = "127.0.0.1"): Promise<Server> {
    const server = createServer((request, response) => {
      void (async () => {
        const chunks: Buffer[] = [];
        // Whoever asked may give up before the question has arrived in full.
        try { for await (const chunk of request) chunks.push(chunk as Buffer); } catch { return; }
        const abort = new AbortController();
        response.on("close", () => abort.abort());
        const answer = await this.fetch(`http://fake${request.url}`, { method: request.method ?? "GET", body: Buffer.concat(chunks), signal: abort.signal });
        response.writeHead(answer.status, Object.fromEntries(answer.headers));
        try { for await (const chunk of answer.body ?? []) response.write(chunk); } catch { /* aborted */ }
        response.end();
      })();
    });
    return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
  }
}

/** Words hashed into a small vector: close enough to compare texts that share words. */
export function embedWords(text: string): number[] {
  const vector = Array<number>(64).fill(0);
  for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    let hash = 7;
    for (const c of word.replace(/(ing|ed|s)$/, "")) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
    vector[hash % 64] = (vector[hash % 64] ?? 0) + 1;
  }
  const length = Math.hypot(...vector) || 1;
  return vector.map((value) => value / length);
}
