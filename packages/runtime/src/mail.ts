import type { Socket } from "node:net";
import { Readable } from "node:stream";
import { ImapFlow, type FetchMessageObject, type ImapTransport, type MessageAddressObject, type MessageStructureObject, type SearchObject } from "imapflow";
import addressparser from "nodemailer/lib/addressparser";
import MailComposer from "nodemailer/lib/mail-composer";
import SMTPConnection from "nodemailer/lib/smtp-connection";
import { AccountError, accountError, noLineBreak, oneLine, said } from "./account-error.ts";
import { type Connect, encrypt } from "./fetch.ts";

export type MailServer = { host: string; port: number; security: "tls" | "starttls"; /** SHA-256 of a home server's own certificate that a person agreed to. Then no other is taken. */ certificate: string | null };
export type MailLogin = { user: string; password: string };
export type MailToCompose = {
  from: string; to: string[]; cc: string[]; subject: string; text: string; messageId: string; inReplyTo?: string; references?: string[];
  files: { name: string; mediaType: string; bytes: Buffer }[];
  /** Marks a mail the app writes by itself. */
  notice?: true;
};
export type MailHead = {
  uid: number; from: string; to: string[]; cc: string[]; subject: string; /** ISO, or empty when the mail names none that can be read. */ date: string;
  unread: boolean; bytes: number; files: { name: string; mediaType: string; /** About as many, worked out from the encoded size. */ bytes: number }[];
  /** It has the header `X-NewHarness: notice`. */
  notice: boolean;
};
export type MailQuery = { text?: string; from?: string; to?: string; subject?: string; /** YYYY-MM-DD */ after?: string; before?: string; unread?: boolean; aboveUid?: number; messageId?: string; /** Those that came first, from the oldest on, and not the newest. */ oldest?: boolean };
export type FolderUse = "all" | "drafts" | "sent" | "bin" | "inbox";

/** One signed-in connection to a mailbox. It does one thing at a time; what is asked for meanwhile waits. */
export interface Mailbox {
  folders(): Promise<{ path: string; use: FolderUse | null }[]>;
  search(folder: string, query: MailQuery, limit: number): Promise<{ validity: string; mails: MailHead[] }>;
  text(folder: string, uid: number): Promise<{ head: MailHead; plain: string | null; html: string | null; messageId: string; references: string[]; /** Who an answer is meant for, when the mail names somebody. */ replyTo: string[] }>;
  /** `number` counts from 1 and follows `files` of the head. */
  file(folder: string, uid: number, number: number): Promise<Buffer>;
  whole(folder: string, uid: number): Promise<Buffer>;
  append(folder: string, bytes: Buffer, flags: string[]): Promise<{ uid: number | null }>;
  move(folder: string, uids: number[], to: string): Promise<void>;
  mark(folder: string, uids: number[], read: boolean): Promise<void>;
  /** Only for a draft that was sent. */
  removeSent(folder: string, uid: number): Promise<void>;
  close(): Promise<void>;
}

const megabyte = 1024 * 1024;
const most = { mails: 50, mailBytes: 50 * megabyte, parts: 200, headerBytes: 100 * 1024, changed: 100, receivers: 50, characters: 50_000, fileBytes: 15 * megabyte };
type Budget = { bytes: number; ms: number };
/** What a server may send, and how long it may take, for one thing that is asked of it. */
const small: Budget = { bytes: 16 * megabyte, ms: 60_000 };
// A mail travels as text, so it is larger on the way, and its size is asked for before.
const large: Budget = { bytes: 2 * most.mailBytes + 16 * megabyte, ms: 5 * 60_000 };
const opening = { bytes: megabyte, ms: 20_000 };
/** Said instead of the name of this machine, which is nobody's business. */
const ownName = "[127.0.0.1]";

/** Does `work` and ends the connection when the server sends too much or takes too long. The libraries limit one answer each; this also counts answers without end. */
async function within<T>(socket: Socket, host: string, budget: Budget, work: () => Promise<T>): Promise<T> {
  const [begun, end] = [socket.bytesRead, performance.now() + budget.ms];
  let watch: NodeJS.Timeout | undefined;
  const over = new Promise<never>((_resolve, reject) => {
    watch = setInterval(() => {
      const error = socket.bytesRead - begun > budget.bytes ? tooMuch(host) : performance.now() > end ? new AccountError("unreachable", `${host} did not answer in time.`) : null;
      if (!error) return;
      reject(error);
      socket.destroy();
    }, 50);
  });
  try { return await Promise.race([work(), over]); } finally { clearInterval(watch); }
}
const tooMuch = (host: string) => new AccountError("limit", `${host} sent more than is allowed.`);

async function dial(connect: Connect, { host, port }: MailServer, ms: number): Promise<Socket> {
  let late = false;
  const opened = connect({ host, port }).then((socket) => {
    // The libraries listen to the encrypted connection on top. An error down here ends that one too.
    socket.on("error", () => { /* reported by the connection on top */ });
    if (late) socket.destroy();
    return socket;
  });
  let timer: NodeJS.Timeout | undefined;
  const over = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => { late = true; reject(new Error("it did not answer in time")); }, ms); });
  try { return await Promise.race([opened, over]); } catch (error) { throw accountError(error, host); } finally { clearTimeout(timer); }
}

export async function openMailbox(connect: Connect, server: MailServer, login: MailLogin, limits: { opening?: number } = {}): Promise<Mailbox> {
  noLineBreak("A user name or password", login.user, login.password);
  const { host, port, security, certificate } = server;
  const ms = limits.opening ?? opening.ms;
  const socket = await dial(connect, server, ms);
  const transport: ImapTransport = {
    connect: (_options, done) => { if (security === "tls") return encrypt(socket, host, { certificate }, done); setImmediate(done); return socket; },
    upgrade: (_plain, _options, done) => encrypt(socket, host, { certificate }, done),
  };
  const client = new ImapFlow({
    host, port, transport, secure: security === "tls", ...(security === "starttls" && { doSTARTTLS: true }),
    auth: { user: login.user, pass: login.password }, logger: false, connectionTimeout: ms, greetingTimeout: ms,
    clientInfo: { name: "NewHarness", version: false, vendor: false, "support-url": false, os: false },
    disableAutoIdle: true,
    // Packed answers could grow without end after they were counted.
    disableCompression: true,
    maxLineLength: 8 * megabyte, maxLiteralSize: most.mailBytes, maxResponseSize: most.mailBytes + megabyte, maxResponseTokens: 200_000,
  });
  client.on("error", () => { /* what is under way fails with it */ });
  try { await within(socket, host, { bytes: opening.bytes, ms }, () => client.connect()); } catch (error) {
    client.close();
    socket.destroy();
    throw mailError(error, host);
  }
  return new OpenMailbox(client, socket, host);
}

const uses: Record<string, FolderUse> = { "\\All": "all", "\\Drafts": "drafts", "\\Sent": "sent", "\\Trash": "bin", "\\Inbox": "inbox" };

class OpenMailbox implements Mailbox {
  readonly #client: ImapFlow;
  readonly #socket: Socket;
  readonly #host: string;
  #turn: Promise<unknown> = Promise.resolve();
  /** Why the connection ended. What was under way only says that it did. */
  #ended: unknown;

  constructor(client: ImapFlow, socket: Socket, host: string) { this.#client = client; this.#socket = socket; this.#host = host; client.on("error", (error) => { this.#ended ??= error; }); }

  #next<T>(budget: Budget, work: () => Promise<T>): Promise<T> {
    const done = this.#turn.then(async () => {
      if (!this.#client.usable) throw new AccountError("unreachable", `The connection to ${this.#host} is closed.`);
      try { return await within(this.#socket, this.#host, budget, work); } catch (error) { throw mailError((error as LibraryError).code === "NoConnection" ? this.#ended ?? error : error, this.#host); }
    });
    this.#turn = done.catch(() => { /* reported to whoever asked */ });
    return done;
  }
  #in<T>(folder: string, budget: Budget, work: (validity: string) => Promise<T>, change = false): Promise<T> {
    return this.#next(budget, async () => {
      noLineBreak("The name of a folder", folder);
      return await work(String((await this.#client.mailboxOpen(folder, { readOnly: !change })).uidValidity));
    });
  }

  folders() {
    return this.#next(small, async () => (await this.#client.list()).filter(({ flags }) => !flags.has("\\Noselect") && !flags.has("\\NonExistent"))
      .map(({ path, specialUse }) => ({ path, use: uses[specialUse ?? ""] ?? null })));
  }

  search(folder: string, query: MailQuery, limit: number) {
    return this.#in(folder, small, async (validity) => {
      const found = await this.#client.search(asSearch(query), { uid: true });
      if (!Array.isArray(found)) throw new AccountError("refused", `${this.#host} refused the search.`);
      // A range without an end always holds the last mail, also when it lies below the start.
      const wanted = found.filter((uid) => uid > (query.aboveUid ?? 0)).sort((a, b) => (query.oldest ? a - b : b - a)).slice(0, Math.max(1, Math.min(limit, most.mails)));
      if (!wanted.length) return { validity, mails: [] };
      const mails = await this.#client.fetchAll(wanted.join(","), { uid: true, flags: true, envelope: true, bodyStructure: true, size: true, internalDate: true, headers: ["X-NewHarness"] }, { uid: true });
      const byUid = new Map(mails.map((mail) => [mail.uid, mail]));
      return { validity, mails: wanted.flatMap((uid) => { const mail = byUid.get(uid); return mail ? [headOf(mail, mail.headers?.toString() ?? "")] : []; }) };
    });
  }

  text(folder: string, uid: number) {
    return this.#in(folder, large, async () => {
      const { mail, headers, contents } = await this.#measured(uid);
      const read = async (part: MessageStructureObject | null) => (part ? (await this.#part(uid, part, true)).toString() : null);
      const [plain, html] = [await read(contents.plain), await read(contents.html)];
      return { head: headOf(mail, headers), plain, html, messageId: ids(field(headers, "message-id"))[0] ?? "", references: ids(field(headers, "references")), replyTo: everyone(mail.envelope?.replyTo) };
    });
  }

  file(folder: string, uid: number, number: number) {
    return this.#in(folder, large, async () => {
      const part = (await this.#measured(uid)).contents.files[number - 1];
      if (!part) throw new AccountError("gone", `This mail has no file number ${number}.`);
      return await this.#part(uid, part, false);
    });
  }

  whole(folder: string, uid: number) {
    return this.#in(folder, large, async () => {
      // A draft that another program replaced can stay there with this mark, and without UIDPLUS so does one that was sent.
      if ((await this.#measured(uid)).mail.flags?.has("\\Deleted")) throw gone();
      const mail = await this.#client.fetchOne(String(uid), { uid: true, source: true }, { uid: true });
      if (!mail || !mail.source) throw gone();
      return mail.source;
    });
  }

  append(folder: string, bytes: Buffer, flags: string[]) {
    return this.#next(large, async () => {
      noLineBreak("The name of a folder", folder);
      if (bytes.length > most.mailBytes) throw new AccountError("limit", "This mail is larger than 50 MB.");
      const kept = await this.#client.append(folder, bytes, flags);
      if (!kept) throw new AccountError("refused", `${this.#host} did not take the mail.`);
      return { uid: kept.uid ?? null };
    });
  }

  move(folder: string, uids: number[], to: string) {
    return this.#in(folder, small, async () => {
      noLineBreak("The name of a folder", to);
      const range = rangeOf(uids);
      const { capabilities } = this.#client;
      const alone = capabilities.has("MOVE") || capabilities.has("UIDPLUS");
      const moved = alone ? await this.#client.messageMove(range, to, { uid: true }) : await this.#client.messageCopy(range, to, { uid: true });
      if (!moved) throw new AccountError("refused", `${this.#host} could not move this to "${said(to)}".`);
      if (!alone) await this.#flag(range, "\\Deleted", true);
    }, true);
  }

  mark(folder: string, uids: number[], read: boolean) {
    return this.#in(folder, small, () => this.#flag(rangeOf(uids), "\\Seen", read), true);
  }

  removeSent(folder: string, uid: number) {
    return this.#in(folder, small, async () => {
      // Without this ability a server removes every mail that is marked, also those another program marked. Ours is then only marked.
      if (!this.#client.capabilities.has("UIDPLUS")) return await this.#flag(rangeOf([uid]), "\\Deleted", true);
      if (!await this.#client.messageDelete(rangeOf([uid]), { uid: true })) throw new AccountError("refused", `${this.#host} did not remove the draft.`);
    }, true);
  }

  async close() {
    if (this.#client.usable) await Promise.race([this.#client.logout().catch(() => { /* it is closed below */ }), new Promise((resolve) => { setTimeout(resolve, 1000).unref(); })]);
    this.#client.close();
    this.#socket.destroy();
  }

  async #flag(range: string, flag: string, on: boolean): Promise<void> {
    const done = on ? await this.#client.messageFlagsAdd(range, [flag], { uid: true }) : await this.#client.messageFlagsRemove(range, [flag], { uid: true });
    if (!done) throw new AccountError("refused", `${this.#host} did not change the mail.`);
  }

  /** Looks at how large a mail is, and at how it is built, before anything of it is fetched whole. */
  async #measured(uid: number) {
    const range = rangeOf([uid]);
    const start = await this.#client.fetchOne(range, { uid: true, size: true, source: { start: 0, maxLength: most.headerBytes + 4 } }, { uid: true });
    if (!start) throw gone();
    if ((start.size ?? 0) > most.mailBytes) throw new AccountError("limit", "This mail is larger than 50 MB. Open it in your mail program.");
    const source = start.source ?? Buffer.alloc(0);
    const end = source.indexOf("\r\n\r\n");
    if (end < 0 && source.length > most.headerBytes) throw new AccountError("limit", "This mail has more than 100 KB of header lines. Open it in your mail program.");
    const mail = await this.#client.fetchOne(range, { uid: true, flags: true, envelope: true, bodyStructure: true, size: true, internalDate: true }, { uid: true });
    if (!mail) throw gone();
    if (countParts(mail.bodyStructure) > most.parts) throw new AccountError("limit", "This mail has more than 200 parts. Open it in your mail program.");
    return { mail, headers: source.subarray(0, end < 0 ? source.length : end + 2).toString(), contents: contentsOf(mail.bodyStructure) };
  }

  /** The bytes of one part. A text for reading is turned into UTF-8; a file stays as it is. */
  async #part(uid: number, part: MessageStructureObject, asText: boolean): Promise<Buffer> {
    const { content } = await this.#client.download(rangeOf([uid]), part.part ?? "1", { uid: true, maxBytes: most.mailBytes + 1, chunkSize: megabyte, decodeText: asText }) as { content?: Readable };
    const pieces: Buffer[] = [];
    let bytes = 0;
    for await (const piece of content ?? []) { pieces.push(piece as Buffer); bytes += (piece as Buffer).length; }
    if (bytes > most.mailBytes) throw new AccountError("limit", "This part of the mail is larger than 50 MB.");
    return Buffer.concat(pieces);
  }
}

const gone = () => new AccountError("gone", "That mail is no longer there.");

function rangeOf(uids: number[]): string {
  if (!uids.length || uids.some((uid) => !Number.isSafeInteger(uid) || uid < 1)) throw new AccountError("invalid", "That is not a mail.");
  if (uids.length > most.changed) throw new AccountError("limit", "At most 100 mails can be changed at once.");
  return uids.join(",");
}

function asSearch({ text, from, to, subject, after, before, unread, aboveUid, messageId }: MailQuery): SearchObject {
  noLineBreak("What is searched for", text, from, to, subject, messageId);
  const day = (name: string, value: string) => {
    const date = new Date(`${value}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(date.getTime())) throw new AccountError("invalid", `"${name}" has to be a day such as 2027-01-31.`);
    return date;
  };
  const query: SearchObject = {
    ...(text && { text }), ...(from && { from }), ...(to && { to }), ...(subject && { subject }), ...(after && { since: day("after", after) }), ...(before && { before: day("before", before) }),
    ...(unread !== undefined && { seen: !unread }), ...(aboveUid !== undefined && { uid: `${aboveUid + 1}:*` }), ...(messageId && { header: { "message-id": messageId } }),
  };
  return Object.keys(query).length ? query : { all: true };
}

type Contents = { plain: MessageStructureObject | null; html: MessageStructureObject | null; files: MessageStructureObject[] };

/** The first plain text and the first HTML are what a person reads. Every other part is a file, so that none is passed over in silence. */
function contentsOf(structure: MessageStructureObject | undefined): Contents {
  const contents: Contents = { plain: null, html: null, files: [] };
  const look = (part: MessageStructureObject) => {
    if (part.type.startsWith("multipart/")) { for (const child of part.childNodes ?? []) look(child); return; }
    const isText = part.disposition !== "attachment" && !fileName(part);
    if (isText && part.type === "text/plain" && !contents.plain) contents.plain = part;
    else if (isText && part.type === "text/html" && !contents.html) contents.html = part;
    else contents.files.push(part);
  };
  if (structure) look(structure);
  return contents;
}
const countParts = (part: MessageStructureObject | undefined): number => (part ? (part.childNodes ?? []).reduce((sum, child) => sum + countParts(child), 1) : 0);
const fileName = (part: MessageStructureObject) => said(part.dispositionParameters?.filename ?? part.parameters?.name ?? "");

function headOf(mail: FetchMessageObject, headers: string): MailHead {
  const { envelope, flags, size, uid, bodyStructure } = mail;
  const dates = [envelope?.date, mail.internalDate].map((date) => new Date(date ?? Number.NaN)).filter((date) => !Number.isNaN(date.getTime()));
  return {
    uid, from: everyone(envelope?.from)[0] ?? "", to: everyone(envelope?.to), cc: everyone(envelope?.cc), subject: oneLine(envelope?.subject ?? "").slice(0, 1000), date: dates[0]?.toISOString() ?? "",
    unread: !flags?.has("\\Seen"), bytes: size ?? 0,
    files: contentsOf(bodyStructure).files.slice(0, most.parts).map((part, at) => ({
      name: fileName(part) || `file-${at + 1}${part.type === "message/rfc822" ? ".eml" : ""}`, mediaType: said(part.type),
      // Base64 makes 78 characters of 57 bytes, with the line break.
      bytes: part.encoding?.toLowerCase() === "base64" ? Math.round((part.size ?? 0) * 57 / 78) : part.size ?? 0,
    })),
    notice: field(headers, "x-newharness").toLowerCase() === "notice",
  };
}
const everyone = (people: MessageAddressObject[] | undefined): string[] => (people ?? []).map(person).filter(Boolean);
function person({ name, address }: MessageAddressObject): string {
  const [shown, bare] = [said(name ?? ""), said(address ?? "")];
  if (!shown || shown === bare) return bare;
  return `${/^[\p{L}\p{N} '_-]+$/u.test(shown) ? shown : `"${shown.replace(/["\\]/g, "\\$&")}"`} <${bare}>`;
}
/** The first header field of that name, on one line. */
function field(headers: string, name: string): string {
  const line = headers.replace(/\r\n[ \t]+/g, " ").split("\r\n").find((each) => each.toLowerCase().startsWith(`${name}:`));
  return line?.slice(name.length + 1).trim() ?? "";
}
const ids = (text: string): string[] => (text.match(/<[^<>\s]+>/g) ?? []).slice(-most.mails);

/** Builds a mail. Whatever stands in a header field is refused when it holds a line break, because the rest would become a field of its own. */
export async function composeMail(mail: MailToCompose): Promise<Buffer> {
  const { from, to, cc, subject, text, messageId, inReplyTo, references = [], files, notice } = mail;
  noLineBreak("An address or subject", from, ...to, ...cc, subject);
  noLineBreak("The id of a mail", messageId, inReplyTo, ...references);
  noLineBreak("The name or kind of a file", ...files.flatMap(({ name, mediaType }) => [name, mediaType]));
  for (const address of [from, ...to, ...cc]) onlyOne(address);
  if (to.length + cc.length > most.receivers) throw new AccountError("limit", "A mail can go to at most 50 people.");
  if (text.length > most.characters) throw new AccountError("limit", "A mail can have at most 50,000 characters.");
  if (files.reduce((sum, { bytes }) => sum + bytes.length, 0) > most.fileBytes) throw new AccountError("limit", "The files of a mail can be at most 15 MB together.");
  return await new MailComposer({
    from, to, cc, subject, text, messageId, references, ...(inReplyTo && { inReplyTo }),
    attachments: files.map(({ name, mediaType, bytes }) => ({ filename: name, contentType: mediaType, content: bytes, contentTransferEncoding: "base64" })),
    ...(notice && { headers: { "Auto-Submitted": "auto-generated", "X-NewHarness": "notice" } }),
    newline: "win", disableFileAccess: true, disableUrlAccess: true,
  }).compile().build();
}
/** A comma or a group in one address would add receivers nobody counted or showed. */
function onlyOne(address: string): void {
  const [first, ...more] = addressparser(address);
  if (more.length || !first || !("address" in first) || !isAddress(first.address ?? "")) throw new AccountError("invalid", `"${said(address)}" is not one mail address.`);
}
const isAddress = (text: string) => /^[^\s<>,;:"()]+@[^\s<>,;:"()@]+$/.test(text);

/**
 * Hands `bytes` over to the outgoing server, once. "uncertain" when the connection broke after everything was handed over and before the server answered: it may have gone out.
 * It goes to every receiver or to none.
 */
export async function handOver(connect: Connect, server: MailServer, login: MailLogin, envelope: { from: string; to: string[] }, bytes: Buffer, limits: { opening?: number } = {}): Promise<"sent" | "uncertain"> {
  noLineBreak("A user name or password", login.user, login.password);
  noLineBreak("An address or subject", envelope.from, ...envelope.to);
  if (!envelope.to.length || ![envelope.from, ...envelope.to].every(isAddress)) throw new AccountError("invalid", "A mail needs a sender and receivers with bare addresses.");
  if (envelope.to.length > most.receivers) throw new AccountError("limit", "A mail can go to at most 50 people.");
  const { host } = server;
  const ms = limits.opening ?? opening.ms;
  const socket = await dial(connect, server, ms);
  let handed = false;
  try {
    const smtp = await signInOutgoing(socket, server, login, ms);
    // nodemailer notes on this object which receivers were turned down, and asks for the mail only after that.
    const wanted: { from: string; to: string[]; size: number; use8BitMime: boolean; rejected?: string[] } = { ...envelope, size: bytes.length, use8BitMime: bytes.some((byte) => byte > 127) };
    let at = 0;
    const mail = new Readable({
      read() {
        if (wanted.rejected?.length) { this.destroy(new Error("a receiver was turned down")); return; }
        const piece = bytes.subarray(at, at += 65_536);
        // Only a mail that is complete can go out.
        if (at >= bytes.length) handed = true;
        this.push(piece);
        if (handed) this.push(null);
      },
    });
    mail.on("error", () => { /* reported by `send` */ });
    await within(socket, host, { bytes: opening.bytes, ms: 2 * large.ms }, () => new Promise<void>((resolve, reject) => {
      smtp.on("error", reject);
      smtp.on("end", () => reject(new Error("the connection was closed")));
      smtp.send(wanted, mail, (error) => { if (error) reject(wanted.rejected?.length ? new AccountError("refused", `${host} does not send to ${said(wanted.rejected.join(", "))}. Nothing was sent.`) : error); else resolve(); });
    }));
    return "sent";
  } catch (error) {
    // An answer, whatever it says, is certain.
    if (handed && answerOf(error) === null) return "uncertain";
    throw mailError(error, host);
  } finally { socket.destroy(); }
}

/** Signs in to the outgoing server and leaves again, to see whether mails could be sent. */
export async function tryOutgoing(connect: Connect, server: MailServer, login: MailLogin): Promise<void> {
  noLineBreak("A user name or password", login.user, login.password);
  const socket = await dial(connect, server, opening.ms);
  try { await signInOutgoing(socket, server, login, opening.ms); } catch (error) { throw mailError(error, server.host); } finally { socket.destroy(); }
}

const signInOutgoing = (socket: Socket, server: MailServer, login: MailLogin, ms: number): Promise<SMTPConnection> => within(socket, server.host, { bytes: opening.bytes, ms }, async () => {
  const { host, port } = server;
  const secure = await encryptOutgoing(socket, server);
  const connection = new SMTPConnection({ connection: secure, secure: true, secured: true, host, port, name: ownName, connectionTimeout: ms, greetingTimeout: ms, socketTimeout: large.ms, maxResponseSize: 64 * 1024 });
  await new Promise<void>((resolve, reject) => { connection.on("error", reject); connection.connect((error) => { if (error) reject(error); else resolve(); }); });
  await new Promise<void>((resolve, reject) => { connection.login({ credentials: { user: login.user, pass: login.password } }, (error) => { if (error) reject(error); else resolve(); }); });
  return connection;
});

/**
 * The connection to the outgoing server, encrypted. Asking for the encryption is done here and not by nodemailer:
 * that one would greet a server with another certificate before anybody could look at it.
 */
async function encryptOutgoing(socket: Socket, { host, security, certificate }: MailServer): Promise<Socket> {
  if (security === "starttls") {
    const ask = answers(socket, host);
    if (!(await ask()).startsWith("220")) throw new AccountError("refused", `${host} does not take mail now.`);
    if (!/^250[ -]STARTTLS\s*$/im.test(await ask(`EHLO ${ownName}`)) || !(await ask("STARTTLS", true)).startsWith("220")) throw noEncryption(host);
  }
  const encrypted = await new Promise<Socket>((resolve, reject) => {
    const secure = encrypt(socket, host, { certificate }, () => resolve(secure));
    secure.once("error", (error) => { const known = accountError(error, host); reject(known.code === "unreachable" ? noEncryption(host) : known); });
  });
  // The greeting came before the encryption, and nodemailer waits for one.
  if (security === "starttls") encrypted.unshift("220 encrypted\r\n");
  return encrypted;
}
const noEncryption = (host: string) => new AccountError("encryption", `${host} did not encrypt the connection. The password was not sent.`);

/** Asks an outgoing server one line at a time. After the `last` one the connection is left for the encryption, and nothing may have come with the answer. */
function answers(socket: Socket, host: string): (line?: string, last?: boolean) => Promise<string> {
  let text = "";
  return (line, last = false) => new Promise((resolve, reject) => {
    const end = () => { socket.off("data", read); socket.off("close", closed); socket.pause(); };
    const closed = () => { end(); reject(new Error("the connection was closed")); };
    const read = (piece: Buffer) => {
      text += piece.toString("latin1");
      const answer = /^(?:\d{3}-[^\n]*\n)*\d{3}(?: [^\n]*)?\n/.exec(text)?.[0];
      if (answer === undefined) { if (text.length > 64 * 1024) { end(); reject(tooMuch(host)); } return; }
      text = text.slice(answer.length);
      end();
      if (last && text) reject(noEncryption(host)); else resolve(answer);
    };
    socket.on("data", read);
    socket.once("close", closed);
    if (line !== undefined) socket.write(`${line}\r\n`);
    socket.resume();
  });
}

const tooLarge = new Set(["LineTooLarge", "LiteralTooLarge", "ResponseTooLarge", "TooManyTokens", "EPROTOCOL"]);
type LibraryError = { code?: unknown; responseCode?: unknown; response?: unknown; responseStatus?: unknown; responseText?: unknown; serverResponseCode?: unknown; tlsFailed?: unknown; authenticationFailed?: unknown };
const answerOf = (error: unknown): number | null => { const code = (error as LibraryError).responseCode; return typeof code === "number" && code > 0 ? code : null; };

function mailError(error: unknown, host: string): AccountError {
  const known = accountError(error, host);
  if (known.code !== "unreachable" || known === error) return known;
  const { code, response, responseStatus, responseText, tlsFailed, authenticationFailed } = error as LibraryError;
  if (tooLarge.has(String(code))) return tooMuch(host);
  if (tlsFailed) return noEncryption(host);
  // A server that has no time for anybody now says nothing about the password.
  const busy = ["UNAVAILABLE", "LIMIT", "INUSE"].includes(String(error instanceof Error && (error as LibraryError).serverResponseCode)) || (answerOf(error) ?? 500) < 500;
  if ((authenticationFailed || code === "EAUTH") && !busy) return new AccountError("password", "The password was refused. Use an app password, not your usual one.");
  if (responseStatus === "NO" || responseStatus === "BAD") return new AccountError("refused", `${host} refused this: ${said(String(responseText ?? "no reason given"))}`);
  if (answerOf(error) !== null) return new AccountError("refused", `${host} refused this: ${said(String(response))}`);
  return known;
}
