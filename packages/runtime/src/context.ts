import { apiUrl, headersFor } from "./http.ts";
import type { ModelEndpoint } from "./types.ts";

/**
 * How much a model takes, as its program states it, and whether it sees. `size` is in force for each request to the loaded model;
 * `maximum` is what the model could do at most, which a program often does not load. See decision record 0009.
 */
export type ContextLength = {
  size?: number; maximum?: number;
  /** What the program calls the model, where it also answers to the name that was asked about. Null: it has a model of that very name. */
  as?: string | null;
  /** An address that may know more did not answer, so what is missing here is not known to be gone. */
  unsure?: true;
  /** Whether it can be shown pictures. Left out when the program does not say, which does not mean no. */
  vision?: boolean;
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
/** Adds what the program says about pictures, if it says it in the one way it is documented to. */
const seeing = <T extends ContextLength>(said: T, vision: unknown): T => (typeof vision === "boolean" ? { ...said, vision } : said);

/** A name without what people leave out of it and programs add: the publisher, the variant after an @, the file ending, and capitals. */
const bare = (name: string): string => (name.split("/").at(-1) as string).replace(/@[^@]*$/, "").replace(/\.gguf$/i, "").toLowerCase();
/**
 * What a program that lists these names calls the model asked for as `model`: that name, or else the one that stood in a reply, or else the only
 * one that is alike, after the one that is the end of it. Some programs answer to names they do not list, so a short name chats well and yet is not found in the list.
 */
function nameIn(names: readonly string[], model: string, answered?: string): string | undefined {
  if (names.includes(model)) return model;
  if (answered !== undefined && names.includes(answered)) return answered;
  // A gateway puts a word of its own in front of the name that the program has.
  const within = names.filter((name) => model.endsWith(`/${name}`)).toSorted((one, other) => other.length - one.length)[0];
  if (within !== undefined) return within;
  const alike = new Set(names.filter((name) => bare(name) === bare(model)));
  return alike.size === 1 ? [...alike][0] : undefined;
}
const called = (name: string, model: string, said: ContextLength): ContextLength => (name === model ? said : { ...said, as: name });
/** The same, found in some other way than by the model's own name or by a reply: it is like it, or was it before, or is the only one loaded. */
type Found = ContextLength & { weak?: "alike" | "only" };

/** What one entry of a `/models` list says. `list` is the whole of it, because an adapter names the model it belongs to. */
export function listedLength(entry: unknown, list: unknown[] = []): ContextLength {
  const { status, meta, top_provider: provider, parent, id, ...said } = record(entry);
  const { n_ctx: slot, n_ctx_train: trained } = record(meta);
  // OpenRouter gives the model's length and that of the provider it would use, which can be smaller.
  const size = smallest(said.max_input_tokens, said.max_model_len, said.context_length, said.context_window, said.loaded_context_length, slot, record(provider).context_length);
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

/** By model: `answered` is the name that stood in its last reply, `known` what the program called it before. */
type Asking = {
  guess?: boolean; again?: boolean;
  /** The connection has only one model to chat with, so a program that speaks only of the one it has loaded speaks of that one. Left out: not known. */
  alone?: boolean;
  answered?: ReadonlyMap<string, string>; known?: ReadonlyMap<string, string>;
};
/** `there`: it showed itself to be this program, or not. Undefined: it gave no answer this time. `ofLoaded`: it speaks only of the model it has loaded, without saying which. */
type Said = { there: boolean | undefined; lengths: Map<string, Found>; ofLoaded?: true };
const absent = (unsure = false): boolean | undefined => (unsure ? undefined : false);
type Program = (endpoint: ModelEndpoint, models: string[], how: Asking) => Promise<Said>;
const lengths = (models: string[], of: (model: string) => Found): Map<string, Found> => new Map(models.map((model) => [model, of(model)]));

/** Serves one model. What it gives is already per slot; one that serves several says 0 here and all of it in its list. */
const llamaCpp: Program = async (endpoint, models, how) => {
  const { value, unsure } = await ask(endpoint, `${endpoint.baseUrl}/props`, (answer) => "default_generation_settings" in answer, how);
  const size = tokens(record(value?.default_generation_settings).n_ctx);
  return { there: value ? true : absent(unsure), lengths: lengths(models, () => seeing(length(size, undefined, unsure), record(value?.modalities).vision)), ofLoaded: true };
};

/** No program is known to have more. */
const mostSlots = 256;
/**
 * What llama.cpp says about itself, in one answer. `slots`: how many requests at once it takes. Null when it does not say, undefined when it
 * gave no answer. The length it states is that of one slot, so this does not change it. See decision record 0016. `vision`: whether the model
 * it has loaded can be shown pictures, left out when it does not say. That is known to be a certain model only if there is no other.
 */
export async function programOffers(endpoint: ModelEndpoint, again = false): Promise<{ slots: number | null | undefined; vision?: boolean }> {
  if (endpoint.kind === "ollama" || endpoint.kind === "lmstudio") return { slots: null };
  const { value, unsure } = await ask(endpoint, `${endpoint.baseUrl}/props`, (answer) => "default_generation_settings" in answer, { guess: endpoint.kind !== "llamacpp", again });
  const slots = tokens(value?.total_slots);
  const { vision } = record(value?.modalities);
  return { slots: slots && slots <= mostSlots ? slots : unsure ? undefined : null, ...(typeof vision === "boolean" ? { vision } : {}) };
}

/** Ollama adds the usual tag to a name without one. */
const tagged = (name: unknown): string => (typeof name !== "string" ? "" : name.lastIndexOf(":") > name.lastIndexOf("/") ? name : `${name}:latest`);
const ollama: Program = async (endpoint, models, how) => {
  const { value: running, unsure } = await ask(endpoint, `${endpoint.baseUrl}/api/ps`, (answer) => Array.isArray(answer.models), how);
  if (!running) return { there: absent(unsure), lengths: lengths(models, () => length(undefined, undefined, unsure)) };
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
      const { capabilities } = shown;
      // It leaves the list out when it knows of nothing that the model can do.
      const sees = Array.isArray(capabilities) && capabilities.length ? capabilities.includes("vision") : undefined;
      found.set(model, seeing(length(size ?? (shown.remote_host ? maximum : undefined), maximum, unsure), sees));
    }
  };
  await Promise.all(Array.from({ length: Math.min(together, models.length) }, next));
  return { there: true, lengths: found };
};

/** A model in LM Studio: by its own name or by that of a loaded instance, which a person can choose. */
type Entry = { names: string[]; chats: boolean; loaded: { id: unknown; size: number | undefined }[]; maximum: number | undefined; vision: unknown };
function inLmStudio(entries: Entry[], model: string, answered: string | undefined, known: string | undefined): Found {
  const names = entries.flatMap((entry) => entry.names);
  const entry = (name: string | undefined) => entries.find((each) => name !== undefined && each.names.includes(name));
  const isLoaded = (name: string | undefined) => Boolean(entry(name)?.loaded.length);
  const listed = names.includes(model);
  const alike = nameIn(names, model);
  const hinted = nameIn(names, model, answered) ?? nameIn(names, model, known);
  // To a name that it does not list at all it answers with what is loaded.
  const loaded = entries.filter((each) => each.chats && each.loaded.length);
  const only = loaded.length === 1 ? loaded[0]?.names[0] : undefined;
  const name = listed ? model : [hinted, alike].find(isLoaded) ?? alike ?? only ?? hinted;
  const found = entry(name);
  if (name === undefined || !found) return {};
  // By the model's name any of its instances may answer, so the smallest counts, unless one was asked for or did answer.
  const named = found.loaded.filter((instance) => instance.id === (listed ? model : answered));
  const said = seeing(length(smallest(...(named.length ? named : found.loaded).map((instance) => instance.size)), found.maximum), found.vision);
  if (listed) return said;
  // The instance is gone once the model is unloaded, so it goes by the name of the model.
  return { ...called(found.names[0] as string, model, said), ...(name === answered ? {} : { weak: name === hinted || name === alike ? "alike" : "only" }) };
}
const lmStudio: Program = async (endpoint, models, how) => {
  const { value: now, unsure } = await ask(endpoint, `${endpoint.baseUrl}/api/v1/models`, (answer) => Array.isArray(answer.models), how);
  // Before version 0.4.
  const { value: before, unsure: unsureBefore } = now ? {} : await ask(endpoint, `${endpoint.baseUrl}/api/v0/models`, (answer) => Array.isArray(answer.data), how);
  if (!now && !before) return { there: absent(unsure || unsureBefore), lengths: lengths(models, () => length(undefined, undefined, unsure || unsureBefore)) };
  const entries = records(now ? now.models : before?.data).map((entry): Entry => {
    const loaded = now ? records(entry.loaded_instances).map(({ id, config }) => ({ id, size: tokens(record(config).context_length) }))
      : entry.state === "not-loaded" ? [] : [{ id: entry.id, size: tokens(entry.loaded_context_length) }];
    return { names: [now ? entry.key : entry.id, ...loaded.map(({ id }) => id)].filter((name) => typeof name === "string"), chats: !String(entry.type).startsWith("embed"), loaded, maximum: tokens(entry.max_context_length),
      vision: now ? record(entry.capabilities).vision : entry.type === "vlm" ? true : entry.type === "llm" ? false : undefined };
  });
  return { there: true, lengths: lengths(models, (model) => inLmStudio(entries, model, how.answered?.get(model), how.known?.get(model))) };
};

/** Text Generation Inference, whose length counts the prompt and the reply together, as a window does. */
const textGeneration: Program = async (endpoint, models, how) => {
  const { value, unsure } = await ask(endpoint, `${endpoint.baseUrl}/info`, (answer) => "max_total_tokens" in answer && typeof answer.model_id === "string", how);
  return { there: value ? true : absent(unsure), lengths: lengths(models, (model) => {
    const name = typeof value?.model_id === "string" ? nameIn([value.model_id], model, how.answered?.get(model) ?? how.known?.get(model)) : undefined;
    if (name === undefined) return length(undefined, undefined, unsure);
    return { ...called(name, model, length(tokens(value?.max_total_tokens), undefined)), ...(name === model || name === how.answered?.get(model) ? {} : { weak: "alike" }) };
  }) };
};

const programs = [llamaCpp, ollama, lmStudio, textGeneration];
const programOf: { [kind in ModelEndpoint["kind"]]?: Program } = { llamacpp: llamaCpp, ollama, lmstudio: lmStudio };

/**
 * What the program states about these models. `listed` is what its model list said, or undefined if that did not answer; only the rest is asked
 * for. The type of a connection is easily left as the form had it, and a format can be served by any program. So when the one that the type
 * names is not there, the others are tried; one that is only busy is left in peace. `own` is what that one has said already.
 */
export async function contextLengths(endpoint: ModelEndpoint, models: string[], listed: ReadonlyMap<string, ContextLength> | undefined, how: Omit<Asking, "guess"> = {}, said?: Said): Promise<Map<string, ContextLength>> {
  const names = [...(listed?.keys() ?? [])];
  const found: Map<string, ContextLength> = lengths(models, (model) => {
    const name = nameIn(names, model, how.answered?.get(model) ?? how.known?.get(model));
    const said = name === undefined ? undefined : listed?.get(name);
    return !listed ? { unsure: true } : name !== undefined && (said?.size ?? said?.maximum) ? called(name, model, said as ContextLength) : (said ?? {});
  });
  // A name on the list always means that model, so only a reply can say that another one answers to it.
  const settle = ({ lengths, ofLoaded }: Said, model: string): ContextLength => {
    const { weak, vision, ...said }: Found = lengths.get(model) ?? {};
    return weak && names.includes(model) ? { as: null } : weak === "only" && !listed ? {} : seeing(said, ofLoaded && !how.alone ? undefined : vision);
  };
  // The list states no more than the length, so the rest of an answer that is there already is not lost.
  if (said) for (const model of models) if (found.get(model)?.size) found.set(model, seeing(found.get(model) as ContextLength, settle(said, model).vision));
  const open = models.filter((model) => !found.get(model)?.size);
  if (!open.length) return found;
  const own = programOf[endpoint.kind];
  const answers = own ? [said ?? (await own(endpoint, open, how))] : [];
  if (!own || answers[0]?.there === false) answers.push(...(await Promise.all(programs.filter((program) => program !== own).map((program) => program(endpoint, open, { ...how, guess: true })))));
  for (const model of open) {
    const all = answers.map((answer) => settle(answer, model));
    // Once one program has shown itself, it does not matter that the address of another kind did not answer.
    const stated = all.filter((said) => said.size ?? said.maximum);
    found.set(model, (stated.length ? stated : all).reduce((before, said) => ({ ...said, ...before }), found.get(model) ?? {}));
  }
  return found;
}

/**
 * The same for the endpoint's own model. `answered` is the name that stood in its last reply, `known` what the program called it before. With
 * `again`, addresses that were missing a while ago are asked all the same. `alone`: the connection has no other model to chat with. Never
 * throws: a program that does not answer has said nothing.
 */
export async function contextLength(endpoint: ModelEndpoint, answered?: string, known?: string, again = false, alone = false): Promise<ContextLength> {
  const { model } = endpoint;
  const how: Asking = { alone, ...(again ? { again } : {}), ...(answered === undefined ? {} : { answered: new Map([[model, answered]]) }), ...(known === undefined ? {} : { known: new Map([[model, known]]) }) };
  const own = await programOf[endpoint.kind]?.(endpoint, [model], how);
  const said: ContextLength = own?.lengths.get(model) ?? {};
  // Its own program has it under this very name, so the list, which can be slow, has nothing to add. Only llama.cpp gives the maximum there.
  if (said.maximum && said.as === undefined) return said;
  const { value, silent, unsure } = await ask(endpoint, apiUrl(endpoint, endpoint.kind === "anthropic" ? "/models?limit=1000" : "/models"), (answer) => Array.isArray(answer.data));
  // Nobody is there, so there is no point in asking for more, nor in remembering that it was missing.
  if (silent && own?.there === undefined) return { unsure: true };
  const list = records(value?.data);
  const listed = new Map(list.flatMap((entry): [string, ContextLength][] => (typeof entry.id === "string" ? [[entry.id, listedLength(entry, list)]] : [])));
  return (await contextLengths(endpoint, [model], unsure ? undefined : listed, how, own)).get(model) ?? {};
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
