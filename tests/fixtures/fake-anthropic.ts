import { createServer, type IncomingHttpHeaders, type Server } from "node:http";

type Block = { type: string; text?: string; id?: string; name?: string; input?: unknown; tool_use_id?: string; content?: string; source?: unknown };
export type AnthropicRequest = {
  model: string; max_tokens: number; system?: string; messages: { role: "user" | "assistant"; content: Block[] }[]; tools?: { name: string; input_schema: unknown }[];
  thinking?: { type: string }; [field: string]: unknown;
};
export type AnthropicReply = { text?: string; thinking?: string; calls?: { name: string; args: unknown }[]; error?: { status: number; message: string } };
type Seen = { path: string; headers: IncomingHttpHeaders };

/** A scripted program that answers in the Anthropic-style messages format, over real HTTP, in the shapes llama.cpp sends. */
export class FakeAnthropic {
  /** Every request, also those refused. */
  readonly seen: Seen[] = [];
  readonly requests: AnthropicRequest[] = [];
  /** Titles and other utility requests, kept apart so scripts see only the conversation. */
  readonly utilityRequests: AnthropicRequest[] = [];
  /** Where the API starts; anything else is answered with 404. */
  apiPath = "/v1";
  /** What it lists. `null` answers 404, as a program without a list does. */
  models: Record<string, unknown>[] | null = [{ id: "fake-claw", type: "model", display_name: "Fake" }];
  script: (request: AnthropicRequest, index: number) => AnthropicReply;
  #server: Server | undefined;
  #ids = 0;
  constructor(script: FakeAnthropic["script"] = () => ({ text: "Hello." })) { this.script = script; }

  get address(): string {
    const at = this.#server?.address();
    if (!at || typeof at === "string") throw new Error("The fake program is not listening.");
    return `http://127.0.0.1:${at.port}`;
  }

  listen(): Promise<this> {
    this.#server = createServer((request, response) => {
      void (async () => {
        let body = "";
        for await (const chunk of request) body += chunk;
        const path = request.url ?? "";
        this.seen.push({ path, headers: request.headers });
        const json = (status: number, value: unknown) => { response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify(value)); };
        const missing = () => json(404, { type: "error", error: { type: "not_found_error", message: "Not found" } });
        if (path.split("?")[0] === `${this.apiPath}/models`) return this.models ? json(200, { data: this.models, has_more: false }) : missing();
        if (path !== `${this.apiPath}/messages` || request.method !== "POST") return missing();
        const asked = JSON.parse(body) as AnthropicRequest;
        const reply = this.#answer(asked);
        if (reply.error) return json(reply.error.status, { type: "error", error: { type: "invalid_request_error", message: reply.error.message } });
        response.writeHead(200, { "content-type": "text/event-stream" });
        for (const event of this.#events(asked, reply)) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
        response.end();
      })();
    });
    return new Promise((resolve) => this.#server?.listen(0, "127.0.0.1", () => resolve(this)));
  }
  close(): void { this.#server?.closeAllConnections(); this.#server?.close(); }

  #answer(request: AnthropicRequest): AnthropicReply {
    if (JSON.stringify(request.messages.at(-1)).includes("record the number 42")) return { calls: [{ name: "record_number", args: { value: 42 } }] };
    if (request.system?.startsWith("[utility]")) { this.utilityRequests.push(request); return { text: "A short title" }; }
    this.requests.push(request);
    return this.script(request, this.requests.length - 1);
  }
  #events(request: AnthropicRequest, reply: AnthropicReply): { type: string; [field: string]: unknown }[] {
    const usage = { cache_read_input_tokens: 0, input_tokens: Math.ceil(JSON.stringify(request).length / 4), output_tokens: 0 };
    const events: { type: string; [field: string]: unknown }[] = [{ type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", content: [], model: request.model, stop_reason: null, usage } }, { type: "ping" }];
    let blocks = 0;
    const add = (content_block: Block & { thinking?: string }, deltas: Record<string, unknown>[]) => {
      const index = blocks++;
      events.push({ type: "content_block_start", index, content_block }, ...deltas.map((delta) => ({ type: "content_block_delta", index, delta })));
    };
    const pieces = (text: string) => text.match(/[\s\S]{1,12}/g) ?? [];
    if (reply.thinking) add({ type: "thinking", thinking: "" }, [...pieces(reply.thinking).map((thinking) => ({ type: "thinking_delta", thinking })), { type: "signature_delta", signature: "" }]);
    if (reply.text) add({ type: "text", text: "" }, pieces(reply.text).map((text) => ({ type: "text_delta", text })));
    for (const call of reply.calls ?? []) add({ type: "tool_use", id: `toolu_${this.#ids++}`, name: call.name }, pieces(JSON.stringify(call.args)).map((partial_json) => ({ type: "input_json_delta", partial_json })));
    // Blocks are closed late, all together, as llama.cpp does.
    for (let index = 0; index < blocks; index++) events.push({ type: "content_block_stop", index });
    events.push({ type: "message_delta", delta: { stop_reason: reply.calls ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } }, { type: "message_stop" });
    return events;
  }
}
