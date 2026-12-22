import { builtInEngine, type Connection, type ConnectionCustom, type ConnectionKind, type ConnectionModel, ConnectionModel as ConnectionModelSchema, type ModelRef, type ModelRoles } from "@newharness/protocol";
import { cacheIsConfirmed, contextSize, type DiscoveredModel, type Fetch, listModels, type ModelEndpoint, ModelError, probeModel, type ProbeResult, purposeOf } from "@newharness/runtime";
import { notFound, UserError } from "../errors.ts";
import type { Database } from "../storage/database.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import { type SecretStore, SERVER_OWNER } from "../storage/secrets.ts";
import { readServerValue, writeServerValue } from "../storage/settings.ts";

export const windowSizes = { chat: 32_768, agent: 65_536, extended: 131_072 } as const;

type Stored = { name: string; kind: ConnectionKind; address: string; enabled: boolean; models: ConnectionModel[]; problem: string | null; custom: ConnectionCustom };
export type SaveConnection = { id?: string | undefined; name: string; kind: ConnectionKind; address: string; key?: string | undefined; enabled: boolean; custom?: ConnectionCustom | undefined; headers?: Record<string, string> | undefined };
const usual: ConnectionCustom = { apiPath: "", modelNames: [], contextSize: null, extraBody: {} };
/** What the core itself decides about a request; an endpoint's extra fields may not replace it. */
const ownFields = ["model", "messages", "system", "stream", "stream_options", "tools", "tool_choice"];
/** Headers that belong to the connection itself or to the browser's session. */
/** What can stand in a header: printable ASCII. */
const printable = /^[\x20-\x7e]*$/;
const ownHeaders = /^(host|content-length|content-type|connection|transfer-encoding|upgrade|te|trailer|expect|keep-alive|cookie|proxy-.*|x-nh-.*)$/i;

/** What the core needs to talk to one model, resolved from a saved connection. */
export type ResolvedModel = {
  ref: ModelRef; endpoint: ModelEndpoint; info: ConnectionModel; resendReasoning: boolean;
  /** Connections that share a queue share a machine's one slot. */
  queueKey: string;
};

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

  constructor(options: {
    server: Database; userDb: (userId: string) => Database; secrets: SecretStore; networkFetch: (userId: string) => Fetch;
  }) {
    this.#server = options.server;
    this.#userDb = options.userDb;
    this.#secrets = options.secrets;
    this.#networkFetch = options.networkFetch;
  }

  #db(scope: "shared" | "personal", userId: string): Database { return scope === "shared" ? this.#server : this.#userDb(userId); }
  #owner(scope: "shared" | "personal", userId: string): string { return scope === "shared" ? SERVER_OWNER : userId; }

  #describe(row: { id: unknown; version: unknown; body: unknown }, scope: "shared" | "personal", userId: string): Connection {
    const { custom = usual, name, kind, address, enabled, models, problem } = JSON.parse(String(row.body)) as Omit<Stored, "custom"> & { custom?: ConnectionCustom };
    const id = String(row.id);
    return {
      id, version: Number(row.version), scope, name, kind, address, enabled, models, problem, custom, hasKey: this.#secrets.get(this.#owner(scope, userId), `connection:${id}`) !== undefined,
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
  }
  #stored(connection: Connection): Stored {
    const { name, kind, address, enabled, models, problem, custom } = connection;
    return { name, kind, address, enabled, models, problem, custom };
  }

  save(userId: string, scope: "shared" | "personal", input: SaveConnection): Connection {
    const existing = input.id ? this.get(userId, input.id) : undefined;
    if (existing && existing.scope !== scope) throw new UserError("invalid", "A connection cannot change between shared and personal. Make a new one.");
    const address = normaliseAddress(input.address).href.replace(/\/$/, "");
    const custom = this.#checkCustom(input.custom ?? existing?.custom ?? usual);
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
      custom, name: input.name, kind: input.kind, address, enabled: input.enabled,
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

  #describeModel(connection: Connection, id: string, listedSize?: number): ConnectionModel {
    const known = connection.models.find((model) => model.id === id);
    return ConnectionModelSchema.parse({
      hidden: false, tools: null, reasoning: null, vision: false, sampling: {}, detail: "",
      ...known, contextSize: connection.custom.contextSize ?? listedSize ?? known?.contextSize ?? null, id, purpose: purposeOf(id), cache: cacheIsConfirmed(connection.kind) ? "confirmed" : "not confirmed",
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
    try {
      const named: DiscoveredModel[] = connection.custom.modelNames.map((name) => ({ id: name, purpose: purposeOf(name) }));
      // An endpoint that cannot list its models still works when they were named by hand.
      const found: DiscoveredModel[] = await listModels(this.#endpoint(userId, connection, "")).catch((error: unknown) => { if (named.length && error instanceof ModelError && error.code !== "unreachable") return []; throw error; });
      models = [...found, ...named.filter((entry) => !found.some((model) => model.id === entry.id))].map((model) => this.#describeModel(connection, model.id, model.contextSize));
      if (!models.length) problem = "The backend answered but offers no models. Load one there first.";
    } catch (error) {
      const said = this.#withoutSecrets(userId, connection, error instanceof Error ? error.message : String(error));
      problem = error instanceof ModelError && error.code === "refused" ? `${connection.machine} did not list its models: ${said}` : `Could not reach ${connection.machine}: ${said}`;
    }
    // It may have been changed or deleted while the backend was thinking. Then this answer is about something else.
    const latest = this.get(userId, id);
    if (this.#target(userId, latest) !== asked) return latest;
    // What was learned or chosen about a model meanwhile is kept.
    const chosen = models.map((model) => { const now = latest.models.find((entry) => entry.id === model.id); const before = connection.models.find((entry) => entry.id === model.id); return now && JSON.stringify(now) !== JSON.stringify(before) ? now : model; });
    this.#write(latest.scope, userId, id, { ...this.#stored(latest), models: chosen, problem });
    return this.get(userId, id);
  }

  #endpoint(userId: string, connection: Connection, model: string): ModelEndpoint {
    const key = this.#secrets.get(this.#owner(connection.scope, userId), `connection:${connection.id}`);
    return { connection: connection.id, kind: connection.kind, baseUrl: connection.address.replace(/\/$/, ""), model, fetch: this.#networkFetch(userId), ...(key ? { key } : {}),
      ...(connection.custom.apiPath ? { apiPath: connection.custom.apiPath } : {}), extraBody: connection.custom.extraBody, headers: this.#headers(this.#owner(connection.scope, userId), connection.id) };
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

  updateModel(userId: string, ref: ModelRef, change: Partial<ConnectionModel>): ConnectionModel {
    const connection = this.get(userId, ref.connectionId);
    const next = { ...this.#describeModel(connection, ref.model), ...change };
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
    return this.updateModel(userId, ref, { tools: result.tools, reasoning: result.reasoning, contextSize: this.get(userId, ref.connectionId).custom.contextSize ?? result.contextSize ?? null, detail: result.detail });
  }
  async learnContextSize(userId: string, model: ResolvedModel): Promise<number | undefined> {
    if (model.info.contextSize !== null) return model.info.contextSize;
    const size = await contextSize(model.endpoint);
    // A model that is no longer offered is not put back on the list.
    if (size && this.get(userId, model.ref.connectionId).models.some((entry) => entry.id === model.ref.model)) this.updateModel(userId, model.ref, { contextSize: size });
    return size;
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
    return [...new Set(all.map((row) => JSON.parse(String(row.body)) as Stored).filter((c) => c.enabled).map((c) => hostPort(normaliseAddress(c.address))))];
  }
}
