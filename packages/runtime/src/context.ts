import { apiUrl, headersFor } from "./http.ts";
import type { ModelEndpoint } from "./types.ts";

/**
 * How much a model takes, as its program states it. `size` is in force for each request to the loaded model;
 * `maximum` is what the model could do at most, which a program often does not load. See decision record 0009.
 */
export type ContextLength = {
  size?: number; maximum?: number;
  /** An address that may know more did not answer, so what is missing here is not known to be gone. */
  unsure?: true;
};

/** One answer may take this long. Programs answer these from memory, so a slower one is not worth waiting for. */
const patience = 3000;
/** What is not there is asked for again after an hour; what did not answer, after five minutes. */
const absentFor = 3_600_000;
const silentFor = 300_000;
/** Some model files give an absurd number where they have none. */
const most = 10_000_000;
/** Questions about single models that are open at once. */
const together = 4;

const record = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const records = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.map(record) : []);
const tokens = (value: unknown): number | undefined => (typeof value === "number" && Number.isInteger(value) && value > 0 && value <= most ? value : undefined);
const smallest = (...values: unknown[]): number | undefined => {
  const usable = values.map(tokens).filter((value) => value !== undefined);
  return usable.length ? Math.min(...usable) : undefined;
};
const length = (size: number | undefined, maximum: number | undefined, unsure = false): ContextLength => ({ ...(size ? { size } : {}), ...(maximum ? { maximum } : {}), ...(unsure ? { unsure } : {}) });

/** What one entry of a `/models` list says. `list` is the whole of it, because an adapter names the model it belongs to. */
export function listedLength(entry: unknown, list: unknown[] = []): ContextLength {
  const { status, meta, top_provider: provider, parent, id, ...said } = record(entry);
  const { n_ctx: slot, n_ctx_train: trained } = record(meta);
  // OpenRouter gives the model's length and that of the provider it would use, which can be smaller.
  const size = smallest(said.max_input_tokens, said.max_model_len, said.context_length, said.context_window, slot, record(provider).context_length);
  const maximum = smallest(trained) ?? smallest(said.max_context_length);
  if (!size && !maximum && typeof parent === "string" && parent !== id) return listedLength({ ...record(list.find((other) => record(other).id === parent)), parent: null });
  // llama.cpp with several models: until one is loaded, its length is only the most it may get.
  const state = record(status).value;
  return typeof state === "string" && state !== "loaded" && state !== "sleeping" ? length(undefined, size ?? maximum) : length(size, maximum);
}

/** Addresses that were not there or did not answer, and until when not to ask them again. */
const missing = new Map<string, { until: number; unsure: boolean }>();
type Question = { body?: unknown; /** Only a guess that this program has such an address. */ guess?: boolean; again?: boolean };
type Reply = { value?: Record<string, unknown>; silent?: boolean; /** It may well be there, but gave no answer this time. */ unsure?: boolean };

async function ask(endpoint: ModelEndpoint, url: string, understood: (value: Record<string, unknown>) => boolean, { body, guess = false, again = false }: Question = {}): Promise<Reply> {
  const key = `${endpoint.connection ?? ""} ${url}`;
  const before = missing.get(key);
  if (guess && !again && before && before.until > Date.now()) return { unsure: before.unsure };
  const forget = (time: number) => { if (guess) missing.set(key, { until: Date.now() + time, unsure: time === silentFor }); };
  try {
    const response = await endpoint.fetch(url, { headers: headersFor(endpoint), signal: AbortSignal.timeout(patience), ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }) });
    const text = await response.text();
    if (!response.ok) {
      const absent = [404, 405, 501].includes(response.status);
      forget(absent ? absentFor : silentFor);
      return { unsure: !absent };
    }
    let value: Record<string, unknown> = {};
    try { value = record(JSON.parse(text)); } catch { /* a web page, for one */ }
    // LM Studio answers 200 with an error in words to what it does not know.
    if (!understood(value)) { forget(absentFor); return {}; }
    missing.delete(key);
    return { value };
  } catch { forget(silentFor); return { silent: true, unsure: true }; }
}

type Program = (endpoint: ModelEndpoint, models: string[], how: Question) => Promise<Map<string, ContextLength>>;
const lengths = (models: string[], of: (model: string) => ContextLength): Map<string, ContextLength> => new Map(models.map((model) => [model, of(model)]));

/** Serves one model. What it gives is already per slot; one that serves several says 0 here and all of it in its list. */
const llamaCpp: Program = async (endpoint, models, how) => {
  const { value, unsure } = await ask(endpoint, `${endpoint.baseUrl}/props`, (answer) => "default_generation_settings" in answer, how);
  const size = tokens(record(value?.default_generation_settings).n_ctx);
  return lengths(models, () => length(size, undefined, unsure));
};

/** No program is known to have more. */
const mostSlots = 256;
/**
 * How many requests at once the program says it takes: llama.cpp's slots. Null when it does not say, undefined when it gave
 * no answer. The length it states is that of one slot, so this does not change it. See decision record 0016.
 */
export async function slotsOffered(endpoint: ModelEndpoint, again = false): Promise<number | null | undefined> {
  const { programs, guess } = programsFor(endpoint.kind);
  if (!programs.includes(llamaCpp)) return null;
  const { value, unsure } = await ask(endpoint, `${endpoint.baseUrl}/props`, (answer) => "default_generation_settings" in answer, { guess, again });
  const slots = tokens(value?.total_slots);
  return slots && slots <= mostSlots ? slots : unsure ? undefined : null;
}

/** Ollama adds the usual tag to a name without one. */
const tagged = (name: unknown): string => (typeof name !== "string" ? "" : /:[^/]*$/.test(name) ? name : `${name}:latest`);
const ollama: Program = async (endpoint, models, how) => {
  const { value: running, unsure } = await ask(endpoint, `${endpoint.baseUrl}/api/ps`, (answer) => Array.isArray(answer.models), how);
  if (!running) return lengths(models, () => length(undefined, undefined, unsure));
  const found = new Map<string, ContextLength>();
  const waiting = [...models];
  const next = async (): Promise<void> => {
    for (let model = waiting.shift(); model !== undefined; model = waiting.shift()) {
      const name = tagged(model);
      const loaded = records(running.models).find((entry) => tagged(entry.name) === name || tagged(entry.model) === name);
      const { value: shown = {}, unsure } = await ask(endpoint, `${endpoint.baseUrl}/api/show`, (answer) => "model_info" in answer, { body: { model } });
      const about = record(shown.model_info);
      const maximum = tokens(about[`${String(about["general.architecture"])}.context_length`]);
      // Set for the whole program or for this model, so it is known before the model is loaded.
      const set = typeof shown.parameters === "string" ? Number(/^num_ctx\s+(\d+)\s*$/m.exec(shown.parameters)?.[1]) : undefined;
      const configured = tokens(shown.serving_context_length) ?? (tokens(set) && smallest(set, maximum));
      // What is loaded can have been loaded at another length for somebody else's request; ours would then get the configured one.
      const size = smallest(loaded?.context_length, configured);
      // A model that runs elsewhere always gets its maximum.
      found.set(model, length(size ?? (shown.remote_host ? maximum : undefined), maximum, unsure));
    }
  };
  await Promise.all(Array.from({ length: Math.min(together, models.length) }, next));
  return found;
};

const lmStudio: Program = async (endpoint, models, how) => {
  const { value: now, unsure } = await ask(endpoint, `${endpoint.baseUrl}/api/v1/models`, (answer) => Array.isArray(answer.models), how);
  if (now) {
    const list = records(now.models);
    return lengths(models, (model) => {
      const entry = list.find((each) => each.key === model || records(each.loaded_instances).some((instance) => instance.id === model));
      const loaded = records(entry?.loaded_instances);
      const named = loaded.filter((instance) => instance.id === model);
      // By the model's name any of its instances may answer, so the smallest counts.
      return length(smallest(...(named.length ? named : loaded).map((instance) => record(instance.config).context_length)), tokens(entry?.max_context_length));
    });
  }
  // Before version 0.4.
  const { value: before, unsure: unsureBefore } = await ask(endpoint, `${endpoint.baseUrl}/api/v0/models`, (answer) => Array.isArray(answer.data), how);
  const list = records(before?.data);
  return lengths(models, (model) => {
    const entry = list.find((each) => each.id === model);
    return length(entry?.state === "not-loaded" ? undefined : tokens(entry?.loaded_context_length), tokens(entry?.max_context_length), !before && (unsure || unsureBefore));
  });
};

/** Text Generation Inference, whose length counts the prompt and the reply together, as a window does. */
const textGeneration: Program = async (endpoint, models, how) => {
  const { value, unsure } = await ask(endpoint, `${endpoint.baseUrl}/info`, (answer) => "max_total_tokens" in answer && typeof answer.model_id === "string", how);
  return lengths(models, (model) => (value?.model_id === model ? length(tokens(value.max_total_tokens), undefined) : length(undefined, undefined, unsure)));
};

/** The programs that may be behind a connection, and whether that is known or a guess. */
function programsFor(kind: ModelEndpoint["kind"]): { programs: Program[]; guess: boolean } {
  switch (kind) {
    case "ollama": return { programs: [ollama], guess: false };
    case "lmstudio": return { programs: [lmStudio], guess: false };
    case "vllm": case "openai": case "anthropic": return { programs: [llamaCpp, ollama, lmStudio, textGeneration], guess: true };
    default: return { programs: [llamaCpp], guess: false };
  }
}

/** What the program states about these models. `listed` is what its model list said; only the rest is asked for. */
export async function contextLengths(endpoint: ModelEndpoint, models: string[], listed: ReadonlyMap<string, ContextLength>, again = false): Promise<Map<string, ContextLength>> {
  const found = new Map(models.map((model) => [model, listed.get(model) ?? {}]));
  const open = models.filter((model) => !found.get(model)?.size);
  if (!open.length) return found;
  const { programs, guess } = programsFor(endpoint.kind);
  const answers = await Promise.all(programs.map((program) => program(endpoint, open, { guess, again })));
  for (const model of open) {
    const all = answers.map((answer) => answer.get(model) ?? {});
    // Once one program has shown itself, it does not matter that the address of another kind did not answer.
    const stated = all.filter((said) => said.size ?? said.maximum);
    found.set(model, (stated.length ? stated : all).reduce((before, said) => ({ ...said, ...before }), found.get(model) ?? {}));
  }
  return found;
}

/** The same for the endpoint's own model. Never throws: a program that does not answer has said nothing. */
export async function contextLength(endpoint: ModelEndpoint): Promise<ContextLength> {
  const { model } = endpoint;
  const listed = new Map<string, ContextLength>();
  // These two say nothing about it in their list.
  if (endpoint.kind !== "ollama" && endpoint.kind !== "lmstudio") {
    const { value, silent, unsure } = await ask(endpoint, apiUrl(endpoint, endpoint.kind === "anthropic" ? "/models?limit=1000" : "/models"), (answer) => Array.isArray(answer.data));
    // Nobody is there, so there is no point in asking for more, nor in remembering that it was missing.
    if (silent) return { unsure: true };
    const list = records(value?.data);
    listed.set(model, unsure ? { unsure } : listedLength(list.find((entry) => entry.id === model), list));
  }
  return (await contextLengths(endpoint, [model], listed)).get(model) ?? {};
}

const limits = [
  // "maximum context length is 4096 tokens", "available context size (4096 tokens)", "maximum model length of 4096"
  /(?:context|model) (?:length|size|window)(?: is| of)*(?: only)? \(?(\d[\d,]*)/i,
  // "210000 tokens > 200000 maximum", "exceed context limit: 188240 + 21333 > 200000"
  /\d(?: tokens)? > (\d[\d,]*)/,
  // "(n_keep: 5000 >= n_ctx: 4096)"
  /n_ctx\W{1,3}(\d+)/,
  // "`inputs` tokens + `max_new_tokens` must be <= 4096", "`inputs` must have less than 4095 tokens"
  /`inputs` .*?(?:<=|less than) (\d+)/,
];
/** The limit that a refusal states, if it does. */
export function statedLimit(message: string, said?: unknown): number | undefined {
  return tokens(said) ?? limits.map((pattern) => tokens(Number(pattern.exec(message)?.[1]?.replaceAll(",", "")))).find((limit) => limit !== undefined);
}
