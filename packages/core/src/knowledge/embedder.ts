import { embed } from "@newharness/runtime";
import type { Connections } from "../models/connections.ts";
import { type ModelQueue, type Priority, priority } from "../models/queue.ts";
import { sha256 } from "../storage/ids.ts";

export type Embedded = { model: string; vectors: Float32Array[] };
const batch = 16;
const longest = 6000;

/** Embedding models want to be told whether a text is a question or a passage, each in its own way. */
function phrase(model: string, text: string, use: "query" | "passage"): string {
  const cut = text.slice(0, longest);
  if (/qwen3-embed/i.test(model)) return use === "query" ? `Instruct: Given a question, find passages that answer it\nQuery: ${cut}` : cut;
  if (/nomic/i.test(model)) return `search_${use === "query" ? "query" : "document"}: ${cut}`;
  if (/e5-/i.test(model)) return `${use}: ${cut}`;
  return cut;
}

/** Turns texts into vectors with the model in the embedding role. Without one, search is by words alone. */
export class Embedder {
  readonly #connections: Connections;
  readonly #queue: (key: string) => ModelQueue;
  readonly #cache = new Map<string, Float32Array>();
  constructor(connections: Connections, queue: (key: string) => ModelQueue) { this.#connections = connections; this.#queue = queue; }

  get model(): string | undefined { return this.#connections.roles().embedding?.model; }

  async embed(userId: string, texts: readonly string[], use: "query" | "passage", signal: AbortSignal = AbortSignal.timeout(300_000), level: Priority = priority.interactive): Promise<Embedded | undefined> {
    const ref = this.#connections.roles().embedding;
    if (!ref || !texts.length) return undefined;
    const prepared = texts.map((text) => phrase(ref.model, text, use));
    const keys = prepared.map((text) => sha256(`${ref.model}\0${text}`));
    const missing = keys.flatMap((key, index) => (this.#cache.has(key) || keys.indexOf(key) !== index ? [] : [index]));
    if (missing.length) {
      const model = await this.#connections.resolve(userId, ref).catch(() => undefined);
      if (!model) return undefined;
      for (let start = 0; start < missing.length; start += batch) {
        const part = missing.slice(start, start + batch);
        const lease = await this.#queue(`embedding:${model.queueKey}`).acquire(userId, level, signal);
        try {
          const vectors = await embed(model.endpoint, part.map((index) => prepared[index] as string), signal);
          part.forEach((index, place) => this.#cache.set(keys[index] as string, Float32Array.from(vectors[place] ?? [])));
        } catch { return undefined; } finally { lease.release(); }
      }
    }
    const vectors = keys.map((key) => this.#cache.get(key) as Float32Array);
    // Short texts such as skill descriptions are asked for again and again; long indexing runs are not worth keeping.
    while (this.#cache.size > 4000) this.#cache.delete(this.#cache.keys().next().value as string);
    return { model: ref.model, vectors };
  }
}
export const toBlob = (vector: Float32Array): Uint8Array => new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength);
export const fromBlob = (blob: unknown): Float32Array => { const bytes = Uint8Array.from(blob as Uint8Array); return new Float32Array(bytes.buffer); };
