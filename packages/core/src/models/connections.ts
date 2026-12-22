import { type Connection, type ConnectionCustom, type ConnectionKind, type ConnectionModel, ConnectionModel as ConnectionModelSchema, type ModelRef, type ModelRoles, usualWindow } from "@newharness/protocol";
import { cacheIsConfirmed, type CatalogueEntry, contextLength, type ContextLength, contextLengths, type DiscoveredModel, type Fetch, fitLabel, listModels, type ModelEndpoint, ModelError, probeModel, type ProbeResult, purposeOf } from "@newharness/runtime";
import { notFound, UserError } from "../errors.ts";
import type { Database } from "../storage/database.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import { type SecretStore, SERVER_OWNER } from "../storage/secrets.ts";
import { readServerValue, writeServerValue } from "../storage/settings.ts";
import { bundledBudget, type BundledRuntime, type RuntimeRole } from "./bundled.ts";

export const BUNDLED_ID = "bundled";
export const windowSizes = { ...usualWindow, extended: 131_072 } as const;

/** A length is asked for again after this long, because a model can be loaded anew at any time. */
const askAgainAfter = 180_000;
/** How long a turn waits for an answer: briefly when there is an earlier one to go by. */
const waitFor = { first: 3000, again: 700 };
/** What was last heard about a model's length. */
type Heard = {
  at: number;
  /** In the program's own words, also while a refusal counts for more. */
  said: ContextLength;
  /** It was asked after a reply, when the model had to be loaded. */
  afterReply: boolean;
  /** What a refusal gave as the limit, and what the program last stated before it. */
  refused?: { limit: number; said: number | undefined };
};

type Stored = { name: string; kind: ConnectionKind; address: string; enabled: boolean; machineMemoryBytes: number | null; models: ConnectionModel[]; problem: string | null; custom: ConnectionCustom };
export type SaveConnection = { id?: string | undefined; name: string; kind: ConnectionKind; address: string; key?: string | undefined; enabled: boolean; machineMemoryBytes?: number | null | undefined; custom?: ConnectionCustom | undefined; headers?: Record<string, string> | undefined };
const usual: ConnectionCustom = { apiPath: "", modelNames: [], contextSize: null, extraBody: {} };
/** What the core itself decides about a request; an endpoint's extra fields may not replace it. */
const ownFields = ["model", "messages", "system", "stream", "stream_options", "tools", "tool_choice"];
/** Headers that belong to the connection itself or to the browser's session. */
/** What can stand in a header: printable ASCII. */
const printable = /^[\x20-\x7e]*$/;
const ownHeaders = /^(host|content-length|content-type|connection|transfer-encoding|upgrade|te|trailer|expect|keep-alive|cookie|proxy-.*|x-nh-.*)$/i;

/** What the core needs to talk to one model, resolved from a saved connection. */
export type ResolvedModel = {
  ref: ModelRef; endpoint: ModelEndpoint; info: ConnectionModel; resendReasoning: boolean; editFormat: "replace" | "whole";
  /** Connections that share a queue share a machine's one slot. */
  queueKey: string;
  /** The bundled runtime's main model is loaded only once this request's turn has come, because loading may stop another's. */
  load?: () => Promise<void>;
  /** What the bundled runtime is known to give this model at this window. */
  loadedSize?: () => number | undefined;
  shared: boolean;
};

const smaller = (size: number | null | undefined, maximum: number | null): number | null => (size ? Math.min(size, maximum ?? size) : null);
/** What is known after an answer. With `keep`, what the answer leaves out stays as it was. */
function lengthAfter(known: Partial<ConnectionModel> | undefined, { size, maximum }: ContextLength, keep: boolean): Pick<ConnectionModel, "contextSize" | "contextMaximum"> {
  const contextMaximum = maximum ?? (keep ? known?.contextMaximum : null) ?? null;
  // A model that is not loaded keeps the length it had: the program most likely loads it the same way again.
  return { contextSize: size ?? (keep || maximum ? smaller(known?.contextSize, contextMaximum) : null), contextMaximum };
}

/** `http://host:port`, without a path the user may have copied along. */
export function normaliseAddress(address: string): URL {
  const text = /^https?:\/\//i.test(address.trim()) ? address.trim() : `http://${address.trim()}`;
  if (!URL.canParse(text)) throw new UserError("invalid", "That address is not valid. Use something like http://192.168.1.20:8080.");
  const url = new URL(text);
  if (url.username || url.password) throw new UserError("invalid", "Put the key in its own field, not in the address.");
  url.pathname = url.pathname.replace(/\/+$/, "").replace(/\/v1$/, "") || "/";
  url.search = "";
  url.hash = "";
  return url;
}
export const hostPort = (url: URL): string => `${url.hostname}:${url.port || (url.protocol === "https:" ? 443 : 80)}`;

export class Connections {
  readonly #server: Database;
  readonly #userDb: (userId: string) => Database;
  readonly #secrets: SecretStore;
  readonly #bundled: BundledRuntime;
  readonly #catalogue: CatalogueEntry[];
  readonly #memoryBytes: number;
  readonly #networkFetch: (userId: string) => Fetch;
  readonly #extended: () => boolean;
  readonly #lengthChanged: (userId: string, shared: boolean) => void;
  readonly #heard = new Map<string, Heard>();
  readonly #asking = new Map<string, Promise<void>>();

  constructor(options: {
    server: Database; userDb: (userId: string) => Database; secrets: SecretStore; bundled: BundledRuntime; catalogue: CatalogueEntry[]; memoryBytes: number;
    networkFetch: (userId: string) => Fetch; extendedWindow: () => boolean; lengthChanged?: (userId: string, shared: boolean) => void;
  }) {
    this.#server = options.server;
    this.#userDb = options.userDb;
    this.#secrets = options.secrets;
    this.#bundled = options.bundled;
    this.#catalogue = options.catalogue;
    this.#memoryBytes = options.memoryBytes;
    this.#networkFetch = options.networkFetch;
    this.#extended = options.extendedWindow;
    this.#lengthChanged = options.lengthChanged ?? (() => undefined);
  }

  #db(scope: "shared" | "personal", userId: string): Database { return scope === "shared" ? this.#server : this.#userDb(userId); }
  #owner(scope: "shared" | "personal", userId: string): string { return scope === "shared" ? SERVER_OWNER : userId; }

  #describe(row: { id: unknown; version: unknown; body: unknown }, scope: "shared" | "personal", userId: string): Connection {
    const { custom = usual, ...stored } = JSON.parse(String(row.body)) as Omit<Stored, "custom"> & { custom?: ConnectionCustom };
    const id = String(row.id);
    return {
      id, version: Number(row.version), scope, ...stored, custom, hasKey: this.#secrets.get(this.#owner(scope, userId), `connection:${id}`) !== undefined,
      headerNames: Object.keys(this.#headers(this.#owner(scope, userId), id)),
      machine: stored.kind === "bundled" ? "this server" : normaliseAddress(stored.address).hostname,
    };
  }
  #headers(owner: string, id: string): Record<string, string> { return JSON.parse(this.#secrets.get(owner, `connection:${id}:headers`) ?? "{}") as Record<string, string>; }
  /** Connections this person may use, and no others. */
  list(userId: string): Connection[] {
    const shared = this.#server.all("SELECT * FROM connections ORDER BY id").map((row) => this.#describe(row as never, "shared", userId));
    const personal = userId === SERVER_OWNER ? [] : this.#userDb(userId).all("SELECT * FROM connections ORDER BY id").map((row) => this.#describe(row as never, "personal", userId));
    return [...shared, ...personal].sort((a, b) => Number(b.id === BUNDLED_ID) - Number(a.id === BUNDLED_ID));
  }
  get(userId: string, id: string): Connection {
    const found = this.list(userId).find((entry) => entry.id === id);
    if (!found) throw notFound("model connection");
    return found;
  }

  #write(scope: "shared" | "personal", userId: string, id: string, stored: Stored): void {
    const body = JSON.stringify(stored);
    this.#db(scope, userId).run("INSERT INTO connections VALUES (?, 1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET version = connections.version + 1, hash = excluded.hash, updated_at = excluded.updated_at, body = excluded.body", id, sha256(body), now(), body);
  }
  #stored(connection: Connection): Stored {
    const { name, kind, address, enabled, machineMemoryBytes, models, problem, custom } = connection;
    return { name, kind, address, enabled, machineMemoryBytes, models, problem, custom };
  }

  save(userId: string, scope: "shared" | "personal", input: SaveConnection): Connection {
    const existing = input.id ? this.get(userId, input.id) : undefined;
    if (existing && existing.scope !== scope) throw new UserError("invalid", "A connection cannot change between shared and personal. Make a new one.");
    if (input.kind === "bundled" && input.id !== BUNDLED_ID) throw new UserError("invalid", "The bundled runtime is already set up.");
    const url = input.kind === "bundled" ? undefined : normaliseAddress(input.address);
    const address = url ? url.href.replace(/\/$/, "") : "";
    const custom = input.kind === "bundled" ? usual : this.#checkCustom(input.custom ?? existing?.custom ?? usual);
    for (const [name, value] of Object.entries(input.headers ?? {})) {
      if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(name) || !printable.test(value)) throw new UserError("invalid", `"${name}" is not a usable header.`);
      if (ownHeaders.test(name)) throw new UserError("invalid", `The header ${name} is set by the server itself.`);
    }
    const key = input.key?.trim();
    // The value is not repeated in the message: it may be shown or logged.
    if (key && !printable.test(key)) throw new UserError("invalid", "The key has a line break or a character that keys cannot have. Copy it again, in one piece.");
    const id = existing?.id ?? newId();
    const secretName = `connection:${id}`;
    // A saved key belongs to the address it was entered for.
    if (existing && existing.address !== address) for (const name of [secretName, `${secretName}:headers`]) this.#secrets.delete(this.#owner(scope, userId), name);
    if (key) this.#secrets.set(this.#owner(scope, userId), secretName, key);
    if (input.headers) this.#secrets.set(this.#owner(scope, userId), `${secretName}:headers`, JSON.stringify(Object.fromEntries(Object.entries(input.headers).map(([name, value]) => [name, value.trim()]))));
    this.#write(scope, userId, id, {
      custom, name: input.name, kind: input.kind, address, enabled: input.enabled, machineMemoryBytes: input.machineMemoryBytes ?? null,
      // A window set by hand is on every model; without one they are asked again.
      models: existing && existing.address === address ? existing.models.map((model) => (custom.contextSize === existing.custom.contextSize ? model : { ...model, contextSize: custom.contextSize })) : [], problem: null,
    });
    return this.get(userId, id);
  }
  #checkCustom(custom: ConnectionCustom): ConnectionCustom {
    const path = custom.apiPath.trim().replace(/\/+$/, "");
    const apiPath = path && !path.startsWith("/") ? `/${path}` : path;
    if (apiPath && (!/^(\/[\w.~-]+)+$/.test(apiPath) || /\/\.\.?(\/|$)/.test(apiPath))) throw new UserError("invalid", "The API path is not usable. It looks like /v1 or /api/v3.");
    const taken = Object.keys(custom.extraBody).find((name) => ownFields.includes(name));
    if (taken) throw new UserError("invalid", `The server sets "${taken}" itself, so it cannot be an extra field.`);
    if (JSON.stringify(custom.extraBody).length > 20_000) throw new UserError("invalid", "The extra fields are too long.");
    return { ...custom, apiPath, modelNames: [...new Set(custom.modelNames.map((name) => name.trim()).filter(Boolean))] };
  }
  delete(userId: string, id: string): void {
    const connection = this.get(userId, id);
    if (id === BUNDLED_ID) throw new UserError("refused", "The bundled runtime cannot be removed. You can switch it off.");
    this.#db(connection.scope, userId).run("DELETE FROM connections WHERE id = ?", id);
    for (const name of [`connection:${id}`, `connection:${id}:headers`]) this.#secrets.delete(this.#owner(connection.scope, userId), name);
    if (connection.scope === "shared") {
      const roles = this.roles();
      this.setRoles(Object.fromEntries(Object.entries(roles).map(([role, ref]) => [role, ref?.connectionId === id ? null : ref])));
    }
  }

  ensureBundled(): void {
    if (this.#bundled.available && !this.#server.get("SELECT 1 AS one FROM connections WHERE id = ?", BUNDLED_ID)) {
      this.#write("shared", "", BUNDLED_ID, { name: "Bundled runtime", kind: "bundled", address: "", enabled: true, machineMemoryBytes: null, models: [], problem: null, custom: usual });
    }
  }

  #catalogueEntry(model: string): CatalogueEntry | undefined { const file = model.split("/").at(-1); return this.#catalogue.find((entry) => entry.file === file); }
  fitFor(entry: Pick<CatalogueEntry, "bytes" | "kvBytesPer1kTokens">, connection?: Connection) {
    const plan = connection?.machineMemoryBytes
      // On a Mac the GPU may use about three quarters of memory, of which a fifth is left for the utility model and headroom.
      ? { mainBytes: connection.machineMemoryBytes * 0.53, headroomBytes: connection.machineMemoryBytes * 0.11 }
      : bundledBudget(this.#memoryBytes);
    return { ...fitLabel(entry, windowSizes.agent, plan.mainBytes, plan.headroomBytes), budgetBytes: plan.mainBytes };
  }
  #describeModel(connection: Connection, id: string, purpose: "chat" | "embedding", said?: ContextLength): ConnectionModel {
    const known = connection.models.find((model) => model.id === id);
    const entry = this.#catalogueEntry(id);
    // An answer that leaves the length out ends an earlier one. A program that is busy or still loading has not answered.
    const { contextSize, contextMaximum } = lengthAfter(known, said ?? {}, !said || said.unsure === true);
    const pinned = connection.kind === "bundled" || (connection.kind === "llamacpp" && connection.machineMemoryBytes !== null);
    return ConnectionModelSchema.parse({
      hidden: false, tools: null, reasoning: null, vision: entry?.capabilities.vision ?? false, sampling: entry?.sampling ?? {}, detail: "",
      ...known, contextSize: connection.custom.contextSize ?? contextSize, contextMaximum, id, purpose: entry?.roles.includes("embedding") ? "embedding" : purpose, measured: pinned && entry?.kvBytesPer1kTokens != null,
      cache: cacheIsConfirmed(connection.kind) ? "confirmed" : "not confirmed", fit: pinned && entry ? this.fitFor(entry, connection) : null,
    });
  }

  /** Text from a backend or a library, without this connection's own secrets should they be quoted in it. */
  #withoutSecrets(userId: string, connection: Connection, text: string): string {
    const owner = this.#owner(connection.scope, userId);
    const secrets = [this.#secrets.get(owner, `connection:${connection.id}`), ...Object.values(this.#headers(owner, connection.id))];
    return secrets.reduce<string>((clean, secret) => (secret && secret.length > 3 ? clean.replaceAll(secret, "[hidden]") : clean), text);
  }
  /** What a request to this connection depends on, secrets included. */
  #target(userId: string, { id, scope, kind, address, custom }: Connection): string {
    const owner = this.#owner(scope, userId);
    return sha256(JSON.stringify([kind, address, custom, this.#secrets.get(owner, `connection:${id}`), this.#headers(owner, id)]));
  }
  /** Asks the backend what it has. A failure is recorded on the connection, not thrown. */
  async refresh(userId: string, id: string): Promise<Connection> {
    const connection = this.get(userId, id);
    const asked = this.#target(userId, connection);
    let problem: string | null = null;
    let models = connection.models;
    let said: Map<string, ContextLength> | undefined;
    try {
      const named: DiscoveredModel[] = connection.custom.modelNames.map((name) => ({ id: name, purpose: purposeOf(name) }));
      let listed = true;
      const found: DiscoveredModel[] = connection.kind === "bundled"
        ? this.#bundled.files().map((file) => ({ id: file.name, purpose: purposeOf(file.name) }))
        // An endpoint that cannot list its models still works when they were named by hand.
        : await listModels(this.#endpoint(userId, connection, "", this.#networkFetch(userId))).catch((error: unknown) => { if (named.length && error instanceof ModelError && error.code !== "unreachable") { listed = false; return []; } throw error; });
      const offered = [...found, ...named.filter((entry) => !found.some((model) => model.id === entry.id))];
      if (connection.kind !== "bundled") {
        said = new Map(offered.map((model) => [model.id, model.length ?? (listed ? {} : { unsure: true as const })]));
        // With a length set by hand there is nothing more to ask.
        if (connection.custom.contextSize === null) said = new Map([...said, ...(await contextLengths(this.#endpoint(userId, connection, "", this.#networkFetch(userId)), offered.filter((model) => model.purpose === "chat").map((model) => model.id), said, true))]);
      }
      models = offered.map((model) => this.#describeModel(connection, model.id, model.purpose, said?.get(model.id)));
      if (!models.length) problem = connection.kind === "bundled" ? "No model files yet. Download one, or copy a .gguf file into the models volume." : "The backend answered but offers no models. Load one there first.";
    } catch (error) {
      const said = this.#withoutSecrets(userId, connection, error instanceof Error ? error.message : String(error));
      problem = error instanceof ModelError && error.code === "refused" ? `${connection.machine} did not list its models: ${said}` : `Could not reach ${connection.machine}: ${said}`;
    }
    // It may have been changed or deleted while the backend was thinking. Then this answer is about something else.
    const latest = this.get(userId, id);
    if (this.#target(userId, latest) !== asked) return latest;
    for (const [model, length] of said ?? []) {
      const key = `${asked} ${model}`;
      // Forgets what a refusal gave, because the program may have been started anew since. Without an answer it still counts.
      const refused = length.unsure && !length.size ? this.#heard.get(key)?.refused : undefined;
      this.#heard.set(key, { at: Date.now(), said: length, afterReply: false, ...(refused ? { refused } : {}) });
    }
    // What was learned or chosen about a model meanwhile is kept.
    const chosen = models.map((model) => { const now = latest.models.find((entry) => entry.id === model.id); const before = connection.models.find((entry) => entry.id === model.id); return now && JSON.stringify(now) !== JSON.stringify(before) ? now : model; });
    this.#write(latest.scope, userId, id, { ...this.#stored(latest), models: chosen, problem });
    return this.get(userId, id);
  }

  #endpoint(userId: string, connection: Connection, model: string, fetch: Fetch): ModelEndpoint {
    const key = this.#secrets.get(this.#owner(connection.scope, userId), `connection:${connection.id}`);
    return { connection: connection.id, kind: connection.kind, baseUrl: connection.kind === "bundled" ? "http://model" : connection.address.replace(/\/$/, ""), model, fetch, ...(key ? { key } : {}),
      ...(connection.custom.apiPath ? { apiPath: connection.custom.apiPath } : {}), extraBody: connection.custom.extraBody, headers: this.#headers(this.#owner(connection.scope, userId), connection.id) };
  }

  /** Resolves a saved choice to something that can be called, loading a bundled model when needed. */
  async resolve(userId: string, ref: ModelRef, role: RuntimeRole = "main", window: number = this.#extended() ? windowSizes.extended : windowSizes.agent): Promise<ResolvedModel> {
    const connection = this.get(userId, ref.connectionId);
    if (!connection.enabled) throw new UserError("unavailable", `The model connection "${connection.name}" is switched off. Choose another model.`);
    const info = connection.models.find((model) => model.id === ref.model) ?? this.#describeModel(connection, ref.model, "chat");
    const sizes = { main: window, utility: 16_384, embedding: 8192 };
    const later = connection.kind === "bundled" && role === "main";
    const notLoaded: Fetch = () => Promise.reject(new Error("the model is not loaded yet"));
    const fetch = later ? notLoaded : connection.kind === "bundled" ? await this.#bundled.ensure(role, ref.model, sizes[role]) : this.#networkFetch(userId);
    const endpoint = this.#endpoint(userId, connection, ref.model, fetch);
    return {
      ref, endpoint, info,
      ...(later ? { load: async () => { endpoint.fetch = await this.#bundled.ensure(role, ref.model, sizes[role]); }, loadedSize: () => this.#bundled.contextSize(ref.model, sizes[role]) } : {}), shared: connection.scope === "shared",
      resendReasoning: this.#catalogueEntry(ref.model)?.resendReasoning ?? info.reasoning ?? false,
      editFormat: this.#catalogueEntry(ref.model)?.editFormat ?? "whole",
      queueKey: connection.kind === "bundled" ? `bundled:${role}` : normaliseAddress(connection.address).host,
    };
  }

  updateModel(userId: string, ref: ModelRef, change: Partial<ConnectionModel>): ConnectionModel {
    const connection = this.get(userId, ref.connectionId);
    const next = { ...this.#describeModel(connection, ref.model, "chat"), ...change };
    const models = connection.models.some((model) => model.id === ref.model) ? connection.models.map((model) => (model.id === ref.model ? next : model)) : [...connection.models, next];
    this.#write(connection.scope, userId, connection.id, { ...this.#stored(connection), models });
    return next;
  }
  /** A real round trip. `turn` gives the model's place in the queue, like any other request's. */
  async probe(userId: string, ref: ModelRef, turn: (model: ResolvedModel, work: () => Promise<void>) => Promise<void>, signal?: AbortSignal): Promise<ConnectionModel> {
    const connection = this.get(userId, ref.connectionId);
    if (!connection.models.some((model) => model.id === ref.model) && !connection.custom.modelNames.includes(ref.model)) throw new UserError("not-found", "That model is not on this connection's list. Refresh the list, or add its name by hand.");
    const model = await this.resolve(userId, ref);
    let result: ProbeResult | undefined;
    try { await turn(model, async () => { result = await probeModel(model.endpoint, signal); }); } catch (error) {
      if (error instanceof UserError) throw error;
      throw new UserError("unavailable", `The test did not work: ${this.#withoutSecrets(userId, connection, error instanceof Error ? error.message : String(error))}`);
    }
    if (!result) throw new UserError("unavailable", "The test did not finish.");
    // The model is loaded now, so its program can say with what length.
    if (connection.custom.contextSize === null) await this.#askLength(userId, model, true);
    return this.updateModel(userId, ref, { tools: result.tools, reasoning: result.reasoning, detail: result.detail });
  }
  /**
   * How much this model takes, asked again when the last answer is old. A turn waits for the answer only briefly:
   * a late one is still noted, and counts from the next step on.
   */
  async learnContextSize(userId: string, model: ResolvedModel): Promise<number | undefined> {
    const { contextSize: byHand } = this.get(userId, model.ref.connectionId).custom;
    if (byHand !== null) return byHand;
    const key = this.#lengthKey(userId, model.ref);
    const last = this.#heard.get(key);
    if (this.#asking.has(key) || !last || Date.now() - last.at > askAgainAfter) {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<void>((resolve) => { timer = setTimeout(resolve, this.lengthOf(userId, model.ref)?.size ? waitFor.again : waitFor.first); });
      await Promise.race([this.#askLength(userId, model, false), late]);
      clearTimeout(timer);
    }
    // One that is no longer on the list has only what was heard just now.
    const heard = this.#heard.get(key);
    return this.lengthOf(userId, model.ref)?.size ?? heard?.refused?.limit ?? heard?.said.size;
  }
  /** Asks once more after a reply, when the program had not said how it loads the model. */
  async learnAfterReply(userId: string, model: ResolvedModel): Promise<void> {
    if (this.get(userId, model.ref.connectionId).custom.contextSize !== null) return;
    const last = this.#heard.get(this.#lengthKey(userId, model.ref));
    if (last && !last.said.size && !last.afterReply) await this.#askLength(userId, model, true);
  }
  /** Takes the limit from a refusal. The program knows best, except where the person has set a length. */
  learnFromRefusal(userId: string, model: ResolvedModel, limit: number): void {
    if (this.get(userId, model.ref.connectionId).custom.contextSize !== null) return;
    const key = this.#lengthKey(userId, model.ref);
    const last = this.#heard.get(key);
    // After an earlier refusal the known length is that one's limit, not what the program states.
    const said = last?.said.size ?? (last?.refused ? last.refused.said : this.lengthOf(userId, model.ref)?.size);
    this.#heard.set(key, { at: Date.now(), said: last?.said ?? {}, afterReply: true, refused: { limit, said } });
    this.#noteLength(userId, model.ref, { size: limit });
  }
  /** What is known without asking. Nothing for a model whose connection is gone or has no address to ask. */
  lengthOf(userId: string, ref: ModelRef): { size: number | undefined; maximum: number | undefined } | undefined {
    const connection = this.list(userId).find((entry) => entry.id === ref.connectionId);
    if (!connection?.address) return undefined;
    const model = connection.models.find((entry) => entry.id === ref.model);
    return { size: connection.custom.contextSize ?? model?.contextSize ?? undefined, maximum: model?.contextMaximum ?? undefined };
  }
  #lengthKey(userId: string, ref: ModelRef): string { return `${this.#target(userId, this.get(userId, ref.connectionId))} ${ref.model}`; }
  #askLength(userId: string, model: ResolvedModel, afterReply: boolean): Promise<void> {
    const key = this.#lengthKey(userId, model.ref);
    const under = this.#asking.get(key);
    if (under) return under;
    const asking = contextLength(model.endpoint).then((said) => {
      // About a connection that has changed meanwhile it says nothing.
      if (this.#lengthKey(userId, model.ref) !== key) return;
      const refused = this.#heard.get(key)?.refused;
      // A program that still says what it said when it refused is still wrong, and one that says nothing has not changed its mind.
      const holds = refused && (said.size === undefined || said.size === refused.said) ? refused : undefined;
      this.#heard.set(key, { at: Date.now(), said, afterReply, ...(holds ? { refused: holds } : {}) });
      this.#noteLength(userId, model.ref, holds ? { ...said, size: holds.limit } : said);
    }).catch(() => undefined /* the connection was removed, or the server is closing */).finally(() => this.#asking.delete(key));
    this.#asking.set(key, asking);
    return asking;
  }
  #noteLength(userId: string, ref: ModelRef, said: ContextLength): void {
    const connection = this.get(userId, ref.connectionId);
    const listed = connection.models.find((entry) => entry.id === ref.model);
    // A model that is no longer offered is not put back on the list, and a length set by hand stays.
    if (!listed || connection.custom.contextSize !== null) return;
    const { contextSize, contextMaximum } = lengthAfter(listed, said, true);
    if (contextSize === listed.contextSize && contextMaximum === (listed.contextMaximum ?? null)) return;
    this.updateModel(userId, ref, { contextSize, contextMaximum });
    this.#lengthChanged(userId, connection.scope === "shared");
  }

  noteSize(userId: string, ref: ModelRef, contextSize: number): void {
    const listed = this.get(userId, ref.connectionId).models.find((model) => model.id === ref.model);
    if (listed && listed.contextSize !== contextSize) this.updateModel(userId, ref, { contextSize });
  }

  roles(): ModelRoles { return readServerValue<ModelRoles>(this.#server, "roles", { main: null, utility: null, embedding: null }); }
  setRoles(change: { [K in keyof ModelRoles]?: ModelRoles[K] | undefined }): ModelRoles {
    const next = { ...this.roles(), ...Object.fromEntries(Object.entries(change).filter(([, value]) => value !== undefined)) } as ModelRoles;
    writeServerValue(this.#server, "roles", next);
    return next;
  }
  /** What a new conversation uses when the user does not choose: the main role, else anything that can chat. */
  defaultModel(userId: string): ModelRef | undefined {
    const main = this.roles().main;
    if (main) return main;
    for (const connection of this.list(userId)) {
      const model = connection.enabled && connection.models.find((entry) => entry.purpose === "chat" && !entry.hidden);
      if (model) return { connectionId: connection.id, model: model.id };
    }
    return undefined;
  }
  /** Every switched-on address, for the network helper's allow list. */
  addresses(userIds: string[]): string[] {
    const all = [this.#server, ...userIds.map((id) => this.#userDb(id))].flatMap((db) => db.all("SELECT body FROM connections"));
    return [...new Set(all.map((row) => JSON.parse(String(row.body)) as Stored).filter((c) => c.enabled && c.kind !== "bundled").map((c) => hostPort(normaliseAddress(c.address))))];
  }
}
