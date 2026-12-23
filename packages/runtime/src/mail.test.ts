import { ImapFlow } from "imapflow";
import SMTPConnection from "nodemailer/lib/smtp-connection";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { type MailServer, type MailServerOptions, parseMail, startMailServer } from "../../../tests/fixtures/mail-server.ts";
import { type Certificate, makeCertificate, seal, type Sealed, trust } from "../../../tests/fixtures/sealed.ts";
import { composeMail, handOver, type MailServer as Place, type MailToCompose, openMailbox } from "./mail.ts";

let trusted: Certificate;
let own: Certificate;
let distrust: () => void;
beforeAll(() => { trusted = makeCertificate("DNS:mail.test"); own = makeCertificate("DNS:something.else"); distrust = trust(trusted); });
afterAll(() => distrust());

// Every test runs without a way to the network but `sealed.dial`.
let sealed: Sealed;
const cleanup: (() => unknown)[] = [];
beforeEach(() => { sealed = seal(); });
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
  sealed.restore();
  expect(sealed.tried).toEqual([]);
});

const login = { user: "ada", password: "secret" };
async function start(options: Partial<MailServerOptions> = {}): Promise<MailServer> {
  const server = await startMailServer({ certificate: trusted, security: "tls", ...options });
  cleanup.push(server.close);
  return server;
}
const place = (port: number, security: Place["security"] = "tls", certificate: string | null = null): Place => ({ host: "mail.test", port, security, certificate });
async function open(server: MailServer, security: Place["security"] = "tls") {
  const mailbox = await openMailbox(sealed.dial, place(server.imap, security), login);
  cleanup.push(() => mailbox.close());
  return mailbox;
}
const letter: MailToCompose = { from: "Ada <ada@example.com>", to: ["grace@example.com"], cc: [], subject: "Friday", text: "Hello Grace", messageId: "<1@example.com>", files: [] };
const simple = (subject: string, extra = "") => `From: "Grace H" <grace@example.com>\r\nTo: ada@example.com\r\nSubject: ${subject}\r\nMessage-ID: <${subject}@example.com>\r\nDate: Fri, 18 Dec 2026 09:00:00 +0100\r\n${extra}\r\nThe text of ${subject}\r\n`;
const parts = (count: number) => `Subject: many\r\nContent-Type: multipart/mixed; boundary="b"\r\n\r\n${"--b\r\nContent-Type: text/plain\r\n\r\nx\r\n".repeat(count - 1)}--b--\r\n`;
const sentPassword = (server: MailServer) => server.seen.filter(({ line }) => line.includes("secret") || line.includes(Buffer.from("\0ada\0secret").toString("base64")));

it("sees when a library opens a connection by itself", async () => {
  const mailbox = new ImapFlow({ host: "127.0.0.1", port: 9, logger: false, auth: { user: "a", pass: "b" } });
  mailbox.on("error", () => { /* the same as below */ });
  await expect(mailbox.connect()).rejects.toThrow("sealed");
  const outgoing = new SMTPConnection({ host: "127.0.0.1", port: 9 });
  await expect(new Promise((_resolve, reject) => { outgoing.on("error", reject); outgoing.connect(); })).rejects.toThrow("sealed");
  expect(sealed.tried.splice(0)).not.toEqual([]);
});

it.each(["tls", "starttls"] as const)("logs in, searches, appends, moves and hands over with %s and no connection of its own", async (security) => {
  const server = await start({ security });
  const mailbox = await open(server, security);
  const bytes = await composeMail(letter);
  expect(await mailbox.append("Drafts", bytes, ["\\Draft"])).toEqual({ uid: 1 });
  const found = await mailbox.search("Drafts", { subject: "friday" }, 20);
  expect(found).toMatchObject({ validity: "8", mails: [{ uid: 1, from: "Ada <ada@example.com>", to: ["grace@example.com"], subject: "Friday", notice: false, files: [] }] });
  expect(await mailbox.whole("Drafts", 1)).toEqual(bytes);
  expect(await handOver(sealed.dial, place(server.smtp, security), login, { from: "ada@example.com", to: ["grace@example.com"] }, bytes)).toBe("sent");
  expect(server.sent).toEqual([{ from: "ada@example.com", to: ["grace@example.com"], bytes }]);
  await mailbox.move("Drafts", [1], "Bin");
  expect(server.folders.get("Drafts")!.mails).toEqual([]);
  expect(server.folders.get("Bin")!.mails).toHaveLength(1);
  expect(server.seen.filter((line) => !line.secure).map(({ line }) => line.replace(/^\S+ (?=CAPA|START)/, ""))).toEqual(security === "tls" ? [] : ["CAPABILITY", "STARTTLS", "EHLO [127.0.0.1]", "STARTTLS"]);
  expect(sealed.dialled).toEqual([`mail.test:${server.imap}`, `mail.test:${server.smtp}`]);
});

it("tells the server neither the name nor the system of this machine", async () => {
  const server = await start();
  await open(server);
  await handOver(sealed.dial, place(server.smtp), login, { from: "ada@example.com", to: ["grace@example.com"] }, Buffer.from(simple("a")));
  const { hostname, release } = await import("node:os");
  const said = server.seen.map(({ line }) => line).join("\n");
  expect(said).not.toContain(hostname());
  expect(said).not.toContain(release());
  expect(said).not.toMatch(/imapflow|darwin|linux/i);
});

it.each(["missing", "refused", "injected"] as const)("sends no password when the encryption is %s", async (encryption) => {
  const server = await start({ security: "starttls", encryption });
  await expect(openMailbox(sealed.dial, place(server.imap, "starttls"), login)).rejects.toMatchObject({ code: "encryption" });
  await expect(handOver(sealed.dial, place(server.smtp, "starttls"), login, { from: "a@b.c", to: ["d@e.f"] }, Buffer.from(simple("a")))).rejects.toMatchObject({ code: "encryption" });
  expect(server.logins).toEqual([]);
  expect(sentPassword(server)).toEqual([]);
  expect(server.sent).toEqual([]);
});

it("does not go on with a server that greets without encryption as if the person were signed in", async () => {
  const server = await start({ security: "starttls", greetsSignedIn: true });
  await expect(openMailbox(sealed.dial, place(server.imap, "starttls"), login)).rejects.toMatchObject({ code: "encryption" });
  expect(server.logins).toEqual([]);
});

it.each(["tls", "starttls"] as const)("takes only the agreed certificate with %s, and sends another one nothing", async (security) => {
  const server = await start({ security, certificate: own });
  const envelope = { from: "a@b.c", to: ["d@e.f"] };
  // Not agreed to, and nobody vouches for it.
  await expect(openMailbox(sealed.dial, place(server.imap, security), login)).rejects.toMatchObject({ code: "certificate" });
  // Another one than the agreed one, also when a public authority vouches for it.
  const changed = await start({ security });
  for (const port of [changed.imap]) await expect(openMailbox(sealed.dial, place(port, security, own.fingerprint), login)).rejects.toMatchObject({ code: "certificate", offered: trusted.fingerprint, message: "The certificate of mail.test has changed. Review it before you go on." });
  await expect(handOver(sealed.dial, place(changed.smtp, security, own.fingerprint), login, envelope, Buffer.from(simple("a")))).rejects.toMatchObject({ code: "certificate", offered: trusted.fingerprint });
  for (const each of [server, changed]) expect(each.seen.filter((line) => line.secure)).toEqual([]);
  // The agreed one, written with or without colons.
  const mailbox = await openMailbox(sealed.dial, place(server.imap, security, own.fingerprint.replaceAll(":", "").toLowerCase()), login);
  await mailbox.close();
  expect(await handOver(sealed.dial, place(server.smtp, security, own.fingerprint), login, envelope, Buffer.from(simple("a")))).toBe("sent");
});

it("says that a password was refused, without repeating it", async () => {
  const server = await start({ password: "another" });
  for (const attempt of [() => openMailbox(sealed.dial, place(server.imap), login), () => handOver(sealed.dial, place(server.smtp), login, { from: "a@b.c", to: ["d@e.f"] }, Buffer.from(simple("a")))]) {
    const error = await attempt().catch((reason: unknown) => reason) as Error;
    expect(error).toMatchObject({ code: "password" });
    expect(JSON.stringify([error.message, error.stack, { ...error }, error.cause ?? null])).not.toContain("secret");
  }
});

it("does not blame the password when a server has no time", async () => {
  const server = await start({ answersSignIn: { imap: "NO [UNAVAILABLE] later", smtp: "454 later" } });
  await expect(openMailbox(sealed.dial, place(server.imap), login)).rejects.toMatchObject({ code: "refused", message: expect.stringContaining("later") });
  await expect(handOver(sealed.dial, place(server.smtp), login, { from: "a@b.c", to: ["d@e.f"] }, Buffer.from(simple("a")))).rejects.toMatchObject({ code: "refused", message: expect.stringContaining("later") });
});

it("finds the newest mails by what is asked", async () => {
  const server = await start();
  for (const day of [1, 2, 3, 4]) server.put("INBOX", simple(`day${day}`), { day: `2026-12-0${day}`, flags: day === 4 ? [] : ["\\Seen"] });
  const mailbox = await open(server);
  const uids = async (query: Parameters<typeof mailbox.search>[1], limit = 20) => (await mailbox.search("INBOX", query, limit)).mails.map(({ uid }) => uid);
  expect(await uids({})).toEqual([4, 3, 2, 1]);
  expect(await uids({}, 2)).toEqual([4, 3]);
  expect(await uids({ after: "2026-12-02", before: "2026-12-04" })).toEqual([3, 2]);
  expect(await uids({ unread: true })).toEqual([4]);
  expect(await uids({ aboveUid: 3 })).toEqual([4]);
  expect(await uids({ aboveUid: 4 })).toEqual([]);
  expect(await uids({ messageId: "<day2@example.com>" })).toEqual([2]);
  expect(await uids({ from: "grace", text: "of day1" })).toEqual([1]);
  expect(await uids({ to: "nobody" })).toEqual([]);
  expect(await uids({ oldest: true, aboveUid: 1 }, 2)).toEqual([2, 3]);
  expect((await mailbox.search("INBOX", { subject: "day3" }, 1)).mails[0]).toEqual({ uid: 3, from: "Grace H <grace@example.com>", to: ["ada@example.com"], cc: [], subject: "day3", date: "2026-12-18T08:00:00.000Z", unread: false, bytes: simple("day3").length, files: [], notice: false });
  await expect(mailbox.search("Nowhere", {}, 20)).rejects.toMatchObject({ code: "refused" });
});

it("names the folders by their use", async () => {
  const mailbox = await open(await start());
  expect(await mailbox.folders()).toEqual(expect.arrayContaining([{ path: "INBOX", use: "inbox" }, { path: "Drafts", use: "drafts" }, { path: "Sent", use: "sent" }, { path: "Bin", use: "bin" }]));
});

it("reads both texts of a mail, and its files with their bytes", async () => {
  const server = await start();
  const picture = Buffer.from(Array.from({ length: 5000 }, (_, at) => at % 256));
  const inner = simple("inner");
  const uid = server.put("INBOX", [
    "From: grace@example.com", "Subject: =?utf-8?B?R3LDvMOfZQ0KQmNjOiB4?=", "Message-ID: <2@example.com>", "References: <0@example.com>\r\n <1@example.com>", "In-Reply-To: <1@example.com>",
    'Content-Type: multipart/mixed; boundary="m"', "", "--m", 'Content-Type: multipart/alternative; boundary="a"', "",
    "--a", "Content-Type: text/plain; charset=iso-8859-1", "Content-Transfer-Encoding: quoted-printable", "", "Gr=FC=DFe", "--a", "Content-Type: text/html; charset=utf-8", "", "<b>Grüße</b>", "--a--",
    "--m", 'Content-Type: image/png; name="a.png"', 'Content-Disposition: attachment; filename="a.png"', "Content-Transfer-Encoding: base64", "", picture.toString("base64").replace(/.{76}/g, "$&\r\n"),
    "--m", 'Content-Type: text/plain; charset=iso-8859-1; name="notes.txt"', 'Content-Disposition: attachment; filename="notes.txt"', "Content-Transfer-Encoding: base64", "", Buffer.from("Gr\xfc\xdfe", "latin1").toString("base64"),
    "--m", "Content-Type: message/rfc822", "", inner, "--m--", "",
  ].join("\r\n"));
  const mailbox = await open(server);
  const mail = await mailbox.text("INBOX", uid);
  expect(mail).toMatchObject({ plain: "Grüße", html: "<b>Grüße</b>", messageId: "<2@example.com>", references: ["<0@example.com>", "<1@example.com>"] });
  // A line break hidden in an encoded subject does not come out again.
  expect(mail.head.subject).toBe("Grüße Bcc: x");
  expect(mail.head.files.map(({ name, mediaType }) => [name, mediaType])).toEqual([["a.png", "image/png"], ["notes.txt", "text/plain"], ["file-3.eml", "message/rfc822"]]);
  expect(Math.abs(mail.head.files[0]!.bytes - picture.length)).toBeLessThan(60);
  expect(await mailbox.file("INBOX", uid, 1)).toEqual(picture);
  // The bytes of a text file stay as they are, whatever its letters are written in.
  expect(await mailbox.file("INBOX", uid, 2)).toEqual(Buffer.from("Gr\xfc\xdfe", "latin1"));
  expect((await mailbox.file("INBOX", uid, 3)).toString()).toContain("The text of inner");
  await expect(mailbox.file("INBOX", uid, 4)).rejects.toMatchObject({ code: "gone" });
  await expect(mailbox.text("INBOX", 99)).rejects.toMatchObject({ code: "gone" });
  expect(server.folders.get("INBOX")!.mails[0]!.flags.has("\\Seen")).toBe(false);
});

it("reads a mail that is one text", async () => {
  const server = await start();
  const mailbox = await open(server);
  expect(await mailbox.text("INBOX", server.put("INBOX", simple("a")))).toMatchObject({ plain: "The text of a\r\n", html: null });
  expect(await mailbox.text("INBOX", server.put("INBOX", simple("b", "Content-Type: text/html\r\n")))).toMatchObject({ plain: null, html: "The text of b\r\n" });
});

it("marks mails read and unread", async () => {
  const server = await start();
  const uid = server.put("INBOX", simple("a"));
  const mailbox = await open(server);
  await mailbox.mark("INBOX", [uid], true);
  expect((await mailbox.search("INBOX", {}, 1)).mails[0]!.unread).toBe(false);
  await mailbox.mark("INBOX", [uid], false);
  expect((await mailbox.search("INBOX", {}, 1)).mails[0]!.unread).toBe(true);
});

it("never removes a mail that another program marked for removal", async () => {
  for (const abilities of [["UIDPLUS", "MOVE"], []]) {
    const server = await start({ abilities });
    const theirs = server.put("Drafts", simple("theirs"), { flags: ["\\Deleted"] });
    const [sent, moved] = [server.put("Drafts", simple("sent")), server.put("Drafts", simple("moved"))];
    const mailbox = await open(server);
    await mailbox.removeSent("Drafts", sent);
    await mailbox.move("Drafts", [moved], "Bin");
    const left = server.folders.get("Drafts")!.mails;
    expect(left.map(({ uid }) => uid)).toContain(theirs);
    // Without a way to remove one mail alone, ours are only marked.
    expect(left.filter(({ flags }) => !flags.has("\\Deleted"))).toEqual([]);
    expect(server.folders.get("Bin")!.mails).toHaveLength(1);
  }
});

it("refuses a move to a folder that is not there, and leaves the mail", async () => {
  const server = await start();
  const uid = server.put("INBOX", simple("a"));
  const mailbox = await open(server);
  await expect(mailbox.move("INBOX", [uid], "Nowhere")).rejects.toMatchObject({ code: "refused" });
  expect(server.folders.get("INBOX")!.mails).toHaveLength(1);
});

it("does one thing at a time, and is of no use once closed", async () => {
  const server = await start();
  const [one, two] = [server.put("INBOX", simple("a")), server.put("Sent", simple("b"))];
  const mailbox = await open(server);
  const texts = await Promise.all([mailbox.text("INBOX", one), mailbox.text("Sent", two), mailbox.text("INBOX", one)]);
  expect(texts.map(({ head }) => head.subject)).toEqual(["a", "b", "a"]);
  await mailbox.close();
  await expect(mailbox.folders()).rejects.toMatchObject({ code: "unreachable" });
});

it("refuses a mail with 201 parts, and reads one with 200", async () => {
  const server = await start();
  const [much, fine] = [server.put("INBOX", parts(201)), server.put("INBOX", parts(200))];
  const mailbox = await open(server);
  for (const read of [() => mailbox.text("INBOX", much), () => mailbox.whole("INBOX", much), () => mailbox.file("INBOX", much, 1)]) await expect(read()).rejects.toMatchObject({ code: "limit" });
  await mailbox.text("INBOX", fine);
  // It is still found, so that the person learns that it is there.
  expect((await mailbox.search("INBOX", {}, 2)).mails.map(({ uid }) => uid)).toEqual([fine, much]);
});

it("refuses a mail with more than 100 KB of header lines or more than 50 MB before fetching it", async () => {
  const server = await start();
  const headers = server.put("INBOX", simple("a", `X-Long: ${"x".repeat(101 * 1024)}\r\n`));
  const large = server.put("INBOX", Buffer.concat([Buffer.from(simple("b")), Buffer.alloc(50 * 1024 * 1024, "x")]));
  const mailbox = await open(server);
  for (const uid of [headers, large]) {
    await expect(mailbox.text("INBOX", uid)).rejects.toMatchObject({ code: "limit" });
    await expect(mailbox.whole("INBOX", uid)).rejects.toMatchObject({ code: "limit" });
  }
  expect(server.seen.filter(({ line }) => /BODY\.PEEK\[(TEXT|1)?\](?!<)/.test(line))).toEqual([]);
});

it.each([["GREETING", "line"], ["GREETING", "lines"], ["CAPABILITY", "lines"], ["LIST", "line"], ["LIST", "lines"], ["SEARCH", "lines"]] as const)("stops a mailbox that sends without end at %s, one %s after another", async (at, what) => {
  const server = await start({ endless: { at, what } });
  const use = async () => { const mailbox = await open(server); if (at === "LIST") await mailbox.folders(); else await mailbox.search("INBOX", {}, 1); };
  await expect(use()).rejects.toMatchObject({ code: "limit" });
});

it.each([["GREETING", "line"], ["GREETING", "lines"], ["EHLO", "lines"]] as const)("stops an outgoing server that sends without end at %s, one %s after another", async (at, what) => {
  for (const security of ["tls", "starttls"] as const) {
    const server = await start({ security, endless: { at, what } });
    await expect(handOver(sealed.dial, place(server.smtp, security), login, { from: "a@b.c", to: ["d@e.f"] }, Buffer.from(simple("a")))).rejects.toMatchObject({ code: "limit" });
  }
});

it("does not wait for ever for a server that says nothing", async () => {
  const server = await start({ silentAt: "GREETING" });
  const limits = { opening: 200 };
  await expect(openMailbox(sealed.dial, place(server.imap), login, limits)).rejects.toMatchObject({ code: "unreachable" });
  await expect(handOver(sealed.dial, place(server.smtp), login, { from: "a@b.c", to: ["d@e.f"] }, Buffer.from(simple("a")), limits)).rejects.toMatchObject({ code: "unreachable" });
  // Nor for the connection itself. One that opens too late is closed again.
  let open = (_socket: Awaited<ReturnType<typeof sealed.dial>>) => {};
  await expect(openMailbox(() => new Promise((resolve) => { open = resolve; }), place(server.imap), login, limits)).rejects.toMatchObject({ code: "unreachable" });
  const late = await sealed.dial({ host: "mail.test", port: server.imap });
  open(late);
  await expect.poll(() => late.destroyed).toBe(true);
});

it.each([
  ["subject", { subject: "Friday\r\nBcc: evil@example.org" }], ["sender", { from: "ada@example.com\nBcc: evil@example.org" }], ["receiver", { to: ["grace@example.com\r\nBcc: evil@example.org"] }],
  ["copy", { cc: ["grace@example.com\u2028"] }], ["id", { messageId: "<1@example.com>\r\nX: y" }], ["answered id", { inReplyTo: "<1@example.com>\rX: y" }], ["thread", { references: ["<1@example.com>\nX: y"] }],
  ["file name", { files: [{ name: "a\r\nX: y", mediaType: "text/plain", bytes: Buffer.from("a") }] }], ["kind of file", { files: [{ name: "a", mediaType: "text/plain\r\nX: y", bytes: Buffer.from("a") }] }],
])("refuses a line break in the %s", async (_what, change) => {
  await expect(composeMail({ ...letter, ...change })).rejects.toMatchObject({ code: "invalid" });
});

it("refuses a line break wherever a word goes to the server", async () => {
  const server = await start();
  const mailbox = await open(server);
  await expect(mailbox.search("INBOX\r\nx", {}, 1)).rejects.toMatchObject({ code: "invalid" });
  await expect(mailbox.search("INBOX", { subject: "a\r\nb LOGOUT" }, 1)).rejects.toMatchObject({ code: "invalid" });
  await expect(mailbox.move("INBOX", [1], "Bin\r\nx")).rejects.toMatchObject({ code: "invalid" });
  for (const envelope of [{ from: "a@b.c>\r\nRCPT TO:<x@y.z", to: ["d@e.f"] }, { from: "a@b.c", to: ["d@e.f\r\nx"] }, { from: "a@b.c", to: ["Grace <d@e.f>"] }, { from: "a@b.c", to: [] }]) {
    await expect(handOver(sealed.dial, place(server.smtp), login, envelope, Buffer.from(simple("a")))).rejects.toMatchObject({ code: "invalid" });
  }
  await expect(openMailbox(sealed.dial, place(server.imap), { user: "ada\r\n", password: "secret" })).rejects.toMatchObject({ code: "invalid" });
  expect(sealed.dialled).toHaveLength(1);
});

it("composes a mail with a reply's header lines, letters of every kind and files", async () => {
  const bytes = await composeMail({ ...letter, subject: "Grüße", text: "Zeile\nzwei ✓", inReplyTo: "<0@example.com>", references: ["<a@example.com>", "<0@example.com>"], cc: ["Zoë <zoe@example.com>"], files: [{ name: "Plän.pdf", mediaType: "application/pdf", bytes: Buffer.from("%PDF") }] });
  const { headers, children } = parseMail(bytes);
  expect(Object.fromEntries(headers)).toMatchObject({ "message-id": "<1@example.com>", "in-reply-to": "<0@example.com>", references: "<a@example.com> <0@example.com>" });
  expect(headers.has("x-newharness") || headers.has("auto-submitted")).toBe(false);
  expect(children).toHaveLength(2);
  const server = await start();
  const mail = await (await open(server)).text("INBOX", server.put("INBOX", bytes));
  expect(mail).toMatchObject({ head: { subject: "Grüße", cc: ["Zoë <zoe@example.com>"], files: [{ name: "Plän.pdf", mediaType: "application/pdf" }] }, html: null });
  expect(mail.plain!.replaceAll("\r\n", "\n").trim()).toBe("Zeile\nzwei ✓");
});

it("marks a mail the app writes by itself, and recognises it", async () => {
  const server = await start();
  const mailbox = await open(server);
  await mailbox.append("INBOX", await composeMail({ ...letter, notice: true }), []);
  await mailbox.append("INBOX", await composeMail(letter), []);
  const [plain, notice] = server.folders.get("INBOX")!.mails.map(({ bytes }) => parseMail(bytes).headers).reverse();
  expect([notice!.get("auto-submitted"), notice!.get("x-newharness")]).toEqual(["auto-generated", "notice"]);
  expect([plain!.has("auto-submitted"), plain!.has("x-newharness")]).toEqual([false, false]);
  expect((await mailbox.search("INBOX", {}, 2)).mails.map((mail) => mail.notice)).toEqual([false, true]);
  expect((await mailbox.text("INBOX", 1)).head.notice).toBe(true);
});

it.each([
  ["51 receivers", { to: Array.from({ length: 26 }, (_, at) => `a${at}@example.com`), cc: Array.from({ length: 25 }, (_, at) => `b${at}@example.com`) }],
  ["50,001 characters", { text: "x".repeat(50_001) }],
  ["more than 15 MB of files", { files: [1, 2].map((at) => ({ name: `${at}`, mediaType: "application/octet-stream", bytes: Buffer.alloc(8 * 1024 * 1024) })) }],
])("refuses to compose a mail with %s", async (_what, change) => {
  await expect(composeMail({ ...letter, ...change })).rejects.toMatchObject({ code: "limit" });
});

it("sends to everyone or to nobody", async () => {
  const server = await start({ refuses: ["nobody@example.com"] });
  await expect(handOver(sealed.dial, place(server.smtp), login, { from: "ada@example.com", to: ["grace@example.com", "nobody@example.com"] }, Buffer.from(simple("a")))).rejects.toMatchObject({ code: "refused", message: expect.stringContaining("nobody@example.com") });
  expect(server.sent).toEqual([]);
});

it("says when it is not certain that a mail went out, and does not try again", async () => {
  const envelope = { from: "ada@example.com", to: ["grace@example.com"] };
  const lost = await start({ dropsAfterData: true });
  expect(await handOver(sealed.dial, place(lost.smtp), login, envelope, Buffer.from(simple("a")))).toBe("uncertain");
  expect(sealed.dialled).toHaveLength(1);
  // An answer that says no is certain.
  const refusing = await start({ answersData: "554 no thanks" });
  await expect(handOver(sealed.dial, place(refusing.smtp), login, envelope, Buffer.from(simple("a")))).rejects.toMatchObject({ code: "refused" });
});

it("hands over a dot at the start of a line, and bytes above 127, as they are", async () => {
  const server = await start();
  const bytes = Buffer.from(simple("a", "Content-Transfer-Encoding: 8bit\r\n") + ".\r\n..two\r\nGrüße\r\n");
  await handOver(sealed.dial, place(server.smtp), login, { from: "ada@example.com", to: ["grace@example.com"] }, bytes);
  expect(server.sent[0]!.bytes).toEqual(bytes);
});
