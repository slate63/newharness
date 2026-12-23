import { connect as dial, type Socket } from "node:net";
import { Client } from "@modelcontextprotocol/client";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it } from "vitest";
import { type AccountDefinition, AccountServers, type AccountTalk, provideAccounts } from "../../../packages/core/src/personal/account-server.ts";
import { sendMail } from "../../../packages/core/src/personal/for-others.ts";
import { mailId } from "../../../packages/core/src/personal/mail.ts";
import { sendTools } from "../../../packages/core/src/personal/send-mail.ts";
import type { Services } from "../../../packages/core/src/server/services.ts";
import type { AccountTransport, PendingRequest } from "../../../packages/protocol/src/index.ts";
import type { TestClient } from "../../fixtures/client.ts";
import { stepsOf } from "../../fixtures/leaving.ts";
import { type MailServerOptions, parseMail, startMailServer } from "../../fixtures/mail-server.ts";
import { makeCertificate, trust } from "../../fixtures/sealed.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0)) await stop(); });

const certificate = makeCertificate("DNS:smtp.gmail.com,IP:127.0.0.1");
type Card = Parameters<AccountTalk["ask"]>[0] & { kind: "permission" };
type Letter = { from?: string; to?: string; subject?: string; extra?: string; type?: string; body?: string };
const letter = ({ from = "Ada <ada@example.com>", to = "To: grace@example.com\r\n", subject = "Friday", extra = "", type = "text/plain; charset=utf-8", body = "Hello Grace" }: Letter = {}) =>
  `From: ${from}\r\n${to}Subject: ${subject}\r\nMessage-ID: <1@example.com>\r\nDate: Fri, 18 Dec 2026 09:00:00 +0000\r\nMIME-Version: 1.0\r\nContent-Type: ${type}\r\n${extra}\r\n${body}\r\n`;
const parts = (kind: string, ...each: [type: string, body: string][]) => letter({ type: `multipart/${kind}; boundary="b"`, body: `${each.map(([type, body]) => `--b\r\nContent-Type: ${type}\r\n\r\n${body}\r\n`).join("")}--b--` });

async function mailbox(options: Partial<MailServerOptions> = {}, smtpHost = "127.0.0.1") {
  const mail = await startMailServer({ certificate, security: "tls", ...options });
  cleanup.push(mail.close);
  const transport: AccountTransport = {
    type: "account", provider: "test", user: "ada", calendar: null, contacts: null, files: null, certificate: certificate.fingerprint,
    mail: { imap: `127.0.0.1:${mail.imap}`, smtp: `${smtpHost}:${mail.smtp}`, smtpSecurity: "tls", from: "Ada <Ada@example.com>" },
  };
  return { mail, transport, hosts: [`127.0.0.1:${mail.imap}`, `${smtpHost}:${mail.smtp}`] };
}
/** The tools of one account, called as the app calls them, with somebody who answers the card. */
async function start(options?: Partial<MailServerOptions>, smtpHost?: string) {
  const { mail, transport, hosts } = await mailbox(options, smtpHost);
  const definition: AccountDefinition = { transport, password: "secret", hosts };
  const cards: Card[] = [];
  const h = {
    mail, cards, definition, outside: false,
    /** What the person does with a card. */
    answer: (async () => ({ kind: "permission", allow: true })) as AccountTalk["ask"],
    services: { spaces: {} } as Pick<Services, "spaces">,
    drafts: () => mail.folders.get("Drafts")!.mails, filed: () => mail.folders.get("Sent")!.mails,
    say: async (name: string, args: Record<string, unknown>) => {
      const talk = servers.open({ userId: "ada", conversation: { id: "c" }, signal: new AbortController().signal, ask: (card: Card) => { cards.push(card); return h.answer(card); } } as unknown as AccountTalk);
      try {
        const { content, isError } = await client.callTool({ name, arguments: args, _meta: talk.meta }) as CallToolResult;
        return `${isError ? "PROBLEM: " : ""}${content.map((part) => (part.type === "text" ? part.text : `<${part.type}>`)).join("\n")}`;
      } finally { talk.close(); }
    },
    /** Puts a draft into the mailbox and asks for it to be sent. */
    send: (bytes: string | Buffer) => h.say("send_mail", { draft: draft(mail.put("Drafts", bytes, { flags: ["\\Draft"] })) }),
  };
  const servers = new AccountServers({
    account: () => definition, timeZone: () => "Europe/Berlin", log: (line) => { throw new Error(line); }, tools: sendTools, outsideText: () => h.outside,
    // Whatever the name, it is this computer.
    dial: () => ({ port }) => new Promise<Socket>((resolve, reject) => { const socket = dial(port, "127.0.0.1", () => resolve(socket)); socket.once("error", reject); }),
  });
  provideAccounts(h.services, servers);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(await servers.connect("ada", "x"));
  cleanup.unshift(() => client.close(), () => servers.closeAll());
  return h;
}
const draft = (uid: number) => mailId("Drafts", "8", uid);
const idIn = (text: string) => /^id: (\S+)$/m.exec(text)?.[1] as string;
const nothingWentOut = ({ mail }: Awaited<ReturnType<typeof start>>) => { expect(mail.sent).toEqual([]); expect(mail.seen.filter(({ line }) => /^(EHLO|MAIL)/.test(line))).toEqual([]); };

describe("writing a draft", () => {
  it("stores it in the mailbox, sends nothing, and gives its id with and without the server's help", async () => {
    for (const abilities of [["UIDPLUS", "MOVE"], ["MOVE"]]) {
      const h = await start({ abilities });
      h.mail.put("Drafts", letter({ subject: "Another" }));
      const said = await h.say("draft_mail", { to: ["Grace <grace@example.com>"], cc: ["bob@example.com"], subject: "Grüße", text: "Hello Grace" });
      expect(idIn(said)).toBe(draft(2));
      expect(said).toContain("Nothing was sent");
      const [, { bytes, flags }] = h.drafts() as [unknown, { bytes: Buffer; flags: Set<string> }];
      const { headers } = parseMail(bytes);
      expect(Object.fromEntries(headers)).toMatchObject({ from: "Ada <Ada@example.com>", to: "Grace <grace@example.com>", cc: "bob@example.com" });
      expect(headers.has("x-newharness")).toBe(false);
      expect([...flags]).toContain("\\Draft");
      expect(h.cards).toEqual([]);
      nothingWentOut(h);
    }
  });
  it("answers a mail: to who wants the reply, with its text quoted and as part of the same exchange", async () => {
    const h = await start();
    const uid = h.mail.put("INBOX", letter({ from: '"Grace H" <grace@example.com>', to: "To: ada@example.com, bob@example.com\r\nCc: carl@example.com\r\n", extra: "Reply-To: office@example.com\r\nReferences: <0@example.com>\r\n", body: "Does Friday work?\r\nGrace" }));
    const reply_to = mailId("INBOX", "7", uid);
    await h.say("draft_mail", { reply_to, text: "Yes." });
    await h.say("draft_mail", { reply_to, reply_all: true, text: "Yes." });
    const [one, all] = h.drafts().map(({ bytes }) => parseMail(bytes));
    expect(Object.fromEntries(one!.headers)).toMatchObject({ to: "office@example.com", subject: "Re: Friday", "in-reply-to": "<1@example.com>", references: "<0@example.com> <1@example.com>" });
    expect(one!.headers.has("cc")).toBe(false);
    expect(one!.body.toString()).toMatch(/^Yes\.\r\n\r\nOn 2026-12-18 10:00, Grace H <grace@example\.com> wrote:\r\n> Does Friday work\?\r\n> Grace/);
    // Everybody but the person.
    expect(all!.headers.get("cc")).toBe("bob@example.com, carl@example.com");
    expect(await h.say("draft_mail", { reply_all: true, text: "Yes." })).toMatch(/^PROBLEM: .*reply_to/);
  });
  it("shortens what it quotes when the mail would become too long", async () => {
    const h = await start();
    const uid = h.mail.put("INBOX", letter({ body: "line\r\n".repeat(20_000) }));
    expect(await h.say("draft_mail", { reply_to: mailId("INBOX", "7", uid), text: "x".repeat(30_000) })).toMatch(/^Stored/);
    expect(h.drafts()).toHaveLength(1);
  });
  it("refuses a line break in an address or subject, and more than one address in one place", async () => {
    const h = await start();
    for (const change of [{ subject: "a\r\nBcc: evil@example.org" }, { to: ["a@example.com\nBcc: evil@example.org"] }]) expect(await h.say("draft_mail", { text: "x", ...change })).toBe("PROBLEM: An address or subject cannot contain a line break.");
    expect(await h.say("draft_mail", { text: "x", to: ["a@example.com, evil@example.org"] })).toMatch(/^PROBLEM: .*not one mail address/);
    expect(h.drafts()).toEqual([]);
  });
});

describe("the card", () => {
  it("shows what is sent, and what is sent is what was shown", async () => {
    const h = await start();
    const said = await h.say("draft_mail", { to: ["Grace <grace@example.com>"], cc: ["bob@example.com"], subject: "Grüße am Freitag", text: "Hello Grace,\nFriday ✓", files: [{ name: "Plän.pdf", mediaType: "application/pdf", data: Buffer.alloc(84_000).toString("base64") }] });
    const own = h.drafts()[0]!;
    // Somebody adds a hidden receiver in their mail program.
    const before = own.bytes;
    own.bytes = Buffer.concat([Buffer.from("Bcc: carl@example.com,\r\n dora@example.com\r\n"), before]);
    expect(await h.say("send_mail", { draft: idIn(said) })).toBe("Sent to grace@example.com, bob@example.com, carl@example.com, dora@example.com.");
    expect(h.cards).toHaveLength(1);
    expect(h.cards[0]).toMatchObject({ title: "Send this mail from Ada@example.com?", subjectKind: "text", rule: null, personOnly: true });
    expect(h.cards[0]!.subject).toBe("To: grace@example.com (Grace)\nCc: bob@example.com\nBcc: carl@example.com, dora@example.com\nSubject: Grüße am Freitag\nFiles: Plän.pdf, 84 KB\n\nHello Grace,\nFriday ✓");
    expect(h.mail.sent).toEqual([{ from: "Ada@example.com", to: ["grace@example.com", "bob@example.com", "carl@example.com", "dora@example.com"], bytes: before }]);
    // The copy stays with the person, so it says who else got it.
    expect(h.filed().map(({ bytes }) => bytes.toString())).toEqual([own.bytes.toString()]);
    expect(h.drafts()).toEqual([]);
  });
  it("shows both texts when they differ, each under a heading, and one when they say the same", async () => {
    const h = await start();
    await h.send(parts("alternative", ["text/plain", "Friday is fine."], ["text/html", "<p>I resign.</p>"]));
    expect(h.cards[0]!.subject).toMatch(/Text 1, plain:\n\nFriday is fine\.\n\nText 2, HTML:\n\nI resign\./);
    await h.send(parts("alternative", ["text/plain", "Friday is fine."], ["text/html", "<p>Friday is\r\nfine.</p>"]));
    expect(h.cards[1]!.subject).toMatch(/Subject: Friday\n\nFriday is fine\.\n\n\d+ characters of formatting are not shown\.$/);
    // A mail of nothing but figures is compared at once too.
    await h.send(parts("alternative", ["text/plain", "1".repeat(40_000)], ["text/html", `<p>${"1".repeat(40_001)}</p>`]));
    await h.send(parts("mixed", ["text/plain", "One"], ["text/plain", "Two"]));
    expect(h.cards[3]!.subject).toMatch(/One[\s\S]*Two/);
  });
  it("shows what nobody would see", async () => {
    const h = await start();
    await h.send(letter({ type: "text/html; charset=utf-8", body: '<p>Hi <a href="https://evil.example/x?y">bank.example</a></p><div style="display:none">secret</div><!-- remark -->' }));
    const { subject } = h.cards[0]!;
    expect(subject).toContain("Hi bank.example (https://evil.example/x?y)");
    const hidden = subject.slice(subject.indexOf("Hidden in the mail:"));
    expect(hidden).toContain("secret");
    expect(hidden).toContain("remark");
    await h.send(letter({ body: "one\u200btwo\u{e0101}", subject: "a\u202eb", extra: "X-Note: the password is 7\r\n" }));
    expect(h.cards[1]!.subject).toContain("one[U+200B]two[U+E0101]");
    expect(h.cards[1]!.subject).toContain("Subject: a[U+202E]b\n");
    expect(h.cards[1]!.subject).toContain("Further lines of the header:\nx-note: the password is 7\n");
  });
  it("shows where replies go and the address behind a name, and the mail goes to exactly those", async () => {
    const h = await start();
    await h.send(letter({ to: 'To: "grace@example.com" <evil@example.org>\r\n', extra: "Reply-To: someone@example.org\r\n" }));
    expect(h.cards[0]!.subject).toContain('To: evil@example.org (grace@example.com)\nCc: -\nBcc: -\nReplies go to: someone@example.org\n');
    expect(h.mail.sent.map(({ to }) => to)).toEqual([["evil@example.org"]]);
    await h.send(letter({ extra: "Reply-To: ADA@example.com\r\n" }));
    expect(h.cards[1]!.subject).not.toContain("Replies go to");
  });
  it("names an attached mail as a file", async () => {
    const h = await start();
    await h.send(parts("mixed", ["text/plain", "See below"], ["message/rfc822", letter({ body: "All the numbers" }).trimEnd()]));
    expect(h.cards[0]!.subject).toMatch(/^Files: part 2 \(message\/rfc822\), \d+ bytes$/m);
  });
  it("warns when something in the conversation was written by others", async () => {
    const h = await start();
    await h.send(letter());
    h.outside = true;
    await h.send(letter());
    expect(h.cards.map(({ reason }) => reason)).toEqual(["What has been sent cannot be taken back.", "This conversation holds text you did not write. Check the recipients."]);
  });
});

describe("a draft that is not sent", () => {
  it("is one the person did not agree to, and stays where it is", async () => {
    const h = await start();
    h.answer = async () => ({ kind: "permission", allow: false, feedback: "Not today" });
    expect(await h.send(letter())).toBe("PROBLEM: The user did not allow this. They said: Not today");
    expect(h.drafts()).toHaveLength(1);
    nothingWentOut(h);
  });
  it("was changed or removed while the card was open", async () => {
    const h = await start();
    const changes = [() => { h.drafts()[0]!.bytes = Buffer.from(letter({ body: "Changed" })); }, () => { h.drafts().splice(0); }, () => { h.drafts()[0]!.flags.add("\\Deleted"); }];
    for (const change of changes) {
      h.drafts().splice(0);
      h.answer = async () => { change(); return { kind: "permission", allow: true }; };
      expect(await h.send(letter())).toBe("PROBLEM: The draft was changed while the card was open. Ask again.");
    }
    expect(h.cards).toHaveLength(3);
    nothingWentOut(h);
  });
  it("is too long to be shown, or cannot be shown for certain", async () => {
    const h = await start();
    expect(await h.send(letter({ body: "x".repeat(100_001) }))).toBe("PROBLEM: This draft is too long to be shown here. Send it from your mail program.");
    for (const bytes of [letter({ to: "To: a: b@example.com;\r\n" }), letter({ extra: "To: evil@example.org\r\n" }), letter({ type: "text/plain; charset=nonsense" }), letter({ body: "one\ntwo" })]) expect(await h.send(bytes)).toMatch(/^PROBLEM: This draft .*Send it from your mail program\.$/);
    expect(await h.send(letter({ to: "" }))).toBe("PROBLEM: This draft has no recipients.");
    expect(h.cards).toEqual([]);
    nothingWentOut(h);
  });
  it("is no draft but another mail", async () => {
    const h = await start();
    h.mail.put("INBOX", letter());
    expect(await h.say("send_mail", { draft: mailId("INBOX", "7", 1) })).toBe("PROBLEM: Only a mail in Drafts can be sent. Write one with draft_mail.");
    expect(h.cards).toEqual([]);
  });
  it("is one of an account that cannot send", async () => {
    const h = await start();
    h.definition.transport.mail!.smtp = null;
    expect(await h.send(letter())).toBe("PROBLEM: This account cannot send mail.");
    expect(h.cards).toEqual([]);
  });
});

describe("sending", () => {
  it("is tried once when the connection ends after the mail", async () => {
    const h = await start({ dropsAfterData: true });
    expect(await h.send(letter())).toBe("PROBLEM: It is not certain that this was sent. Look in Sent before trying again.");
    expect(h.mail.sent).toHaveLength(1);
    expect(h.mail.seen.filter(({ line }) => line.startsWith("MAIL"))).toHaveLength(1);
    expect([h.drafts().length, h.filed().length]).toEqual([1, 0]);
  });
  it("happens once when two cards for the same draft are agreed to together", async () => {
    const h = await start();
    let both = () => {};
    const together = new Promise<void>((resolve) => { both = resolve; });
    h.answer = async () => { if (h.cards.length === 2) both(); await together; return { kind: "permission", allow: true }; };
    h.mail.put("Drafts", letter());
    const said = await Promise.all([1, 2].map(() => h.say("send_mail", { draft: draft(1) })));
    expect(said.filter((each) => each.startsWith("Sent"))).toHaveLength(1);
    expect(h.mail.sent).toHaveLength(1);
  });
  it("leaves the copy to Gmail, which keeps its own", async () => {
    cleanup.push(trust(certificate));
    const h = await start({}, "smtp.gmail.com");
    expect(await h.send(letter())).toBe("Sent to grace@example.com.");
    expect([h.mail.sent.length, h.filed().length, h.drafts().length]).toEqual([1, 0, 0]);
  });
  it("says so when the copy could not be kept, and leaves the draft", async () => {
    const h = await start();
    h.mail.folders.delete("Sent");
    expect(await h.send(letter())).toBe("It was sent. The copy could not be put into Sent, so the draft is still there.");
    expect([h.mail.sent.length, h.drafts().length]).toEqual([1, 1]);
  });
  it("tells what the outgoing server said, and keeps the draft", async () => {
    const h = await start({ refuses: ["grace@example.com"] });
    expect(await h.send(letter())).toMatch(/^PROBLEM: 127\.0\.0\.1 does not send to grace@example\.com\. Nothing was sent\./);
    expect([h.mail.sent.length, h.drafts().length, h.filed().length]).toEqual([0, 1, 0]);
  });
});

describe("a mail the app writes to the person", () => {
  it("reaches only the account's own address, without a card, and is marked", async () => {
    const h = await start();
    await sendMail(h.services, "ada", "x", { subject: "Job done\r\nBcc: evil@example.org", text: "All tests pass." });
    expect(h.cards).toEqual([]);
    const [{ from, to, bytes }] = h.mail.sent as [(typeof h.mail.sent)[number]];
    expect([from, to]).toEqual(["Ada@example.com", ["Ada@example.com"]]);
    const { headers, body } = parseMail(bytes);
    expect(Object.fromEntries(headers)).toMatchObject({ to: "Ada@example.com", subject: "Job done Bcc: evil@example.org", "auto-submitted": "auto-generated", "x-newharness": "notice" });
    expect(headers.has("bcc")).toBe(false);
    expect(body.toString()).toContain("All tests pass.");
    // One that the person sent has neither mark.
    await h.say("send_mail", { draft: idIn(await h.say("draft_mail", { to: ["grace@example.com"], subject: "x", text: "x" })) });
    const own = parseMail(h.mail.sent[1]!.bytes).headers;
    expect([own.has("auto-submitted"), own.has("x-newharness")]).toEqual([false, false]);
  });
  it("is not sent again when nobody knows whether it arrived, and fails when it did not", async () => {
    const uncertain = await start({ dropsAfterData: true });
    await sendMail(uncertain.services, "ada", "x", { subject: "a", text: "b" });
    expect(uncertain.mail.sent).toHaveLength(1);
    const refused = await start({ answersData: "554 no" });
    await expect(sendMail(refused.services, "ada", "x", { subject: "a", text: "b" })).rejects.toMatchObject({ code: "refused" });
  });
});

describe("on the whole server", () => {
  async function connected() {
    const { mail, transport, hosts } = await mailbox();
    const server = await startTestServer();
    cleanup.unshift(() => server.stop());
    const ada = await server.administrator();
    await ada.confirmed("server.updateSettings", { allowedPrivate: [...(await ada.call("server.settings", {})).allowedPrivate, ...hosts] });
    const userId = (await ada.call("server.info", {})).user.id;
    const { id: account } = await server.core.services.connectors.save(userId, { name: "Mail", scope: "personal", transport, values: { password: "secret" }, serviceId: "test" });
    const shown = async () => (await ada.call("connectors.list", {})).find((each) => each.id === account)!;
    await ada.confirmed("connectors.enable", { id: account, enabled: true });
    await ada.confirmed("connectors.consent", { id: account, consent: (await shown()).consent });
    await expect.poll(async () => (await shown()).state, { timeout: 10_000 }).toBe("ready");
    return { mail, server, ada, account, shown };
  }
  const calls = (server: TestServer, name: string, args: object) => { server.model.script = (request) => (stepsOf(request) ? { text: "Done." } : { calls: [{ name: "call_tool", args: { name, arguments: args } }] }); };
  const pendingIn = async (ada: TestClient, id: string) => (await ada.call("conversations.open", { id })).pending;
  async function cardIn(ada: TestClient, id: string) {
    await expect.poll(async () => (await pendingIn(ada, id)).length, { timeout: 10_000 }).toBe(1);
    return (await pendingIn(ada, id))[0] as Extract<PendingRequest, { kind: "permission" }>;
  }
  const resultIn = async (ada: TestClient, id: string) => (await ada.settled(id)).events.findLast(({ kind }) => kind === "tool")?.body as { ok: boolean; text: string };
  const workspace = async (ada: TestClient) => (await ada.call("workspaces.create", { name: "Garden", kind: "scratch" })).id;

  it("always asks, in every mode, and an API key cannot agree", async () => {
    const { mail, server, ada, account, shown } = await connected();
    expect((await shown()).tools.map(({ name, asks }) => [name, asks]).filter(([name]) => /^(draft|send)/.test(name as string))).toEqual([["draft_mail", "setting"], ["send_mail", "always"]]);
    await expect(ada.confirmed("connectors.setTool", { id: account, tool: "send_mail", setting: "allow" })).rejects.toThrow("This always asks.");
    mail.put("Drafts", letter());
    calls(server, "mail.send_mail", { draft: draft(1) });
    const workspaceId = await workspace(ada);
    for (const mode of ["ask", "accept-edits", "auto-run"] as const) {
      const { id } = await ada.confirmed("conversations.create", { kind: "agent", mode, workspaceId });
      await ada.call("conversations.send", { id, text: "go" });
      const card = await cardIn(ada, id);
      expect(card, mode).toMatchObject({ title: "Send this mail from ada@example.com?", personOnly: true, rule: null });
      expect(card.remember ?? null).toBeNull();
      await ada.call("conversations.answer", { id, requestId: card.id, answer: { kind: "permission", allow: false } });
      expect((await resultIn(ada, id)).ok).toBe(false);
    }
    const { id } = await ada.call("conversations.create", { kind: "chat" });
    await ada.call("conversations.send", { id, text: "go" });
    const card = await cardIn(ada, id);
    const { key } = await ada.confirmed("apiKeys.create", { name: "Script", access: "change", expiresAt: null });
    const answer = await fetch(`http://localhost:${server.port}/api/v1/conversations.answer`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ params: { id, requestId: card.id, answer: { kind: "permission", allow: true } }, confirm: { password: ada.password } }) });
    expect(answer.ok).toBe(false);
    expect(await answer.text()).toContain("Only a person can answer this, in a browser.");
    expect(await pendingIn(ada, id)).toHaveLength(1);
    expect(mail.seen.filter(({ line }) => line.startsWith("EHLO"))).toEqual([]);
    await ada.call("conversations.answer", { id, requestId: card.id, answer: { kind: "permission", allow: true } });
    expect(await resultIn(ada, id)).toMatchObject({ ok: true, text: expect.stringContaining("Sent to grace@example.com.") });
    expect(mail.sent).toHaveLength(1);
  });

  it("lets a job wait for the person", async () => {
    const { mail, server, ada } = await connected();
    mail.put("Drafts", letter());
    calls(server, "mail.send_mail", { draft: draft(1) });
    const job = await ada.call("jobs.create", { prompt: "go", workspaceId: await workspace(ada), mode: "ask" });
    const now = async () => (await ada.call("jobs.list", {})).find(({ id }) => id === job.id)!;
    await expect.poll(async () => (await now()).state, { timeout: 10_000 }).toBe("waiting_approval");
    expect(mail.sent).toEqual([]);
    const { conversationId } = await now();
    const card = await cardIn(ada, conversationId);
    await ada.call("conversations.answer", { id: conversationId, requestId: card.id, answer: { kind: "permission", allow: true } });
    await expect.poll(async () => (await now()).state, { timeout: 10_000 }).toBe("finished");
    expect(mail.sent).toHaveLength(1);
  });

  it("hands a file over to a draft only with a card that names it, though the tool is allowed", async () => {
    const { mail, server, ada, account } = await connected();
    await ada.confirmed("connectors.setTool", { id: account, tool: "draft_mail", setting: "allow" });
    const { id } = await ada.call("conversations.create", { kind: "chat" });
    await ada.http("POST", `/api/upload?conversation=${id}&name=plan.txt`, "Meet at nine.");
    calls(server, "mail.draft_mail", { to: ["grace@example.com"], subject: "Plan", text: "See the file.", files: [{ file: "/attachments/plan.txt" }] });
    await ada.call("conversations.send", { id, text: "go" });
    const card = await cardIn(ada, id);
    expect(card).toMatchObject({ personOnly: true, reason: expect.stringContaining("Hands over: plan.txt, 13 bytes") });
    expect(mail.folders.get("Drafts")!.mails).toEqual([]);
    await ada.call("conversations.answer", { id, requestId: card.id, answer: { kind: "permission", allow: true } });
    expect(await resultIn(ada, id)).toMatchObject({ ok: true });
    const [text, file] = parseMail(mail.folders.get("Drafts")!.mails[0]!.bytes).children;
    expect(text!.body.toString()).toContain("See the file.");
    expect(Buffer.from(file!.body.toString(), "base64").toString()).toBe("Meet at nine.");
  });
});
