import { builtInEngine, type Connection, type ConnectionCustom, type ConnectionKind, type ConnectionModel, ConnectionModel as ConnectionModelSchema, type ModelRef, type ModelRoles, usualWindow } from "@newharness/protocol";
import { cacheIsConfirmed, contextLength, type ContextLength, contextLengths, type DiscoveredModel, type Fetch, listModels, type ModelEndpoint, ModelError, probeModel, type ProbeResult, programOffers, purposeOf, sameModelName } from "@newharness/runtime";
import { notFound, UserError } from "../errors.ts";
import type { Database } from "../storage/database.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import { type SecretStore, SERVER_OWNER } from "../storage/secrets.ts";
import { readServerValue, writeServerValue } from "../storage/settings.ts";
import { checkHeader, isHeaderValue } from "../web/headers.ts";

/** What is assumed while a program does not say how much its model takes. */
export const windowSizes = { ...usualWindow, extended: 131_072 } as const;
/** The window a conversation has: all that the program says is in force, or else the usual size, within what the model could do at most. */
export const windowOf = (usual: number, known: { size?: number | undefined; maximum?: number | undefined } | undefined): number => known?.size ?? Math.min(usual, known?.maximum ?? Number.POSITIVE_INFINITY);

/** A length is asked for again after this long, because a model can be loaded anew at any time. */
const askAgainAfter = 180_000;
/** A page that is being looked at may ask again after this long. */
const lookAgainAfter = 10_000;
/** A name in a reply that led nowhere is looked up again after an hour, or after a minute if the program gave no answer. */
const nameAgainAfter = { known: 3_600_000, silent: 60_000 };
/** With more names than this that led nowhere, the names in its replies are of no use here. */
const mostNames = 8;
/** How long a turn waits for an answer: briefly when there is an earlier one to go by. */
const waitFor = { first: 3000, again: 700 };
/** A program that says nothing for this long counts as away. */
const answersWithin = 5000;
/** What was last heard about a model's length. */
type Heard = {
  at: number;
  /** In the program's own words, also while a refusal counts for more. */
  said: ContextLength;
  /** It was asked after a reply, when the model had to be loaded. */
  afterReply: boolean;
  /** The name in the last reply. The next question is asked with it. */
  replied?: string | undefined;
  /** The name that `said` was found with. Another one in a reply means that another model may have answered. */
  under?: string | undefined;
  /** Names in replies that led nowhere, and until when they are not looked up again. */
  passed?: ReadonlyMap<string, number>;
  /** What a refusal gave as the limit, and what the program last stated before it. */
  refused?: { limit: number; said: number | undefined };
};

type Stored = { name: string; kind: ConnectionKind; address: string; enabled: boolean; models: ConnectionModel[]; problem: string | null; offeredAtOnce: number | null; custom: ConnectionCustom };
export type SaveConnection = { id?: string | undefined; name: string; kind: ConnectionKind; address: string; key?: string | undefined; enabled: boolean; custom?: ConnectionCustom | undefined; headers?: Record<string, string> | undefined };
const usual: ConnectionCustom = { apiPath: "", modelNames: [], contextSize: null, extraBody: {} };
const noRoles: ModelRoles = { main: null, utility: null, embedding: null, transcription: null, speech: null };
/** What the core itself decides about a request; an endpoint's extra fields may not replace it. */
const ownFields = ["model", "messages", "system", "stream", "stream_options", "tools", "tool_choice"];

/** What the core needs to talk to one model, resolved from a saved connection. */
export type ResolvedModel = {
  ref: ModelRef; endpoint: ModelEndpoint; info: ConnectionModel; resendReasoning: boolean;
  /** Connections that share a queue share a machine, which serves one person at a time. */
  queueKey: string;
};

/** The length a person set: for this model alone, or else for every model of the connection. Null when the program is to say. */
const byHand = ({ custom, models }: Pick<Connection, "custom" | "models">, model: string): number | null => models.find((entry) => entry.id === model)?.contextByHand ?? custom.contextSize;

const smaller = (size: number | null | undefined, maximum: number | null): number | null => (size ? Math.min(size, maximum ?? size) : null);
/** What is known after an answer. With `keep`, what the answer leaves out stays as it was. */
function lengthAfter(before: Partial<ConnectionModel> | undefined, { size, maximum, as }: ContextLength, keep: boolean): Pick<ConnectionModel, "contextSize" | "contextMaximum" | "listedAs"> {
  const listedAs = (size || maximum || !keep || as === null ? as : before?.listedAs) ?? null;
  // Once another model answers to the name, what was known about the first one no longer holds.
  const known = before?.listedAs && before.listedAs !== listedAs ? undefined : before;
  const contextMaximum = maximum ?? (keep ? known?.contextMaximum : null) ?? null;
  // A model that is not loaded keeps the length it had: the program most likely loads it the same way again.
  return { contextSize: size ?? (keep || maximum ? smaller(known?.contextSize, contextMaximum) : null), contextMaximum, listedAs };
}

/** Whether it sees: as the person set it, or else as the program says. One that says nothing changes nothing. */
const seesAfter = (before: ConnectionModel | undefined, { vision }: ContextLength): boolean => (before?.visionSet ? before.vision : vision ?? before?.vision ?? false);
/** The only model to chat with among those listed and those entered by hand. Undefined when there are several. */
function onlyChat(listed: readonly { id: string; purpose: ConnectionModel["purpose"] }[], { modelNames }: ConnectionCustom): string | undefined {
  const chats = new Set([...listed.filter((model) => model.purpose === "chat").map((model) => model.id), ...modelNames.filter((name) => purposeOf(name) === "chat")]);
  return chats.size === 1 ? [...chats][0] : undefined;
}

/** The name counts as looked up only if there was an answer. */
const foundWith = (said: ContextLength, name: string | undefined): string | undefined => (said.unsure && !said.size && !said.maximum ? undefined : name);

const nameKey = ({ connectionId, model }: ModelRef): string => `${connectionId} ${model}`;
/** The name asked for, where the program only writes it a little differently. */
const heardAs = ({ model }: ModelRef, name: string): string => (sameModelName(name, model) ? model : name);

/** What the person set, but never more than the program says it takes. */
const together = ({ custom, offeredAtOnce }: Pick<Stored, "custom" | "offeredAtOnce">): number => Math.min(custom.requestsAtOnce ?? 1, offeredAtOnce ?? Number.POSITIVE_INFINITY);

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
  readonly #networkFetch: (userId: string) => Fetch;
  readonly #lengthChanged: (userId: string, shared: boolean) => void;
  readonly #atOnceChanged: (connectionId: string, queueKey: string, atOnce: number) => void;
  readonly #heard = new Map<string, Heard>();
  readonly #asking = new Map<string, Promise<void>>();
  /** The name that was last heard in a reply or a test, by connection and model. */
  readonly #names = new Map<string, string>();
  /** When a page last had a program asked. */
  readonly #looked = new Map<string, number>();

  constructor(options: {
    server: Database; userDb: (userId: string) => Database; secrets: SecretStore; networkFetch: (userId: string) => Fetch; lengthChanged?: (userId: string, shared: boolean) => void;
    /** Told after every change of a connection, so that waiting requests can start. */
    atOnceChanged?: (connectionId: string, queueKey: string, atOnce: number) => void;
  }) {
    this.#server = options.server;
    this.#userDb = options.userDb;
    this.#secrets = options.secrets;
    this.#networkFetch = options.networkFetch;
    this.#lengthChanged = options.lengthChanged ?? (() => undefined);
    this.#atOnceChanged = options.atOnceChanged ?? (() => undefined);
  }

  #db(scope: "shared" | "personal", userId: string): Database { return scope === "shared" ? this.#server : this.#userDb(userId); }
  #owner(scope: "shared" | "personal", userId: string): string { return scope === "shared" ? SERVER_OWNER : userId; }

  #describe(row: { id: unknown; version: unknown; body: unknown }, scope: "shared" | "personal", userId: string): Connection {
    // The defaults are for connections saved by an earlier version.
    const { custom = usual, offeredAtOnce = null, name, kind, address, enabled, models, problem } = JSON.parse(String(row.body)) as Omit<Stored, "custom" | "offeredAtOnce"> & Partial<Stored>;
    const id = String(row.id);
    return {
      id, version: Number(row.version), scope, name, kind, address, enabled, problem,
      // Before it was noted who set it, only a person could say that a model sees.
      models: models.map((model) => ({ ...model, visionSet: (model as Partial<ConnectionModel>).visionSet ?? model.vision })),
      offeredAtOnce, custom, hasKey: this.#secrets.get(this.#owner(scope, userId), `connection:${id}`) !== undefined,
      headerNames: Object.keys(this.#headers(this.#owner(scope, userId), id)),
      machine: normaliseAddress(address).hostname,
    };
  }
  #headers(owner: string, id: string): Record<string, string> { return JSON.parse(this.#secrets.get(owner, `connection:${id}:headers`) ?? "{}") as Record<string, string>; }
  /** Connections this person may use, and no others. */
  list(userId: string): Connection[] {
    const shared = this.#server.all("SELECT * FROM connections ORDER BY id").map((row) => this.#describe(row as never, "shared", userId));
    const personal = userId === SERVER_OWNER ? [] : this.#userDb(userId).all("SELECT * FROM connections ORDER BY id").map((row) => this.#describe(row as never, "personal", userId));
    return [...shared, ...personal];
  }
  get(userId: string, id: string): Connection {
    const found = this.list(userId).find((entry) => entry.id === id);
    if (!found) throw notFound("model connection");
    return found;
  }

  #write(scope: "shared" | "personal", userId: string, id: string, stored: Stored): void {
    const body = JSON.stringify(stored);
    this.#db(scope, userId).run("INSERT INTO connections VALUES (?, 1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET version = connections.version + 1, hash = excluded.hash, updated_at = excluded.updated_at, body = excluded.body", id, sha256(body), now(), body);
    this.#atOnceChanged(id, normaliseAddress(stored.address).host, together(stored));
  }
  #stored(connection: Connection): Stored {
    const { name, kind, address, enabled, models, problem, offeredAtOnce, custom } = connection;
    return { name, kind, address, enabled, models, problem, offeredAtOnce, custom };
  }

  save(userId: string, scope: "shared" | "personal", input: SaveConnection): Connection {
    const existing = input.id ? this.get(userId, input.id) : undefined;
    if (existing && existing.scope !== scope) throw new UserError("invalid", "A connection cannot change between shared and personal. Make a new one.");
    const address = normaliseAddress(input.address).href.replace(/\/$/, "");
    const custom = this.#checkCustom(input.custom ?? existing?.custom ?? usual);
    for (const [name, value] of Object.entries(input.headers ?? {})) checkHeader(name, value);
    const key = input.key?.trim();
    // The value is not repeated in the message: it may be shown or logged.
    if (key && !isHeaderValue(key)) throw new UserError("invalid", "The key has a line break or a character that keys cannot have. Copy it again, in one piece.");
    const id = existing?.id ?? newId();
    const secretName = `connection:${id}`;
    // A saved key belongs to the address it was entered for.
    if (existing && existing.address !== address) for (const name of [secretName, `${secretName}:headers`]) this.#secrets.delete(this.#owner(scope, userId), name);
    if (key) this.#secrets.set(this.#owner(scope, userId), secretName, key);
    if (input.headers) this.#secrets.set(this.#owner(scope, userId), `${secretName}:headers`, JSON.stringify(Object.fromEntries(Object.entries(input.headers).map(([name, value]) => [name, value.trim()]))));
    this.#write(scope, userId, id, {
      custom, name: input.name, kind: input.kind, address, enabled: input.enabled,
      // A window set by hand is on every model that has none of its own; without one they are asked again.
      models: existing && existing.address === address ? existing.models.map((model) => (model.contextByHand || custom.contextSize === existing.custom.contextSize ? model : { ...model, contextSize: custom.contextSize })) : [], problem: null,
      offeredAtOnce: existing?.address === address ? existing.offeredAtOnce : null,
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
    // One is the usual, so it is not kept as something set.
    const { requestsAtOnce = 1, programAddress = "", ...others } = custom;
    const program = programAddress.trim() && normaliseAddress(programAddress).href.replace(/\/$/, "");
    return { ...others, ...(requestsAtOnce > 1 ? { requestsAtOnce } : {}), ...(program ? { programAddress: program } : {}), apiPath, modelNames: [...new Set(custom.modelNames.map((name) => name.trim()).filter(Boolean))] };
  }
  delete(userId: string, id: string): void {
    const connection = this.get(userId, id);
    this.#db(connection.scope, userId).run("DELETE FROM connections WHERE id = ?", id);
    for (const name of [`connection:${id}`, `connection:${id}:headers`]) this.#secrets.delete(this.#owner(connection.scope, userId), name);
    if (connection.scope === "shared") this.#clearRoles(id);
  }

  /** Removes the engine that was part of earlier versions, from the shared connections or one person's. */
  removeEngine(userId?: string): void {
    const db = userId === undefined ? this.#server : this.#userDb(userId);
    for (const row of db.all("SELECT id, body FROM connections")) {
      const id = String(row.id);
      if (id !== builtInEngine && (JSON.parse(String(row.body)) as { kind: string }).kind !== "bundled") continue;
      db.run("DELETE FROM connections WHERE id = ?", id);
      for (const name of [`connection:${id}`, `connection:${id}:headers`]) this.#secrets.delete(userId ?? SERVER_OWNER, name);
      if (userId === undefined) this.#clearRoles(id);
    }
  }
  #clearRoles(connectionId: string): void { this.setRoles(Object.fromEntries(Object.entries(this.roles()).map(([role, ref]) => [role, ref?.connectionId === connectionId ? null : ref]))); }
  /**
   * The model a conversation goes on with: its own or, if that was in the engine of earlier versions, the server's default. A connection
   * that somebody removed is not replaced like this, because its text would then go to a machine nobody chose.
   */
  inUse(userId: string, ref: ModelRef): ModelRef {
    if (ref.connectionId !== builtInEngine) return ref;
    const model = this.defaultModel(userId);
    if (!model) throw new UserError("unavailable", "The model used here was built into an earlier version of the server and is gone. Add a model in Settings, under Models, or ask your administrator to, and try again.");
    return model;
  }

  #describeModel(connection: Connection, id: string, said?: ContextLength): ConnectionModel {
    const known = connection.models.find((model) => model.id === id);
    // An answer that leaves the length out ends an earlier one. A program that is busy or still loading has not answered.
    const { contextSize, contextMaximum, listedAs } = lengthAfter(known, said ?? {}, !said || said.unsure === true);
    return ConnectionModelSchema.parse({
      hidden: false, tools: null, reasoning: null, visionSet: false, sampling: {}, detail: "",
      ...known, vision: seesAfter(known, said ?? {}), contextSize: known?.contextByHand ?? connection.custom.contextSize ?? contextSize, contextMaximum, listedAs, id, purpose: purposeOf(id), cache: cacheIsConfirmed(connection.kind) ? "confirmed" : "not confirmed",
    });
  }

  /** Text from a backend or a library, without this connection's own secrets should they be quoted in it. */
  #withoutSecrets(userId: string, connection: Connection, text: string): string {
    const owner = this.#owner(connection.scope, userId);
    const secrets = [this.#secrets.get(owner, `connection:${connection.id}`), ...Object.values(this.#headers(owner, connection.id))];
    return secrets.reduce<string>((clean, secret) => (secret && secret.length > 3 ? clean.replaceAll(secret, "[hidden]") : clean), text);
  }
  /** This connection and what a request to it depends on, secrets included. Another one to the same program learns for itself. */
  #target(userId: string, { id, scope, kind, address, custom: { requestsAtOnce: _, ...custom } }: Connection): string {
    const owner = this.#owner(scope, userId);
    return sha256(JSON.stringify([id, kind, address, custom, this.#secrets.get(owner, `connection:${id}`), this.#headers(owner, id)]));
  }
  /** What the program offers, or undefined where it cannot list its models and they were named by hand. Such an endpoint still works. */
  async #listed(endpoint: ModelEndpoint, connection: Connection): Promise<DiscoveredModel[] | undefined> {
    return listModels(endpoint).catch((error: unknown) => { if (connection.custom.modelNames.length && error instanceof ModelError && error.code !== "unreachable") return undefined; throw error; });
  }
  /** Whether the program of this model can be reached: it lists its models in time, or it does not list them but their names were entered by hand. */
  async answers(userId: string, ref: ModelRef): Promise<boolean> {
    const connection = this.list(userId).find((entry) => entry.id === ref.connectionId);
    if (!connection?.enabled) return false;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<boolean>((resolve) => { timer = setTimeout(resolve, answersWithin, false); });
    try { return await Promise.race([this.#listed(this.#endpoint(userId, connection, ""), connection).then(() => true, () => false), late]); } finally { clearTimeout(timer); }
  }
  /** `answered` are the names in the last replies, by model. */
  async #lengths(userId: string, connection: Connection, models: string[], list: DiscoveredModel[] | undefined, answered: ReadonlyMap<string, string>, again = false): Promise<Map<string, ContextLength>> {
    const known = new Map(connection.models.flatMap((model): [string, string][] => (model.listedAs ? [[model.id, model.listedAs]] : [])));
    const endpoint = this.#asks(userId, connection, "");
    // The program has its own list, under its own names. The gateway's would only say that it knows these models.
    const own = connection.custom.programAddress ? await listModels(endpoint).catch(() => undefined) : list;
    return contextLengths(endpoint, models, own && new Map(own.map((model) => [model.id, model.length ?? {}])), { again, answered, known, alone: onlyChat(list ?? [], connection.custom) !== undefined });
  }
  #replied(target: string, models: readonly { id: string }[]): ReadonlyMap<string, string> {
    return new Map(models.flatMap(({ id }): [string, string][] => { const name = this.#heard.get(`${target} ${id}`)?.replied; return name === undefined ? [] : [[id, name]]; }));
  }
  /** Asks the backend what it has. A failure is recorded on the connection, not thrown. */
  async refresh(userId: string, id: string): Promise<Connection> {
    const connection = this.get(userId, id);
    const asked = this.#target(userId, connection);
    let problem: string | null = null;
    let models = connection.models;
    let said: Map<string, ContextLength> | undefined;
    let offered: number | null | undefined;
    const replied = this.#replied(asked, connection.models);
    try {
      const named: DiscoveredModel[] = connection.custom.modelNames.map((name) => ({ id: name, purpose: purposeOf(name) }));
      const endpoint = this.#endpoint(userId, connection, "");
      const list = await this.#listed(endpoint, connection);
      const asking = programOffers(endpoint, true);
      const all = [...(list ?? []), ...named.filter((entry) => !list?.some((model) => model.id === entry.id))];
      said = new Map(all.map((model) => [model.id, model.length ?? (list ? {} : { unsure: true as const })]));
      const answers = await this.#lengths(userId, connection, all.filter((model) => model.purpose === "chat").map((model) => model.id), list, replied, true);
      for (const [model, answer] of answers) {
        const { size: _, maximum: _most, ...others } = answer;
        // With a length set by hand for all of them, only the rest of the answer is of use.
        said.set(model, connection.custom.contextSize === null ? answer : { ...said.get(model), ...others });
      }
      const { slots, vision } = await asking;
      offered = slots;
      // Said of the one model that the program has loaded. What it said of a model by its name counts for more.
      const only = onlyChat(list ?? [], connection.custom);
      if (only !== undefined && vision !== undefined) said.set(only, { vision, ...said.get(only) });
      models = all.map((model) => this.#describeModel(connection, model.id, said?.get(model.id)));
      if (!models.length) problem = "The backend answered but offers no models. Load one there first.";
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
      const before = this.#heard.get(key);
      const refused = length.unsure && !length.size ? before?.refused : undefined;
      this.#heard.set(key, { at: Date.now(), said: length, afterReply: false, replied: before?.replied, under: foundWith(length, replied.get(model)), ...(refused ? { refused } : {}) });
    }
    // What was learned or chosen about a model meanwhile is kept.
    const chosen = models.map((model) => { const now = latest.models.find((entry) => entry.id === model.id); const before = connection.models.find((entry) => entry.id === model.id); return now && JSON.stringify(now) !== JSON.stringify(before) ? now : model; });
    this.#write(latest.scope, userId, id, { ...this.#stored(latest), models: chosen, problem, offeredAtOnce: offered === undefined ? latest.offeredAtOnce : offered });
    return this.get(userId, id);
  }

  #endpoint(userId: string, connection: Connection, model: string): ModelEndpoint {
    const key = this.#secrets.get(this.#owner(connection.scope, userId), `connection:${connection.id}`);
    return { connection: connection.id, kind: connection.kind, baseUrl: connection.address.replace(/\/$/, ""), model, fetch: this.#networkFetch(userId), ...(key ? { key } : {}),
      ...(connection.custom.apiPath ? { apiPath: connection.custom.apiPath } : {}), extraBody: connection.custom.extraBody, headers: this.#headers(this.#owner(connection.scope, userId), connection.id) };
  }

  /**
   * Where lengths are asked: the program itself, if the connection names its address, because a gateway in front of it does not pass on what
   * it says. The key and the headers are the gateway's, so they do not go there.
   */
  #asks(userId: string, connection: Connection, model: string): ModelEndpoint {
    const { programAddress } = connection.custom;
    return programAddress ? { connection: connection.id, kind: connection.kind, baseUrl: programAddress, model, fetch: this.#networkFetch(userId) } : this.#endpoint(userId, connection, model);
  }

  /** Resolves a saved choice to something that can be called. */
  async resolve(userId: string, choice: ModelRef): Promise<ResolvedModel> {
    const ref = this.inUse(userId, choice);
    const connection = this.get(userId, ref.connectionId);
    if (!connection.enabled) throw new UserError("unavailable", `The model connection "${connection.name}" is switched off. Choose another model.`);
    const info = connection.models.find((model) => model.id === ref.model) ?? this.#describeModel(connection, ref.model);
    return {
      ref, endpoint: this.#endpoint(userId, connection, ref.model), info, resendReasoning: info.reasoning ?? false, queueKey: normaliseAddress(connection.address).host,
    };
  }
  /** The machine this model runs on, by the name its queue has. Undefined once the connection is gone. */
  host(userId: string, ref: ModelRef): string | undefined {
    // What was in the engine of earlier versions goes on with the server's default, as in `inUse`.
    const id = ref.connectionId === builtInEngine ? this.defaultModel(userId)?.connectionId : ref.connectionId;
    const connection = this.list(userId).find((entry) => entry.id === id);
    return connection && normaliseAddress(connection.address).host;
  }
  /** How many requests of one person this model may work on together. */
  atOnce(userId: string, ref: ModelRef): number { return together(this.get(userId, this.inUse(userId, ref).connectionId)); }

  updateModel(userId: string, ref: ModelRef, change: Partial<ConnectionModel>): ConnectionModel {
    const connection = this.get(userId, ref.connectionId);
    const next = { ...this.#describeModel(connection, ref.model), ...change };
    const models = connection.models.some((model) => model.id === ref.model) ? connection.models.map((model) => (model.id === ref.model ? next : model)) : [...connection.models, next];
    this.#write(connection.scope, userId, connection.id, { ...this.#stored(connection), models });
    return next;
  }
  /** Sets the length of one model by hand, or with null gives it up again, and then has its program asked at once. */
  setLength(userId: string, ref: ModelRef, length: number | null): ConnectionModel {
    const connection = this.get(userId, ref.connectionId);
    const key = this.#lengthKey(userId, ref);
    const next = this.updateModel(userId, ref, { contextByHand: length, contextSize: length ?? connection.custom.contextSize });
    // What the program said before was about another time.
    this.#heard.delete(key);
    this.#lengthChanged(userId, connection.scope === "shared");
    if (length === null && connection.custom.contextSize === null && connection.enabled) void this.resolve(userId, ref).then((model) => this.#askLength(userId, model, false, undefined, true)).catch(() => undefined);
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
    if (byHand(connection, ref.model) === null) await this.#askLength(userId, model, true, result.model);
    // What was found holds for the model that was tested, whatever answers next.
    if (result.model) this.#names.set(nameKey(ref), heardAs(ref, result.model));
    else this.#names.delete(nameKey(ref));
    return this.updateModel(userId, ref, { tools: result.tools, reasoning: result.reasoning, detail: result.detail });
  }
  /**
   * How much this model takes, asked again when the last answer is old. A turn waits for the answer only briefly:
   * a late one is still noted, and counts from the next step on.
   */
  async learnContextSize(userId: string, model: ResolvedModel): Promise<number | undefined> {
    const set = byHand(this.get(userId, model.ref.connectionId), model.ref.model);
    if (set !== null) return set;
    const key = this.#lengthKey(userId, model.ref);
    const last = this.#heard.get(key);
    // A program that gave only the maximum has not loaded the model yet, and may have by now.
    const patience = last && !last.said.size && last.said.maximum ? lookAgainAfter : askAgainAfter;
    if (this.#asking.has(key) || !last || Date.now() - last.at > patience) {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<void>((resolve) => { timer = setTimeout(resolve, this.lengthOf(userId, model.ref)?.size ? waitFor.again : waitFor.first); });
      await Promise.race([this.#askLength(userId, model, false), late]);
      clearTimeout(timer);
    }
    // One that is no longer on the list has only what was heard just now.
    const heard = this.#heard.get(key);
    return this.lengthOf(userId, model.ref)?.size ?? heard?.refused?.limit ?? heard?.said.size;
  }
  /**
   * Asks for a page that shows these lengths. Never throws for a program that does not answer: what is known then stays. True when asking
   * again is of no use, because the program answers and states neither a length nor a maximum for any model whose length is not known. With
   * `now` a person asked for it, so it is asked at once, also where an address was missing a while ago.
   */
  async checkLengths(userId: string, id: string, only?: string, now = false): Promise<boolean> {
    const connection = this.get(userId, id);
    if (!connection.enabled) return false;
    const models = connection.models.filter((model) => model.purpose === "chat" && (only === undefined || model.id === only) && byHand(connection, model.id) === null).map((model) => model.id);
    const target = this.#target(userId, connection);
    const key = `${target} ${only ?? ""}`;
    const statesNothing = (): boolean => models.every((model) => {
      const ref = { connectionId: id, model };
      if (this.lengthOf(userId, ref)?.size) return true;
      const said = this.#heard.get(this.#lengthKey(userId, ref))?.said;
      return said !== undefined && !said.size && !said.maximum && !said.unsure;
    });
    if (!models.length) return false;
    if (!now && Date.now() - (this.#looked.get(key) ?? 0) < lookAgainAfter) return statesNothing();
    this.#looked.set(key, Date.now());
    try {
      if (only !== undefined) {
        await this.#askLength(userId, await this.resolve(userId, { connectionId: id, model: only }), false, undefined, now);
        return statesNothing();
      }
      const replied = this.#replied(target, connection.models);
      const said = await this.#lengths(userId, connection, models, await this.#listed(this.#endpoint(userId, connection, ""), connection), replied, now);
      if (this.#target(userId, this.get(userId, id)) !== target) return false;
      for (const [model, length] of said) this.#hear(userId, { connectionId: id, model }, length, false, replied.get(model));
      return statesNothing();
    } catch { return false; /* it does not answer, or the connection was removed */ }
  }
  /**
   * Asks once more after a reply, when the program had not said how it loads the model, or when the reply came from another one than the length
   * is of. `answered` is the name in the reply. A program may answer to a name that it does not list, with whatever model it has loaded.
   */
  async learnAfterReply(userId: string, model: ResolvedModel, answered?: string): Promise<void> {
    if (byHand(this.get(userId, model.ref.connectionId), model.ref.model) !== null) return;
    const key = this.#lengthKey(userId, model.ref);
    // Several replies can come at the same time, and one question answers them all.
    for (let under = this.#asking.get(key); under; under = this.#asking.get(key)) await under;
    if (this.#lengthKey(userId, model.ref) !== key) return;
    const last = this.#heard.get(key);
    const { size, as } = last?.said ?? {};
    if (last && answered !== undefined) this.#heard.set(key, { ...last, replied: answered });
    const passed = this.#passed(last);
    const other = answered !== undefined && ![model.ref.model, as, last?.under].includes(answered) && (!size || as !== undefined) && !passed.has(answered) && passed.size < mostNames;
    if (other || (last && !size && !last.afterReply)) await this.#askLength(userId, model, true, answered);
  }
  /** Notes the name in a reply. What was found in tests is forgotten when another model answers than the last time. */
  noteName(userId: string, ref: ModelRef, said: string): void {
    const before = this.#names.get(nameKey(ref));
    const name = heardAs(ref, said);
    // The name stays as it was first written, or small differences could add up to another one.
    if (before !== undefined && sameModelName(before, name)) return;
    this.#names.set(nameKey(ref), name);
    if (before === undefined) return;
    const connection = this.list(userId).find((entry) => entry.id === ref.connectionId);
    const listed = connection?.models.find((entry) => entry.id === ref.model);
    if (!connection || !listed || (listed.tools === null && listed.reasoning === null)) return;
    this.updateModel(userId, ref, { tools: null, reasoning: null, detail: "" });
    this.#lengthChanged(userId, connection.scope === "shared");
  }
  #passed(heard: Heard | undefined): Map<string, number> { return new Map([...(heard?.passed ?? [])].filter(([, until]) => until > Date.now())); }
  /** Takes the limit from a refusal. The program knows best, except where the person has set a length. */
  learnFromRefusal(userId: string, model: ResolvedModel, limit: number): void {
    if (byHand(this.get(userId, model.ref.connectionId), model.ref.model) !== null) return;
    const key = this.#lengthKey(userId, model.ref);
    const last = this.#heard.get(key);
    // After an earlier refusal the known length is that one's limit, not what the program states.
    const said = last?.said.size ?? (last?.refused ? last.refused.said : this.lengthOf(userId, model.ref)?.size);
    this.#heard.set(key, { ...last, at: Date.now(), said: last?.said ?? {}, afterReply: true, refused: { limit, said } });
    this.#noteLength(userId, model.ref, {}, limit);
  }
  /** What is known without asking. Nothing for a model whose connection is gone or has no address to ask. */
  lengthOf(userId: string, ref: ModelRef): { size: number | undefined; maximum: number | undefined } | undefined {
    const connection = this.list(userId).find((entry) => entry.id === ref.connectionId);
    if (!connection?.address) return undefined;
    const model = connection.models.find((entry) => entry.id === ref.model);
    return { size: byHand(connection, ref.model) ?? model?.contextSize ?? undefined, maximum: model?.contextMaximum ?? undefined };
  }
  #lengthKey(userId: string, ref: ModelRef): string { return `${this.#target(userId, this.get(userId, ref.connectionId))} ${ref.model}`; }
  #askLength(userId: string, model: ResolvedModel, afterReply: boolean, answered?: string, again = false): Promise<void> {
    const key = this.#lengthKey(userId, model.ref);
    const under = this.#asking.get(key);
    // The question that is under way does not have this name yet. After it the connection may be another one, with another address.
    if (under) return answered === undefined ? under : under.then(() => (this.#lengthKey(userId, model.ref) === key ? this.#askLength(userId, model, afterReply, answered, again) : undefined));
    const name = answered ?? this.#heard.get(key)?.replied;
    const connection = this.get(userId, model.ref.connectionId);
    const known = connection.models.find((entry) => entry.id === model.ref.model)?.listedAs;
    const asking = contextLength(this.#asks(userId, connection, model.ref.model), name, known ?? undefined, again, onlyChat(connection.models, connection.custom) !== undefined).then((said) => {
      // About a connection that has changed meanwhile it says nothing.
      if (this.#lengthKey(userId, model.ref) !== key) return;
      this.#hear(userId, model.ref, said, afterReply, name);
    }).catch(() => undefined /* the connection was removed, or the server is closing */).finally(() => this.#asking.delete(key));
    this.#asking.set(key, asking);
    return asking;
  }
  /** `name`: the one in a reply that the question was asked with. */
  #hear(userId: string, ref: ModelRef, said: ContextLength, afterReply: boolean, name?: string): void {
    const key = this.#lengthKey(userId, ref);
    const before = this.#heard.get(key);
    const refused = before?.refused;
    // A program that still says what it said when it refused is still wrong, and one that says nothing has not changed its mind.
    const holds = refused && (said.size === undefined || said.size === refused.said) ? refused : undefined;
    const passed = this.#passed(before);
    if (name !== undefined && (said.size ?? said.maximum)) passed.delete(name);
    else if (name !== undefined) passed.set(name, Date.now() + (said.unsure ? nameAgainAfter.silent : nameAgainAfter.known));
    this.#heard.set(key, { at: Date.now(), said, afterReply, replied: before?.replied ?? name, under: foundWith(said, name), passed, ...(holds ? { refused: holds } : {}) });
    this.#noteLength(userId, ref, said, holds?.limit);
  }
  /** `limit` is what a refusal gave. The program has not said it, so the rest stays as it was. */
  #noteLength(userId: string, ref: ModelRef, said: ContextLength, limit?: number): void {
    const connection = this.get(userId, ref.connectionId);
    const listed = connection.models.find((entry) => entry.id === ref.model);
    // A model that is no longer offered is not put back on the list.
    if (!listed) return;
    const noted = lengthAfter(listed, said, true);
    // What a person set stays.
    const after = { ...noted, contextSize: byHand(connection, ref.model) ?? limit ?? noted.contextSize, vision: seesAfter(listed, said) };
    if (after.vision === listed.vision && after.contextSize === listed.contextSize && after.contextMaximum === (listed.contextMaximum ?? null) && after.listedAs === (listed.listedAs ?? null)) return;
    this.updateModel(userId, ref, after);
    this.#lengthChanged(userId, connection.scope === "shared");
  }

  roles(): ModelRoles { return { ...noRoles, ...readServerValue<Partial<ModelRoles>>(this.#server, "roles", {}) }; }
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
  /** Every switched-on address, and where its program itself listens if that is named, for the network helper's allow list. */
  addresses(userIds: string[]): string[] {
    const all = [this.#server, ...userIds.map((id) => this.#userDb(id))].flatMap((db) => db.all("SELECT body FROM connections"));
    return [...new Set(all.map((row) => JSON.parse(String(row.body)) as Stored).filter((c) => c.enabled).flatMap((c) => [c.address, ...(c.custom?.programAddress ? [c.custom.programAddress] : [])]).map((address) => hostPort(normaliseAddress(address))))];
  }
}
