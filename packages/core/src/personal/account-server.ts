import { type CallToolResult, InMemoryTransport, Server, type Transport } from "@modelcontextprotocol/server";
import { hostMatches } from "@newharness/nethelper";
import type { AccountTransport } from "@newharness/protocol";
import { AccountError, type Connect, type Dav, type Fetch, fetchThrough, handOver, type Mailbox, type MailServer, openDav, openMailbox, readLink, tryOutgoing } from "@newharness/runtime";
import { z } from "zod";
import { hostAndPort } from "../connectors/config.ts";
import type { StoredConversation } from "../conversation/store.ts";
import { UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import { newId } from "../storage/ids.ts";
import type { ToolContext } from "../tools/tool.ts";
import { checkAccount, checkLink, isAtHome } from "./account-rules.ts";
import { calendarTools } from "./calendar.ts";
import { contactTools } from "./contacts.ts";
import { fileTools } from "./files.ts";
import { mailTools } from "./mail.ts";
import { sendTools } from "./send-mail.ts";

/** One call that the assistant makes, and the conversation it makes it in. */
export type AccountTalk = {
  userId: string; conversation: StoredConversation; ask: ToolContext["ask"]; signal: AbortSignal;
  /** Whether the conversation holds text that this person did not write, which can be why the assistant does this. When left out, it counts as if it did. */
  outsideText?: () => boolean;
};
export type AccountTool = {
  name: string; description: string; parameters: z.ZodObject;
  /** Only offered when the account has this part. */
  part: "mail" | "calendar" | "contacts" | "files";
  /** It changes nothing. */
  looks: boolean;
  /** Allowed by "Let the assistant read without asking". */
  quiet: boolean;
  /** It always puts up a card of its own, so nobody can set it to "Allow" and no other card comes before it. */
  asksItself: boolean;
  run: (args: never, account: OpenAccount, talk: AccountTalk) => Promise<CallToolResult>;
};
export type DavPart = "calendar" | "contacts" | "files";
/** Whether this person agreed to this host and port for this account. */
export type Agreed = (host: string, port: number) => boolean;
/**
 * An account that is ready to be used. Everything here looks again whether the account is still switched on, so it can be kept while a card is open.
 * The password is not in it: tools have no use for it.
 */
export type OpenAccount = {
  transport: AccountTransport; agreed: Agreed; timeZone: string;
  /** The mailbox stays open for a minute after its last use, and is opened again when it is needed later. */
  mailbox: () => Promise<Mailbox>;
  dav: (part: DavPart) => Dav;
  /** The text of a calendar that is only a link, at most a quarter of an hour old. The link itself is a secret, so tools do not get it. */
  linkedCalendar: () => Promise<string>;
  /** Sends a whole mail as it is. */
  handOver: (envelope: { from: string; to: string[] }, bytes: Buffer) => Promise<"sent" | "uncertain">;
  /** Signs in where mails are handed over, and sends none. */
  trySending: () => Promise<void>;
};
export type AccountDefinition = { transport: AccountTransport; password: string; /** All that the person agreed to, each as `host:port` or `*.suffix:port`. */ hosts: string[]; /** The secret address of the calendar, when that is only a link. */ calendarLink?: string };
export type AccountParts = {
  /** The account as it is now. Throws when this person has none with that id, or when it is switched off. */
  account: (userId: string, connectorId: string) => AccountDefinition;
  dial: (userId: string) => Connect; timeZone: (userId: string) => string; log: (line: string) => void; tools: AccountTool[];
  outsideText?: (userId: string, conversationId: string) => boolean;
  /** How long a connection stays open unused. A minute when left out. */
  idleMs?: number;
};

const callKey = "newharness/account-call";
const idleTime = 60_000;
const answer = (text: string): CallToolResult => ({ content: [{ type: "text", text }], isError: true });

const linkFresh = 15 * 60_000;

/** The password in every form it travels in. */
function passwordForms({ transport: { user, mail }, password }: AccountDefinition): string[] {
  if (!password) return [];
  const base64 = (each: string) => Buffer.from(each).toString("base64");
  return [...new Set([user, mail?.from ?? user, mail?.user ?? user].flatMap((name) => [base64(`${name}:${password}`), base64(`\0${name}\0${password}`)])), base64(password), encodeURIComponent(password), JSON.stringify(password).slice(1, -1), password];
}
/** The secret address of a calendar, whole and in the parts that are enough to put it together again. */
function linkForms({ calendarLink }: AccountDefinition): string[] {
  const url = calendarLink === undefined ? null : URL.parse(calendarLink);
  if (!url) return [];
  const path = `${url.pathname}${url.search}`;
  // A mail address in it is no secret, and events name people.
  const parts = path.split(/[/?&=]/).filter((part) => part.length >= 16 && !/@|%40/.test(part));
  return [calendarLink as string, url.href, ...(path.length > 1 ? [path] : []), ...parts].flatMap((form) => { try { return [form, decodeURIComponent(form)]; } catch { return [form]; } });
}
/** Takes the secrets of an account out of a text. A server can repeat what it was sent. */
export function withoutSecrets(text: string, definition: AccountDefinition): string {
  const forms = [...passwordForms(definition), ...linkForms(definition)];
  if (!forms.length) return text;
  const clean = forms.reduce((rest, form) => rest.replaceAll(form, "[hidden]"), text);
  // What a server says is cut when it is long, and the cut can fall inside a secret.
  const begun = Math.max(...forms.map((form) => { for (let length = form.length - 1; length >= 3; length--) if (clean.endsWith(form.slice(0, length))) return length; return 0; }));
  return begun ? `${clean.slice(0, -begun)}[hidden]` : clean;
}

type Opened<T> = { definition: AccountDefinition; value: Promise<T>; busy: number; timer?: NodeJS.Timeout };
/** One connection that is opened when it is needed and closed when nobody needed it for a while. */
class Kept<T extends { close(): Promise<void> }> {
  readonly #now: () => AccountDefinition;
  readonly #open: (definition: AccountDefinition, ended: () => void) => Promise<T>;
  readonly #idleMs: number;
  #current: Opened<T> | undefined;
  constructor(now: () => AccountDefinition, idleMs: number, open: (definition: AccountDefinition, ended: () => void) => Promise<T>) { this.#now = now; this.#idleMs = idleMs; this.#open = open; }

  async use<R>(work: (value: T) => Promise<R>): Promise<R> {
    const definition = this.#now();
    // One that was opened with another password does not count any more.
    if (this.#current && !isSame(this.#current.definition, definition)) this.close();
    const own = this.#current ??= this.#begin(definition);
    clearTimeout(own.timer);
    own.busy++;
    try { return await work(await own.value); } finally {
      if (--own.busy === 0) own.timer = setTimeout(() => this.#drop(own), this.#idleMs).unref();
    }
  }
  #begin(definition: AccountDefinition): Opened<T> {
    const own: Opened<T> = { definition, busy: 0, value: this.#open(definition, () => { if (this.#current === own) this.#drop(own); }) };
    own.value.catch(() => { if (this.#current === own) this.#current = undefined; });
    return own;
  }
  #drop(own: Opened<T>): void {
    if (this.#current === own) this.#current = undefined;
    clearTimeout(own.timer);
    own.value.then((value) => value.close()).catch(() => { /* it is over either way */ });
  }
  close(): void { if (this.#current) this.#drop(this.#current); }
}
const isSame = (a: AccountDefinition, b: AccountDefinition) => a.password === b.password && JSON.stringify(a.transport) === JSON.stringify(b.transport);

/** All connections of one account of one person. */
class Session {
  readonly #now: () => AccountDefinition;
  readonly #dial: Connect;
  readonly #mail: Kept<Mailbox>;
  readonly #dav: Record<DavPart, Kept<Dav>>;
  #linked: { address: string; at: number; text: Promise<string> } | undefined;

  constructor(definition: () => AccountDefinition, dial: Connect, idleMs: number) {
    this.#now = () => { const now = definition(); checkAccount(now.transport); return now; };
    this.#dial = dial;
    this.#mail = new Kept(this.#now, idleMs, async ({ transport, password }, ended) => {
      if (!transport.mail) throw new UserError("unavailable", "This account has no mail.");
      return await openMailbox(this.#connect(ended), mailServer(transport, transport.mail.imap, "tls"), { user: transport.mail.user ?? transport.user, password });
    });
    const dav = (part: DavPart) => new Kept<Dav>(this.#now, idleMs, async ({ transport, password }) => {
      const url = transport[part]?.url;
      if (url === undefined) throw new UserError("unavailable", `This account has no ${part}.`);
      return openDav(this.#fetch(transport.certificate), { url, user: transport.user, password, agreed: this.agreed });
    });
    this.#dav = { calendar: dav("calendar"), contacts: dav("contacts"), files: dav("files") };
  }

  readonly agreed: Agreed = (host, port) => this.#now().hosts.some((entry) => hostMatches(entry, host, port));
  /** The way to the servers. The network helper has one list for everybody, so what this person agreed to for this account is looked at here. */
  #connect(ended?: () => void): Connect {
    const check = (host: string, port: number) => { if (!this.agreed(host, port)) throw new AccountError("refused", `${host}:${port} was not agreed to for this account. Nothing was sent there.`); };
    return async ({ host, port }) => {
      check(host, port);
      const socket = await this.#dial({ host, port });
      // The account can have been switched off meanwhile.
      try { check(host, port); } catch (error) { socket.destroy(); throw error; }
      if (ended) socket.once("close", ended);
      return socket;
    };
  }
  /** A home server's own certificate counts at home and nowhere else, also when the account has servers outside. */
  #fetch(certificate: string | null): Fetch & { close: () => Promise<void> } {
    const [home, outside] = [fetchThrough(this.#connect(), certificate), fetchThrough(this.#connect())];
    const run: Fetch = (url, init) => (isAtHome(new URL(url).hostname) ? home : outside)(url, init);
    return Object.assign(run, { close: async () => { await Promise.all([home.close(), outside.close()]); } });
  }

  async #linkedCalendar(): Promise<string> {
    const { transport, calendarLink: address } = this.#now();
    if (address === undefined) throw new UserError("unavailable", "This account has no calendar link.");
    checkLink(transport, address);
    const age = Date.now() - (this.#linked?.at ?? 0);
    if (this.#linked?.address !== address || age < 0 || age >= linkFresh) {
      const fetch = this.#fetch(transport.certificate);
      const own = this.#linked = { address, at: Date.now(), text: readLink(fetch, address).finally(() => fetch.close()) };
      own.text.catch(() => { if (this.#linked === own) this.#linked = undefined; });
    }
    const text = await this.#linked.text;
    // The account can have been switched off meanwhile.
    this.#now();
    return text;
  }

  open(timeZone: string, isTrial: boolean): OpenAccount {
    const { transport } = this.#now();
    const mail = this.#mail;
    /** Others can be using the same connection, so only that of a trial is closed by whoever has it. */
    const closing = (kept: { close: () => void }) => async () => { if (isTrial) kept.close(); };
    const mailbox: Mailbox = {
      folders: () => mail.use((box) => box.folders()), search: (...args) => mail.use((box) => box.search(...args)), text: (...args) => mail.use((box) => box.text(...args)),
      file: (...args) => mail.use((box) => box.file(...args)), whole: (...args) => mail.use((box) => box.whole(...args)), append: (...args) => mail.use((box) => box.append(...args)),
      move: (...args) => mail.use((box) => box.move(...args)), mark: (...args) => mail.use((box) => box.mark(...args)), removeSent: (...args) => mail.use((box) => box.removeSent(...args)),
      close: closing(mail),
    };
    return {
      transport, timeZone, agreed: this.agreed, linkedCalendar: () => this.#linkedCalendar(),
      mailbox: async () => { await mail.use(async () => {}); return mailbox; },
      dav: (part) => { const kept = this.#dav[part]; return { request: (...args) => kept.use((dav) => dav.request(...args)), collections: (kind) => kept.use((dav) => dav.collections(kind)), close: closing(kept) }; },
      handOver: async (envelope, bytes) => await handOver(this.#connect(), ...this.#outgoing(), envelope, bytes),
      trySending: async () => { await tryOutgoing(this.#connect(), ...this.#outgoing()); },
    };
  }
  #outgoing(): [MailServer, { user: string; password: string }] {
    const { transport, password } = this.#now();
    if (!transport.mail?.smtp) throw new UserError("unavailable", "This account cannot send mail.");
    return [mailServer(transport, transport.mail.smtp, transport.mail.smtpSecurity), { user: transport.user, password }];
  }
  close(): void { this.#linked = undefined; for (const kept of [this.#mail, ...Object.values(this.#dav)]) kept.close(); }
}
function mailServer({ certificate }: AccountTransport, entry: string, security: MailServer["security"]): MailServer {
  const [host, port] = hostAndPort(entry) as [string, number];
  return { host, port, security, certificate: isAtHome(host) ? certificate : null };
}

/**
 * The accounts of all people, spoken to by this server's own code. To the rest of the app each is one more MCP server, inside the core
 * and over a transport in memory. No connection of one person ever serves another.
 */
export class AccountServers {
  readonly #parts: AccountParts;
  readonly #tools: ReadonlyMap<string, AccountTool>;
  readonly #talks = new Map<string, AccountTalk>();
  readonly #sessions = new Map<string, Session>();
  /** The calls under way for each account. They end with it. */
  readonly #running = new Map<string, Set<AbortController>>();
  constructor(parts: AccountParts) { this.#parts = parts; this.#tools = new Map(parts.tools.map((tool) => [tool.name, tool])); }

  asksItself(tool: string): boolean { return this.#tools.get(tool)?.asksItself === true; }
  /** For the tools here, and for whatever of this app uses an account without a conversation. */
  openFor(userId: string, connectorId: string): OpenAccount {
    // Before anything is kept for it: what is not theirs leaves no trace.
    this.#parts.account(userId, connectorId);
    const key = `${userId}:${connectorId}`;
    let session = this.#sessions.get(key);
    if (!session) this.#sessions.set(key, (session = this.#session(userId, () => this.#parts.account(userId, connectorId))));
    return session.open(this.#parts.timeZone(userId), false);
  }
  /** What a server of this account said, without the password it may have repeated. Nothing is left of it when the account cannot be used any more. */
  withoutSecrets(userId: string, connectorId: string, text: string): string {
    try { return withoutSecrets(text, this.#parts.account(userId, connectorId)); } catch (error) {
      if (error instanceof UserError) return "The mail server could not be used.";
      throw error;
    }
  }
  /** For an account that is not saved yet. Whoever opens it also closes its parts. */
  openTrial(userId: string, definition: AccountDefinition): OpenAccount { return this.#session(userId, () => definition).open(this.#parts.timeZone(userId), true); }
  #session(userId: string, definition: () => AccountDefinition): Session { return new Session(definition, this.#parts.dial(userId), this.#parts.idleMs ?? idleTime); }

  /** Ends every connection and every call of an account, and takes back the cards of those. */
  close(userId: string, connectorId: string): void {
    const key = `${userId}:${connectorId}`;
    for (const call of this.#running.get(key) ?? []) call.abort(new UserError("unavailable", "This account was switched off or restarted meanwhile."));
    this.#sessions.get(key)?.close();
    this.#sessions.delete(key);
  }
  closeAll(userId?: string): void {
    for (const key of new Set([...this.#sessions.keys(), ...this.#running.keys()])) {
      const [person, connectorId] = key.split(":") as [string, string];
      if (userId === undefined || person === userId) this.close(person, connectorId);
    }
  }

  /** The client's end of a new connection to one account. */
  async connect(userId: string, connectorId: string): Promise<Transport> {
    const { transport } = this.#parts.account(userId, connectorId);
    const offered = offeredTools([...this.#tools.values()], transport);
    const [client, own] = InMemoryTransport.createLinkedPair();
    const server = new Server({ name: "NewHarness account", version: "1" }, { capabilities: { tools: {} } });
    server.setRequestHandler("tools/list", async () => ({
      tools: offered.map(({ name, description, parameters, looks }) => {
        const { $schema: _schema, additionalProperties: _extra, ...schema } = z.toJSONSchema(parameters, { io: "input" }) as Record<string, unknown>;
        return { name, description, inputSchema: schema as { type: "object" }, annotations: { readOnlyHint: looks } };
      }),
    }));
    server.setRequestHandler("tools/call", async ({ params }) => {
      const talk = this.#talks.get(String(params._meta?.[callKey] ?? ""));
      if (!talk || talk.userId !== userId) return answer("An account works only inside a conversation.");
      const tool = offered.find(({ name }) => name === params.name);
      if (!tool) return answer("This account has no such tool.");
      const args = tool.parameters.safeParse(params.arguments ?? {});
      if (!args.success) return answer(`Invalid arguments. ${args.error.issues.slice(0, 3).map((issue) => `${issue.path.join(".") || "arguments"}: ${issue.message}`).join(" ")}`);
      return await this.#run(connectorId, tool, args.data as never, talk);
    });
    await server.connect(own);
    return client;
  }
  /** Marks a call as belonging to a conversation, for as long as it lasts. Only the key travels, so nothing the model writes can stand in for it. */
  open(talk: AccountTalk): { meta: Record<string, unknown>; close: () => void } {
    const key = `${newId()}${newId()}`;
    this.#talks.set(key, talk);
    return { meta: { [callKey]: key }, close: () => { this.#talks.delete(key); } };
  }

  async #run(connectorId: string, tool: AccountTool, args: never, talk: AccountTalk): Promise<CallToolResult> {
    const { userId } = talk;
    const key = `${userId}:${connectorId}`;
    const ended = new AbortController();
    const running = this.#running.get(key) ?? new Set();
    this.#running.set(key, running.add(ended));
    const signal = AbortSignal.any([talk.signal, ended.signal]);
    const ask: AccountTalk["ask"] = async (request, taken) => {
      // What an account asks is for a person who looks: no key can agree, and no answer counts for the next time.
      const said = await talk.ask(request.kind === "permission" ? { ...request, personOnly: true, rule: null, remember: null } : request, taken ? AbortSignal.any([signal, taken]) : signal);
      signal.throwIfAborted();
      return said;
    };
    let definition: AccountDefinition | undefined;
    const clean = (text: string) => (definition ? withoutSecrets(text, definition) : text);
    try {
      definition = this.#parts.account(userId, connectorId);
      const result = await tool.run(args, this.openFor(userId, connectorId), { ...talk, ask, signal, outsideText: () => this.#parts.outsideText?.(userId, talk.conversation.id) ?? true });
      // A calendar can hold its own address.
      return result.isError || definition.calendarLink !== undefined ? { ...result, content: result.content.map((part) => (part.type === "text" ? { ...part, text: clean(part.text) } : part)) } : result;
    } catch (error) {
      const cause: unknown = ended.signal.aborted ? ended.signal.reason : error;
      if (cause instanceof UserError || cause instanceof AccountError) return answer(clean(cause.message));
      // Without its words, because they could repeat what was sent to the server.
      if (!talk.signal.aborted) this.#parts.log(`Tool ${tool.name} of an account: ${cause instanceof Error ? [cause.name, ...(cause.stack ?? "").split("\n").filter((line) => /^\s+at /.test(line))].join("\n") : "unknown error"}`);
      return answer("Something went wrong inside NewHarness. The log of the server says where.");
    } finally {
      running.delete(ended);
      if (!running.size && this.#running.get(key) === running) this.#running.delete(key);
    }
  }
}

/** The tools for the parts that this account has. A calendar that is only a link can be read and nothing else. */
export const offeredTools = (tools: readonly AccountTool[], transport: AccountTransport): AccountTool[] => tools.filter(({ part, looks }) => transport[part] !== null && (looks || part !== "calendar" || !transport.calendar?.link));
/** Every tool an account can have. Each part has a file of its own. */
export const accountTools: AccountTool[] = [...mailTools, ...sendTools, ...calendarTools, ...contactTools, ...fileTools];

/** Kept for each server, because several can run in one process. */
const known = new WeakMap<Services["spaces"], AccountServers>();
export function provideAccounts({ spaces }: Pick<Services, "spaces">, servers: AccountServers): void { known.set(spaces, servers); }
/** The accounts of the people of this server. */
export function accountsOf({ spaces }: Pick<Services, "spaces">): AccountServers {
  const servers = known.get(spaces);
  if (!servers) throw new Error("This server has no accounts.");
  return servers;
}
