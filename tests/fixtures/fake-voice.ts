import { createServer, type Server } from "node:http";
import type { Fetch } from "../../packages/runtime/src/index.ts";

/** What a request to turn sound into text held. */
export type HeardForm = { file: Uint8Array; model: string; language: string | undefined; responseFormat: string | undefined; contentType: string; headers: Record<string, string> };
/** What a request to read text aloud held. */
export type SpokenText = { model?: string; input?: string; voice?: string; speed?: number; response_format?: string };

export type FakeVoiceOptions = {
  /** What it says it heard. */
  text?: string;
  /** Milliseconds before each answer. */
  delay?: number;
  /** Every request is refused with this. */
  fail?: { status: number; message: string };
  /** What it answers a text with, in place of a short WAV of silence. */
  sound?: Uint8Array<ArrayBuffer>;
  /** The voices it names. `null`: it has no such address. */
  voices?: string[] | null;
};

export type FakeVoice = {
  /** Where it listens, without a path. */
  url: string;
  /** The same program without a port. */
  fetch: Fetch;
  heard: HeardForm[];
  spoken: SpokenText[];
  stop(): Promise<void>;
};

/** A WAV file of silence: a header of 44 bytes, 16 kHz, one channel, 16 bits. */
export function silentWav(seconds: number): Uint8Array<ArrayBuffer> {
  const samples = Math.round(seconds * 16_000);
  const bytes = new Uint8Array(44 + samples * 2);
  const view = new DataView(bytes.buffer);
  const word = (at: number, text: string) => { for (let index = 0; index < text.length; index++) bytes[at + index] = text.charCodeAt(index); };
  word(0, "RIFF"); view.setUint32(4, 36 + samples * 2, true); word(8, "WAVE");
  word(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, 16_000, true); view.setUint32(28, 32_000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  word(36, "data"); view.setUint32(40, samples * 2, true);
  return bytes;
}

/** A scripted stand-in for a speech program, with its three addresses: sound to text, text to sound, and its voices. */
export async function startFakeVoice(options: FakeVoiceOptions = {}): Promise<FakeVoice> {
  const heard: HeardForm[] = [];
  const spoken: SpokenText[] = [];

  const answer: Fetch = async (url, init) => {
    const { pathname } = new URL(url);
    const headers = Object.fromEntries(Object.entries(init?.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]));
    if (options.delay) await new Promise((resolve) => setTimeout(resolve, options.delay));
    if (init?.signal?.aborted) throw new Error("aborted");
    if (options.fail) return Response.json({ error: { message: options.fail.message } }, { status: options.fail.status });
    if (pathname === "/v1/audio/transcriptions" && init?.method === "POST") {
      const form = await new Request("http://fake/", { method: "POST", headers: { "content-type": headers["content-type"] ?? "" }, body: init.body ?? "" }).formData();
      const file = form.get("file");
      const field = (name: string): string | undefined => { const value = form.get(name); return typeof value === "string" ? value : undefined; };
      heard.push({
        file: typeof file === "string" || file === null ? new Uint8Array(0) : new Uint8Array(await file.arrayBuffer()),
        model: field("model") ?? "", language: field("language"), responseFormat: field("response_format"), contentType: headers["content-type"] ?? "", headers,
      });
      return Response.json({ text: options.text ?? "Hello." });
    }
    if (pathname === "/v1/audio/speech" && init?.method === "POST") {
      spoken.push(JSON.parse(String(init.body ?? "{}")) as SpokenText);
      return new Response(options.sound ?? silentWav(0.5), { headers: { "content-type": "audio/wav" } });
    }
    if (pathname === "/v1/audio/voices" && options.voices !== null) return Response.json({ voices: options.voices ?? ["anna", "ben"] });
    return new Response("not found", { status: 404 });
  };

  const server: Server = createServer((request, response) => {
    void (async () => {
      const chunks: Buffer[] = [];
      // Whoever asked may give up before the question has arrived in full.
      try { for await (const chunk of request) chunks.push(chunk as Buffer); } catch { return; }
      const abort = new AbortController();
      response.on("close", () => abort.abort());
      const headers = Object.fromEntries(Object.entries(request.headers).map(([name, value]) => [name, Array.isArray(value) ? value.join(", ") : (value ?? "")]));
      try {
        const reply = await answer(`http://fake${request.url}`, { method: request.method ?? "GET", headers, body: new Uint8Array(Buffer.concat(chunks)), signal: abort.signal });
        response.writeHead(reply.status, Object.fromEntries(reply.headers));
        response.end(new Uint8Array(await reply.arrayBuffer()));
      } catch {
        response.destroy();
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`, fetch: answer, heard, spoken,
    stop: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
