import { request } from "node:http";
import { WebSocket } from "ws";
import type { MethodName, Params, PushedEvent, Result, SignInState } from "../../packages/protocol/src/index.ts";

type Reply = { status: number; headers: Record<string, string | string[] | undefined>; body: string };

/** Says in the log what a test still waits for, long before the test runs out of time: that alone would not tell where it stood. Gives the function that ends it. */
const longWait = 12_000;
function sayIfLate(what: () => string): () => void {
  const timer = setTimeout(() => { console.error(`Still waiting after ${longWait / 1000} s: ${what()}`); }, longWait);
  timer.unref();
  return () => { clearTimeout(timer); };
}

/** A protocol client for tests; `origin` and headers can be forged. */
export class TestClient {
  readonly port: number;
  readonly origin: string;
  /** What the browser calls the server, when that is not `localhost`. */
  readonly host: string;
  cookie = "";
  readonly events: PushedEvent[] = [];
  closeCode: number | undefined;
  #socket: WebSocket | undefined;
  #next = 1;
  /** Told of every conversation the server says has changed. */
  readonly #changed = new Set<(id: string) => void>();
  readonly #waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error & { code?: string }) => void }>();
  /** Sent with every request marked `confirmed`. */
  password = "correct horse battery";

  constructor(port: number, origin = `http://localhost:${port}`, host = `localhost:${port}`) { this.port = port; this.origin = origin; this.host = host; }

  http(method: string, path: string, body?: string | Buffer, headers: Record<string, string> = {}): Promise<Reply> {
    const answered = sayIfLate(() => `no answer to ${method} ${path}.`);
    return new Promise<Reply>((resolve, reject) => {
      const sent = request({ host: "127.0.0.1", port: this.port, method, path, headers: { host: this.host, origin: this.origin, "x-nh-request": "1", ...(this.cookie ? { cookie: this.cookie } : {}), ...headers } }, async (response) => {
        const chunks: Buffer[] = [];
        for await (const chunk of response) chunks.push(chunk as Buffer);
        resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks).toString("utf8") });
      });
      sent.on("error", reject);
      sent.end(body);
    }).finally(answered);
  }
  async signIn(action: "setup" | "signin" | "invitation" | "reset", body: object, headers: Record<string, string> = {}): Promise<SignInState & { status: number }> {
    const reply = await this.http("POST", `/api/${action}`, JSON.stringify(body), headers);
    const cookie = reply.headers["set-cookie"]?.[0]?.split(";")[0];
    if (cookie) this.cookie = cookie;
    return { ...(JSON.parse(reply.body) as SignInState), status: reply.status };
  }
  /** `through` is another port to dial, for a relay in between; the server is still addressed by its own name. */
  connect(origin = this.origin, through = this.port): Promise<void> {
    const greeted = sayIfLate(() => "the connection was not greeted.");
    return new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${through}/api/protocol`, { headers: { host: this.host, origin, cookie: this.cookie } });
      this.#socket = socket;
      socket.on("error", reject);
      socket.on("close", (code) => { this.closeCode = code; for (const w of this.#waiting.values()) w.reject(new Error("closed")); });
      socket.on("message", (data) => {
        const message = JSON.parse(String(data)) as { hello?: unknown; event?: PushedEvent; id?: number; result?: unknown; error?: { code: string; message: string } };
        if (message.hello) resolve();
        if (message.event) {
          this.events.push(message.event);
          if (message.event.type === "conversation.changed") for (const told of [...this.#changed]) told(message.event.conversation.id);
        }
        const waiting = this.#waiting.get(message.id ?? -1);
        if (!waiting) return;
        this.#waiting.delete(message.id as number);
        if (message.error) waiting.reject(Object.assign(new Error(message.error.message), { code: message.error.code }));
        else waiting.resolve(message.result);
      });
    }).finally(greeted);
  }
  raw(method: string, params: unknown, confirm?: { password: string; secondFactor?: string }): Promise<unknown> {
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      if (this.#socket?.readyState !== WebSocket.OPEN) return reject(new Error("The connection is closed."));
      const answered = sayIfLate(() => `no answer to ${method} ${JSON.stringify(params).slice(0, 200)}. The connection is ${this.#socket?.readyState === WebSocket.OPEN ? "open" : "not open"}.`);
      this.#waiting.set(id, { resolve: (value) => { answered(); resolve(value); }, reject: (error) => { answered(); reject(error); } });
      this.#socket?.send(JSON.stringify({ id, method, params, ...(confirm ? { confirm } : {}) }));
    });
  }
  call<M extends MethodName>(method: M, params: Params<M>): Promise<Result<M>> { return this.raw(method, params) as Promise<Result<M>>; }
  confirmed<M extends MethodName>(method: M, params: Params<M>): Promise<Result<M>> { return this.raw(method, params, { password: this.password }) as Promise<Result<M>>; }
  close(): void { this.#socket?.close(); }

  /** Sends a message and waits for the conversation to come to rest. */
  async say(id: string, text: string, extra: Partial<Params<"conversations.send">> = {}): Promise<Result<"conversations.open">> {
    await this.call("conversations.send", { id, text, ...extra });
    return this.settled(id);
  }
  /**
   * Ends when the server says this conversation changed, or after this long: a look costs the server many questions to its database,
   * so the tests do not look every few milliseconds. The limit is for a change that comes without a word, and for a closed connection.
   */
  #nextChange(id: string, limitMs: number): Promise<void> {
    return new Promise((resolve) => {
      const told = (which: string) => { if (which === id) done(); };
      const timer = setTimeout(() => done(), limitMs);
      const done = () => { clearTimeout(timer); this.#changed.delete(told); resolve(); };
      this.#changed.add(told);
    });
  }
  async settled(id: string): Promise<Result<"conversations.open">> {
    let view: Result<"conversations.open"> | undefined;
    const settled = sayIfLate(() => `a conversation is ${view?.conversation.activity}, with ${view?.pending.length} questions open, after ${JSON.stringify(view?.events.slice(-3).map(({ kind, at, body }) => [kind, at, JSON.stringify(body).slice(0, 300)]))}`);
    try {
      // Not the date: tests set that as they like.
      for (const until = performance.now() + 120_000; performance.now() < until;) {
        // Asked for before the look, so that a change during the look is not missed.
        const changed = this.#nextChange(id, 250);
        view = await this.call("conversations.open", { id });
        if (view.conversation.activity === "idle") return view;
        await changed;
      }
      throw new Error("The conversation did not settle.");
    } finally { settled(); }
  }
}
