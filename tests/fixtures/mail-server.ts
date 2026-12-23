import { type AddressInfo, createServer, type Server, type Socket } from "node:net";
import { createServer as createTlsServer, TLSSocket } from "node:tls";
import type { Certificate } from "./sealed.ts";

export type StoredMail = { uid: number; bytes: Buffer; flags: Set<string>; /** Day it came, as an ISO date. */ day: string };
export type Folder = { /** As in `\\Sent`. */ use?: string; validity: number; next: number; mails: StoredMail[] };
type Seen = { line: string; secure: boolean };

export type MailServerOptions = {
  certificate: Certificate;
  security: "tls" | "starttls";
  user?: string; password?: string;
  /** What the mailbox can do beside the basics. */
  abilities?: string[];
  /** How a request to encrypt ends: not offered at all, refused, or with a line slipped in before the encryption. */
  encryption?: "works" | "missing" | "refused" | "injected";
  /** Greets as if the person were signed in already. */
  greetsSignedIn?: boolean;
  /** Sends without end at this command (`GREETING` for the start), one long line or one line after another. */
  endless?: { at: string; what: "line" | "lines" };
  /** What both sides answer to any sign-in, after the tag for the mailbox. */
  answersSignIn?: { imap: string; smtp: string };
  /** Never answers this command. */
  silentAt?: string;
  /** Receivers the outgoing side turns down. */
  refuses?: string[];
  /** Closes the outgoing connection once the whole mail is there, without an answer. */
  dropsAfterData?: boolean;
  /** Closes it as soon as a first piece of the mail came. */
  dropsInData?: boolean;
  /** Answers the whole mail with this line. */
  answersData?: string;
};

export type MailServer = {
  imap: number; smtp: number;
  folders: Map<string, Folder>;
  /** Every line the mailbox and the outgoing side received. A password is in here when it was sent. */
  seen: Seen[];
  logins: string[];
  sent: { from: string; to: string[]; bytes: Buffer }[];
  put: (folder: string, mail: string | Buffer, extra?: { flags?: string[]; day?: string }) => number;
  close: () => Promise<void>;
};

/** A small mail server for tests: IMAP and SMTP on 127.0.0.1, with the commands this app uses and no others. */
export async function startMailServer(options: MailServerOptions): Promise<MailServer> {
  const folders = new Map<string, Folder>([
    ["INBOX", { validity: 7, next: 1, mails: [] }],
    ["Drafts", { use: "\\Drafts", validity: 8, next: 1, mails: [] }],
    ["Sent", { use: "\\Sent", validity: 9, next: 1, mails: [] }],
    ["Bin", { use: "\\Trash", validity: 10, next: 1, mails: [] }],
  ]);
  const state: MailServer = {
    imap: 0, smtp: 0, folders, seen: [], logins: [], sent: [],
    put: (folder, mail, extra = {}) => store(folders.get(folder)!, Buffer.from(mail), extra.flags ?? [], extra.day),
    close: async () => { for (const socket of open) socket.destroy(); await Promise.all(servers.map((server) => new Promise((resolve) => { server.close(resolve); }))); },
  };
  const open = new Set<Socket>();
  const servers: Server[] = [];
  const listen = async (talk: (socket: Socket, secure: boolean) => void): Promise<number> => {
    const begin = (socket: Socket) => {
      open.add(socket);
      socket.on("error", () => { /* the other side left */ });
      socket.once("close", () => open.delete(socket));
      talk(socket, options.security === "tls");
    };
    const { key, cert } = options.certificate;
    const server = options.security === "tls" ? createTlsServer({ key, cert }, begin) : createServer(begin);
    server.on("tlsClientError", () => { /* the client did not like the certificate */ });
    await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
    servers.push(server);
    return (server.address() as AddressInfo).port;
  };
  state.imap = await listen((socket, secure) => new Imap(options, state, secure).talk(socket));
  state.smtp = await listen((socket, secure) => new Smtp(options, state, secure).talk(socket));
  return state;
}

function store(folder: Folder, bytes: Buffer, flags: string[], day = "2026-12-20"): number {
  const uid = folder.next++;
  folder.mails.push({ uid, bytes, flags: new Set(flags), day });
  return uid;
}

/** Writes until the other side closes, no faster than it reads. */
function pourOut(socket: Socket, piece: string): void {
  const chunk = Buffer.from(piece.repeat(Math.ceil(65_536 / piece.length)));
  const go = () => { while (!socket.destroyed && socket.writable) if (!socket.write(chunk)) { socket.once("drain", go); return; } };
  go();
}

function encryptServerSide(socket: Socket, { key, cert }: Certificate): TLSSocket {
  const secure = new TLSSocket(socket, { isServer: true, key, cert });
  secure.on("error", () => { /* the client did not like the certificate */ });
  return secure;
}

type Token = string | Token[];

class Imap {
  readonly #options: MailServerOptions;
  readonly #state: MailServer;
  #secure: boolean;
  #socket!: Socket;
  #rest = Buffer.alloc(0);
  /** The command so far, and the literals in it. A literal stands in the text as \0 and its number. */
  #command = "";
  #literals: Buffer[] = [];
  #wanted: number | null = null;
  #signingIn: string | null = null;
  #folder: Folder | null = null;
  readonly #onData = (chunk: Buffer) => { this.#rest = Buffer.concat([this.#rest, chunk]); this.#read(); };

  constructor(options: MailServerOptions, state: MailServer, secure: boolean) { this.#options = options; this.#state = state; this.#secure = secure; }

  talk(socket: Socket): void {
    this.#listen(socket);
    if (this.#pours("GREETING")) return;
    this.#say(this.#options.greetsSignedIn ? "* PREAUTH welcome back" : "* OK ready");
  }
  #listen(socket: Socket): void { this.#socket = socket; socket.on("data", this.#onData); }
  #say(line: string | Buffer): void { if (!this.#socket.destroyed) { this.#socket.write(line); this.#socket.write("\r\n"); } }
  #pours(at: string): boolean {
    if (this.#options.silentAt === at) return true;
    if (this.#options.endless?.at !== at) return false;
    pourOut(this.#socket, this.#options.endless.what === "line" ? "* OK ".padEnd(1000, "x") : `${"* OK still here ".padEnd(1000, "x")}\r\n`);
    return true;
  }

  #read(): void {
    for (;;) {
      if (this.#wanted !== null) {
        if (this.#rest.length < this.#wanted) return;
        this.#literals.push(this.#rest.subarray(0, this.#wanted));
        this.#rest = this.#rest.subarray(this.#wanted);
        this.#wanted = null;
      }
      const end = this.#rest.indexOf("\r\n");
      if (end < 0) return;
      const line = this.#rest.subarray(0, end).toString("latin1");
      this.#rest = this.#rest.subarray(end + 2);
      const literal = /\{(\d+)(\+?)\}$/.exec(line);
      if (literal) {
        this.#command += `${line.slice(0, literal.index)}\0${this.#literals.length} `;
        this.#wanted = Number(literal[1]);
        if (!literal[2]) this.#say("+ go on");
        continue;
      }
      const whole = this.#command + line;
      const literals = this.#literals;
      [this.#command, this.#literals] = ["", []];
      this.#state.seen.push({ line: whole, secure: this.#secure });
      if (this.#signingIn) { const tag = this.#signingIn; this.#signingIn = null; this.#signIn(tag, Buffer.from(whole, "base64").toString().split("\0").slice(1)); continue; }
      if (this.#answer(whole, literals) === "stop") return;
    }
  }

  #signIn(tag: string, [user, password]: string[]): void {
    this.#state.logins.push(user ?? "");
    const right = user === (this.#options.user ?? "ada") && password === (this.#options.password ?? "secret");
    if (this.#options.answersSignIn) { this.#say(`${tag} ${this.#options.answersSignIn.imap}`); return; }
    this.#say(right ? `${tag} OK signed in` : `${tag} NO [AUTHENTICATIONFAILED] wrong password`);
  }

  #abilities(): string {
    const offer = !this.#secure && (this.#options.encryption ?? "works") !== "missing" ? " STARTTLS" : "";
    return `CAPABILITY IMAP4rev1 ID NAMESPACE SPECIAL-USE AUTH=PLAIN ${(this.#options.abilities ?? ["UIDPLUS", "MOVE"]).join(" ")}${offer}`;
  }

  #answer(line: string, literals: Buffer[]): "stop" | undefined {
    const [tag, first, ...others] = tokens(line, literals);
    const isUid = String(first).toUpperCase() === "UID";
    const name = String(isUid ? others.shift() : first).toUpperCase();
    const ok = (code = "") => this.#say(`${String(tag)} OK ${code}done`);
    const no = (why: string) => this.#say(`${String(tag)} NO ${why}`);
    const mails = () => (this.#folder?.mails ?? []).filter((mail) => inSet(String(others[0]), mail.uid, this.#folder!.next - 1));
    if (this.#pours(name)) return "stop";
    switch (name) {
      case "CAPABILITY": this.#say(`* ${this.#abilities()}`); return void ok();
      case "STARTTLS": {
        if (this.#options.encryption === "refused") return void no("not now");
        this.#socket.off("data", this.#onData);
        const plain = this.#socket;
        plain.write(`${String(tag)} OK begin\r\n${this.#options.encryption === "injected" ? "* OK slipped in\r\n" : ""}`);
        this.#secure = true;
        this.#listen(encryptServerSide(plain, this.#options.certificate));
        return "stop";
      }
      case "AUTHENTICATE":
        if (others[1] !== undefined) return void this.#signIn(String(tag), Buffer.from(String(others[1]), "base64").toString().split("\0").slice(1));
        this.#signingIn = String(tag);
        return void this.#say("+ ");
      case "LOGIN": return void this.#signIn(String(tag), others.map(String));
      case "ID": this.#say("* ID NIL"); return void ok();
      case "NAMESPACE": this.#say('* NAMESPACE (("" "/")) NIL NIL'); return void ok();
      case "LIST": case "LSUB":
        for (const [path, folder] of this.#state.folders) this.#say(`* ${name} (\\HasNoChildren${folder.use && name === "LIST" ? ` ${folder.use}` : ""}) "/" ${quote(path)}`);
        return void ok();
      case "SELECT": case "EXAMINE": {
        const folder = this.#state.folders.get(String(others[0]));
        if (!folder) return void no("[NONEXISTENT] no such folder");
        this.#folder = folder;
        this.#say(`* ${folder.mails.length} EXISTS`);
        this.#say("* FLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft)");
        this.#say("* OK [PERMANENTFLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft \\*)] flags");
        this.#say(`* OK [UIDVALIDITY ${folder.validity}] validity`);
        this.#say(`* OK [UIDNEXT ${folder.next}] next`);
        return void ok(name === "SELECT" ? "[READ-WRITE] " : "[READ-ONLY] ");
      }
      case "SEARCH": this.#say(`* SEARCH ${(this.#folder?.mails ?? []).filter((mail) => fits(mail, others.slice(), this.#folder!.next - 1)).map((mail) => mail.uid).join(" ")}`); return void ok();
      case "FETCH":
        for (const mail of mails()) this.#say(fetched(this.#folder!.mails.indexOf(mail) + 1, mail, others[1]!, line));
        return void ok();
      case "STORE":
        for (const mail of mails()) {
          for (const flag of others[2] as string[]) { if (String(others[1]).startsWith("-")) mail.flags.delete(flag); else mail.flags.add(flag); }
          this.#say(`* ${this.#folder!.mails.indexOf(mail) + 1} FETCH (UID ${mail.uid} FLAGS (${[...mail.flags].join(" ")}))`);
        }
        return void ok();
      case "COPY": case "MOVE": {
        const target = this.#state.folders.get(String(others[1]));
        if (!target) return void no("[TRYCREATE] no such folder");
        const chosen = mails();
        const made = chosen.map((mail) => store(target, mail.bytes, [...mail.flags], mail.day));
        const code = chosen.length ? `[COPYUID ${target.validity} ${chosen.map((mail) => mail.uid).join(",")} ${made.join(",")}] ` : "";
        if (name === "MOVE") { if (code) this.#say(`* OK ${code}moved`); this.#remove(chosen); return void ok(); }
        return void ok(code);
      }
      case "EXPUNGE": this.#remove((isUid ? mails() : this.#folder!.mails.slice()).filter((mail) => mail.flags.has("\\Deleted"))); return void ok();
      case "APPEND": {
        const folder = this.#state.folders.get(String(others[0]));
        if (!folder) return void no("[TRYCREATE] no such folder");
        const uid = store(folder, literals.at(-1)!, Array.isArray(others[1]) ? others[1].map(String) : []);
        return void ok((this.#options.abilities ?? ["UIDPLUS"]).includes("UIDPLUS") ? `[APPENDUID ${folder.validity} ${uid}] ` : "");
      }
      case "LOGOUT": this.#say("* BYE until later"); ok(); this.#socket.end(); return "stop";
      default: return void ok();
    }
  }
  #remove(gone: StoredMail[]): void {
    for (const mail of gone) {
      const at = this.#folder!.mails.indexOf(mail);
      this.#folder!.mails.splice(at, 1);
      this.#say(`* ${at + 1} EXPUNGE`);
    }
  }
}

/** Words, "quoted words", literals and (lists) of a command. `BODY.PEEK[...]<..>` stays one word. */
function tokens(line: string, literals: Buffer[]): Token[] {
  const lists: Token[][] = [[]];
  for (const [part, quoted, literal] of line.matchAll(/"((?:[^"\\]|\\.)*)"|\0(\d+)|[()]|[^\s()"\0[]+(?:\[[^\]]*\](?:<[\d.]+>)?)?/g)) {
    if (part === "(") lists.push([]);
    else if (part === ")") { const list = lists.pop()!; lists.at(-1)!.push(list); }
    else lists.at(-1)!.push(literal !== undefined ? literals[Number(literal)]!.toString() : quoted !== undefined ? quoted.replace(/\\(.)/g, "$1") : part);
  }
  return lists[0]!;
}

function inSet(set: string, uid: number, last: number): boolean {
  return set.split(",").some((range) => {
    const [from = 0, to = from] = range.split(":").map((end) => (end === "*" ? last : Number(end)));
    return uid >= Math.min(from, to) && uid <= Math.max(from, to);
  });
}

function fits(mail: StoredMail, wanted: Token[], last: number): boolean {
  const { headers } = parseMail(mail.bytes);
  const has = (text: string, part: Token | undefined) => text.toLowerCase().includes(String(part).toLowerCase());
  while (wanted.length) {
    const key = wanted.shift()!;
    if (Array.isArray(key)) { if (!fits(mail, key.slice(), last)) return false; continue; }
    const word = key.toUpperCase();
    const right = word === "ALL" ? true : word === "UNSEEN" ? !mail.flags.has("\\Seen") : word === "SEEN" ? mail.flags.has("\\Seen")
      : word === "CHARSET" ? Boolean(wanted.shift())
      : word === "TEXT" ? has(mail.bytes.toString(), wanted.shift())
      : word === "FROM" || word === "TO" || word === "SUBJECT" ? has(headers.get(word.toLowerCase()) ?? "", wanted.shift())
      : word === "HEADER" ? has(headers.get(String(wanted.shift()).toLowerCase()) ?? "", wanted.shift())
      : word === "SINCE" ? mail.day >= isoDay(wanted.shift()) : word === "BEFORE" ? mail.day < isoDay(wanted.shift())
      : inSet(String(word === "UID" ? wanted.shift() : key), mail.uid, last);
    if (!right) return false;
  }
  return true;
}
const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function isoDay(text: Token | undefined): string {
  const [day = "", month = "", year] = String(text).split("-");
  return `${year}-${String(months.indexOf(month) + 1).padStart(2, "0")}-${day.padStart(2, "0")}`;
}
const imapDay = (day: string) => `${day.slice(8)}-${months[Number(day.slice(5, 7)) - 1]}-${day.slice(0, 4)}`;

const quote = (text: string | undefined) => (text === undefined ? "NIL" : `"${text.replace(/["\\]/g, "\\$&")}"`);

function fetched(number: number, mail: StoredMail, wanted: Token, line: string): Buffer {
  const parsed = parseMail(mail.bytes);
  const pieces: (string | Buffer)[] = [`* ${number} FETCH (UID ${mail.uid}`];
  // Read from the line itself, because a section can hold a list of its own.
  const items = Array.isArray(wanted) ? line : String(wanted);
  if (/\bFLAGS\b/.test(items)) pieces.push(` FLAGS (${[...mail.flags].join(" ")})`);
  if (/RFC822\.SIZE/.test(items)) pieces.push(` RFC822.SIZE ${mail.bytes.length}`);
  if (/INTERNALDATE/.test(items)) pieces.push(` INTERNALDATE "${imapDay(mail.day)} 08:00:00 +0000"`);
  if (/\bENVELOPE\b/.test(items)) pieces.push(` ENVELOPE ${envelope(parsed)}`);
  if (/BODYSTRUCTURE/.test(items)) pieces.push(` BODYSTRUCTURE ${structure(parsed)}`);
  for (const [, section = "", from, count] of items.matchAll(/BODY(?:\.PEEK)?\[([^\]]*)\](?:<(\d+)\.(\d+)>)?/g)) {
    const all = sectionOf(parsed, section);
    const part = from === undefined ? all : all.subarray(Number(from), Number(from) + Number(count));
    pieces.push(` BODY[${section}]${from === undefined ? "" : `<${from}>`} {${part.length}}\r\n`, part);
  }
  pieces.push(")");
  return Buffer.concat(pieces.map((piece) => Buffer.from(piece)));
}

export type ParsedMail = { headers: Map<string, string>; head: Buffer; body: Buffer; whole: Buffer; type: string; parameters: Map<string, string>; children: ParsedMail[] };

/** Reads a mail well enough for tests: its header lines, and the parts of a part. */
export function parseMail(whole: Buffer): ParsedMail {
  const end = whole.indexOf("\r\n\r\n");
  const [head, body] = end < 0 ? [whole, Buffer.alloc(0)] : [whole.subarray(0, end + 4), whole.subarray(end + 4)];
  const headers = new Map<string, string>();
  for (const line of head.toString().replace(/\r\n[ \t]+/g, " ").split("\r\n")) {
    const colon = line.indexOf(":");
    if (colon > 0) headers.set(line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim());
  }
  const { value, parameters } = valueOf(headers.get("content-type") ?? "text/plain");
  const children: ParsedMail[] = [];
  const boundary = parameters.get("boundary");
  if (value.startsWith("multipart/") && boundary) {
    const pieces = `\r\n${body.toString("latin1")}`.split(`\r\n--${boundary}`).slice(1, -1);
    for (const piece of pieces) children.push(parseMail(Buffer.from(piece.replace(/^[ \t]*\r\n/, ""), "latin1")));
  }
  return { headers, head, body, whole, type: value, parameters, children };
}
function valueOf(text: string): { value: string; parameters: Map<string, string> } {
  const parameters = new Map([...text.matchAll(/;\s*([\w*-]+)=(?:"([^"]*)"|([^;\s]*))/g)].map(([, name = "", quoted, plain]) => [name.toLowerCase(), quoted ?? plain ?? ""]));
  return { value: text.split(";")[0]!.trim().toLowerCase(), parameters };
}
function sectionOf(mail: ParsedMail, section: string): Buffer {
  const upper = section.toUpperCase();
  if (upper === "") return mail.whole;
  if (upper === "HEADER") return mail.head;
  if (upper === "TEXT") return mail.body;
  if (upper.startsWith("HEADER.FIELDS")) {
    const names = /\(([^)]*)\)/.exec(upper)![1]!.replaceAll('"', "").split(" ");
    const lines = [...mail.headers].filter(([name]) => names.includes(name.toUpperCase())).map(([name, value]) => `${name}: ${value}\r\n`);
    return Buffer.from(`${lines.join("")}\r\n`);
  }
  const [number, ...rest] = upper.split(".");
  const child = mail.children.length ? mail.children[Number(number) - 1] : mail;
  if (!child) return Buffer.alloc(0);
  if (!rest.length) return child.body;
  return rest[0] === "MIME" ? child.head : sectionOf(child, rest.join("."));
}
function list(parameters: Map<string, string>): string {
  return parameters.size ? `(${[...parameters].map(([name, value]) => `${quote(name)} ${quote(value)}`).join(" ")})` : "NIL";
}
function structure(part: ParsedMail): string {
  if (part.children.length) return `(${part.children.map(structure).join("")} ${quote(part.type.split("/")[1])} ${list(part.parameters)} NIL NIL)`;
  const [type = "text", subtype = "plain"] = part.type.split("/");
  const disposition = part.headers.get("content-disposition");
  const kept = disposition === undefined ? "NIL" : ((read) => `(${quote(read.value)} ${list(read.parameters)})`)(valueOf(disposition));
  return `(${quote(type)} ${quote(subtype)} ${list(part.parameters)} NIL NIL ${quote(part.headers.get("content-transfer-encoding") ?? "7bit")} ${part.body.length}${type === "text" ? " 1" : ""} NIL ${kept} NIL)`;
}
function envelope({ headers }: ParsedMail): string {
  const people = (name: string) => {
    const found = [...(headers.get(name) ?? "").matchAll(/(?:"([^"]*)"|([^,<"]*?))\s*<([^>]*)>|([^\s,<>"]+@[^\s,<>"]+)/g)];
    const each = found.map(([, quoted, plain, inside, bare]) => { const [box, host] = (inside ?? bare ?? "").split("@"); return `(${quote((quoted ?? plain)?.trim() || undefined)} NIL ${quote(box)} ${quote(host)})`; });
    return each.length ? `(${each.join("")})` : "NIL";
  };
  return `(${quote(headers.get("date"))} ${quote(headers.get("subject"))} ${["from", "sender", "reply-to", "to", "cc", "bcc"].map(people).join(" ")} ${quote(headers.get("in-reply-to"))} ${quote(headers.get("message-id"))})`;
}

class Smtp {
  readonly #options: MailServerOptions;
  readonly #state: MailServer;
  #secure: boolean;
  #socket!: Socket;
  #rest = Buffer.alloc(0);
  #from = "";
  #to: string[] = [];
  #inData = false;
  #signingIn = false;
  readonly #onData = (chunk: Buffer) => { this.#rest = Buffer.concat([this.#rest, chunk]); this.#read(); };

  constructor(options: MailServerOptions, state: MailServer, secure: boolean) { this.#options = options; this.#state = state; this.#secure = secure; }

  talk(socket: Socket): void { this.#listen(socket); if (!this.#pours("GREETING")) this.#say("220 ready"); }
  #listen(socket: Socket): void { this.#socket = socket; socket.on("data", this.#onData); }
  #say(line: string): void { if (!this.#socket.destroyed) this.#socket.write(`${line}\r\n`); }
  #pours(at: string): boolean {
    if (this.#options.silentAt === at) return true;
    if (this.#options.endless?.at !== at) return false;
    pourOut(this.#socket, this.#options.endless.what === "line" ? "x".repeat(1000) : `${"250-still here ".padEnd(1000, "x")}\r\n`);
    return true;
  }
  #read(): void {
    for (;;) {
      if (this.#inData) {
        if (this.#options.dropsInData && this.#rest.length) { this.#socket.destroy(); return; }
        const end = this.#rest.indexOf("\r\n.\r\n");
        if (end < 0) return;
        const bytes = Buffer.from(this.#rest.subarray(0, end + 2).toString("latin1").replace(/(^|\r\n)\.\./g, "$1."), "latin1");
        this.#rest = this.#rest.subarray(end + 5);
        this.#inData = false;
        if (!this.#options.answersData) this.#state.sent.push({ from: this.#from, to: this.#to, bytes });
        if (this.#options.dropsAfterData) { this.#socket.destroy(); return; }
        this.#say(this.#options.answersData ?? "250 taken");
        continue;
      }
      const end = this.#rest.indexOf("\r\n");
      if (end < 0) return;
      const line = this.#rest.subarray(0, end).toString();
      this.#rest = this.#rest.subarray(end + 2);
      this.#state.seen.push({ line, secure: this.#secure });
      if (this.#signingIn) { this.#signingIn = false; this.#signIn(line); continue; }
      const [name = "", ...others] = line.split(" ");
      const command = name.toUpperCase();
      if (this.#pours(command)) return;
      const address = /<([^>]*)>/.exec(line)?.[1] ?? "";
      if (command === "EHLO") this.#say(`250-mail.test\r\n${!this.#secure && this.#options.encryption !== "missing" ? "250-STARTTLS\r\n" : ""}250-PIPELINING\r\n250-8BITMIME\r\n250 AUTH PLAIN`);
      else if (command === "STARTTLS") {
        if (this.#options.encryption === "refused") { this.#say("454 not now"); continue; }
        this.#socket.off("data", this.#onData);
        const plain = this.#socket;
        plain.write(`220 begin\r\n${this.#options.encryption === "injected" ? "250 slipped in\r\n" : ""}`);
        this.#secure = true;
        this.#listen(encryptServerSide(plain, this.#options.certificate));
        return;
      } else if (command === "AUTH") { if (others[1]) this.#signIn(others[1]); else { this.#signingIn = true; this.#say("334 "); } }
      else if (command === "MAIL") { this.#from = address; this.#to = []; this.#say("250 ok"); }
      else if (command === "RCPT") { const refused = this.#options.refuses?.includes(address); if (!refused) this.#to.push(address); this.#say(refused ? "550 nobody here has that name" : "250 ok"); }
      else if (command === "DATA" && !this.#to.length) this.#say("554 nobody to send this to");
      else if (command === "DATA") { this.#say("354 go on"); this.#inData = true; }
      else if (command === "QUIT") { this.#say("221 bye"); this.#socket.end(); return; }
      else this.#say("250 ok");
    }
  }
  #signIn(encoded: string): void {
    const [, user, password] = Buffer.from(encoded, "base64").toString().split("\0");
    this.#state.logins.push(user ?? "");
    if (this.#options.answersSignIn) { this.#say(this.#options.answersSignIn.smtp); return; }
    this.#say(user === (this.#options.user ?? "ada") && password === (this.#options.password ?? "secret") ? "235 signed in" : "535 wrong password");
  }
}
