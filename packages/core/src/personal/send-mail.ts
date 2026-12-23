import type { CallToolResult } from "@modelcontextprotocol/server";
import { composeMail } from "@newharness/runtime";
import { z } from "zod";
import { visible } from "../built-in/words.ts";
import { sizeInWords } from "../connectors/results.ts";
import { services } from "../connectors/services.ts";
import { UserError } from "../errors.ts";
import { firstOf } from "../online/characters.ts";
import { cleanMail } from "../online/clean-page.ts";
import { newId, sha256 } from "../storage/ids.ts";
import { notAllowed } from "../tools/tool.ts";
import type { AccountTool, OpenAccount, AccountTalk } from "./account-server.ts";
import { answer, bare, mailId, onClock, readMailId, textOf, whereItWas } from "./mail.ts";
import { type Draft, type Person, readDraft } from "./read-draft.ts";

const most = { characters: 50_000, shown: 100_000, texts: 20 };

const tool = <Shape extends z.ZodObject>(own: Omit<AccountTool, "part" | "parameters" | "run"> & { parameters: Shape; run: (args: z.output<Shape>, account: OpenAccount, talk: AccountTalk) => Promise<CallToolResult> }): AccountTool => ({ ...own, part: "mail" }) as unknown as AccountTool;
const failed = (text: string): CallToolResult => ({ ...answer(text), isError: true });

/** An id for a mail that nobody else gives. */
export const newMessageId = (from: string): string => `<${newId()}@${bare(from).split("@").at(-1)}>`;
const senderOf = ({ transport }: OpenAccount): string => {
  if (!transport.mail) throw new UserError("unavailable", "This account has no mail.");
  return transport.mail.from;
};
async function draftsOf(account: OpenAccount): Promise<string> {
  const drafts = (await (await account.mailbox()).folders()).find(({ use }) => use === "drafts");
  if (!drafts) throw new UserError("invalid", "This mailbox has no folder that is marked for drafts.");
  return drafts.path;
}

type Reply = { to: string[]; cc: string[]; subject: string; inReplyTo?: string; references: string[]; /** What it answers, with a line that says who wrote it. */ quoted: string };
async function replyTo(id: string, all: boolean, account: OpenAccount): Promise<Reply> {
  const place = readMailId(id), box = await account.mailbox(), own = bare(senderOf(account));
  const { head, messageId, references, replyTo: wanted, ...contents } = await whereItWas(box, [place], () => box.text(place.folder, place.uid));
  // An answer to a mail of one's own goes to whom that one went.
  const to = bare(head.from) === own ? head.to : wanted.length ? wanted : [head.from];
  const there = new Set([own, ...to.map(bare)]);
  const cc = all ? [...head.to, ...head.cc].filter((person) => { const address = bare(person); return !there.has(address) && there.add(address); }) : [];
  const text = await textOf(contents);
  return {
    to, cc, subject: /^re:/i.test(head.subject) ? head.subject : `Re: ${head.subject}`, references: [...references, ...(messageId ? [messageId] : [])], ...(messageId && { inReplyTo: messageId }),
    quoted: `On ${onClock(head.date, account.timeZone)}, ${head.from} wrote:\n${text.replace(/^/gm, "> ")}`,
  };
}
/** The text with as much of the quoted mail as a mail has room for. */
function withQuote(text: string, quoted: string): string {
  const end = "\n> [...]", room = most.characters - text.length - 2;
  return quoted.length <= room ? `${text}\n\n${quoted}` : room > 500 ? `${text}\n\n${firstOf(quoted, room - end.length)}${end}` : text;
}

const address = z.string().min(1).max(500);
const draftMail = tool({
  name: "draft_mail", description: "Writes a draft into the user's mailbox. Nothing is sent.", looks: false, quiet: true, asksItself: false,
  parameters: z.object({
    to: z.array(address).max(50).optional().describe("Without it, a reply goes to who wrote the mail"), cc: z.array(address).max(50).optional(), subject: z.string().max(1000).optional(), text: z.string().max(most.characters),
    reply_to: z.string().max(5000).optional().describe("Id of the mail that this answers. That mail is quoted below the text"), reply_all: z.boolean().optional(),
    files: z.array(z.object({ name: z.string(), mediaType: z.string(), data: z.string() }).meta({ "x-nh-file": true })).max(10).optional(),
  }),
  run: async ({ to, cc = [], subject, text, reply_to: id, reply_all: all = false, files = [] }, account, { signal }) => {
    const from = senderOf(account);
    if (all && id === undefined) throw new UserError("invalid", "reply_all needs reply_to with the id of the mail.");
    const reply = id === undefined ? undefined : await replyTo(id, all, account);
    const [receivers, copies, messageId] = [to ?? reply?.to ?? [], [...cc, ...(reply?.cc ?? [])], newMessageId(from)];
    const mail = {
      from, to: receivers, cc: copies, subject: subject ?? reply?.subject ?? "", text: reply ? withQuote(text, reply.quoted) : text, messageId,
      ...(reply?.inReplyTo !== undefined && { inReplyTo: reply.inReplyTo }), references: reply?.references ?? [],
      files: files.map(({ name, mediaType, data }) => ({ name, mediaType, bytes: Buffer.from(data, "base64") })),
    };
    const bytes = await composeMail(mail);
    const box = await account.mailbox(), drafts = await draftsOf(account);
    signal.throwIfAborted();
    const { uid } = await box.append(drafts, bytes, ["\\Draft", "\\Seen"]);
    const { validity, mails: [found] } = await box.search(drafts, uid === null ? { messageId } : { aboveUid: uid - 1 }, 1);
    const number = uid ?? found?.uid;
    return answer([
      `Stored in ${drafts}. Nothing was sent.`, number === undefined ? "Its id could not be found. Look for it with search_mail in that folder." : `id: ${mailId(drafts, validity, number)}`,
      `To: ${receivers.join(", ") || "nobody yet"}`, ...(copies.length ? [`Cc: ${copies.join(", ")}`] : []), `Subject: ${mail.subject}`,
      "The user can go on with it in their mail program, or you can call send_mail, which shows them the whole mail first.",
    ].join("\n"));
  },
});

/** What others wrote, on one line of the card, so that it cannot pass for the next one. */
const line = (text: string): string => visible(text).replace(/\n/g, "[U+000A]").replace(/\t/g, " ");
const everyone = (people: Person[]): string => people.map(({ name, address: at }) => (name && name !== at ? `${at} (${line(name)})` : at)).join(", ") || "-";
const same = (one: string, other: string) => one.replace(/\s+/g, " ").trim() === other.replace(/\s+/g, " ").trim();

/** Everything that would go out, as the person sees it before they agree. */
async function cardText({ from, to, cc, bcc, replyTo: replies, subject, texts, files, aside, further }: Draft): Promise<string> {
  const tooLong = () => new UserError("refused", "This draft is too long to be shown here. Send it from your mail program.");
  if (texts.length > most.texts || texts.reduce((sum, { html, text }) => sum + (html ? 0 : text.length), 0) > most.shown) throw tooLong();
  const shown: { html: boolean; text: string }[] = [];
  for (const { html, text } of texts) shown.push({ html, text: html ? await cleanMail(text, "mark") : visible(text) });
  const [plain, html] = shown.length === 2 ? [shown.find((each) => !each.html), shown.find((each) => each.html)] : [];
  // The last line counts what is not shown. It is no part of what the mail says.
  const whole = html?.text ?? "", formatting = /(?:\n\n|^)\d{1,9} characters of formatting are not shown\.$/.exec(whole.slice(-100))?.[0] ?? "";
  const says = whole.slice(0, whole.length - formatting.length);
  const body = plain && html && same(plain.text, says) ? `${plain.text}${formatting && `\n\n${formatting.trim()}`}`
    : shown.length < 2 ? shown[0]?.text || "(No text.)"
    : shown.map((each, index) => `Text ${index + 1}, ${each.html ? "HTML" : "plain"}:\n\n${each.text}`).join("\n\n");
  const elsewhere = replies.length > 0 && replies.some((person) => person.address.toLowerCase() !== from.address.toLowerCase());
  const card = [
    `To: ${everyone(to)}`, `Cc: ${everyone(cc)}`, `Bcc: ${everyone(bcc)}`, ...(elsewhere ? [`Replies go to: ${everyone(replies)}`] : []), `Subject: ${line(subject) || "(none)"}`,
    ...(files.length ? [`Files: ${files.map(({ name, bytes }) => `${line(name)}, ${sizeInWords(bytes)}`).join("; ")}`] : []),
    ...(further.length ? ["Further lines of the header:", ...further.map(line)] : []),
    "", body, ...(aside.length ? ["", "Hidden in the mail:", ...aside.map(visible)] : []),
  ].join("\n");
  if (card.length > most.shown) throw tooLong();
  return card;
}

/** Gmail puts what goes out through it into Sent by itself. */
const filesItself = (provider: string, smtp: string): boolean => services.find(({ id }) => id === provider)?.account?.filesSent === true || /^smtp\.(?:gmail|googlemail)\.com:/i.test(smtp);
/** Drafts that are on their way out now. Two conversations can ask for the same one. */
const leaving = new Set<string>();

const sendDraft = tool({
  name: "send_mail", description: "Sends a draft. The user sees the whole mail and decides.", looks: false, quiet: false, asksItself: true,
  parameters: z.object({ draft: z.string().max(5000).describe("The id that draft_mail gave") }),
  run: async ({ draft: id }, account, talk) => {
    const { mail, user, provider } = account.transport;
    if (!mail?.smtp) throw new UserError("unavailable", "This account cannot send mail.");
    const place = readMailId(id), box = await account.mailbox(), drafts = await draftsOf(account);
    if (place.folder !== drafts) throw new UserError("refused", `Only a mail in ${drafts} can be sent. Write one with draft_mail.`);
    const fetch = () => whereItWas(box, [place], () => box.whole(place.folder, place.uid));
    const bytes = await fetch(), draft = readDraft(bytes);
    const receivers = [...new Set([...draft.to, ...draft.cc, ...draft.bcc].map((person) => person.address))];
    if (!receivers.length) throw new UserError("invalid", "This draft has no recipients.");
    if (receivers.length > 50) throw new UserError("refused", "A mail can go to at most 50 people from here.");

    const said = await talk.ask({
      kind: "permission", tool: "call_tool", title: `Send this mail from ${draft.from.address}?`, subject: await cardText(draft), subjectKind: "text",
      reason: talk.outsideText?.() ?? true ? "This conversation holds text you did not write. Check the recipients." : "What has been sent cannot be taken back.", rule: null, destructive: false,
    });
    if (said.kind !== "permission" || !said.allow) return failed(notAllowed(said, "The user did not allow this."));

    const changed = () => new UserError("conflict", "The draft was changed while the card was open. Ask again.");
    const key = JSON.stringify([talk.userId, mail.imap, user, id]);
    if (leaving.has(key)) throw changed();
    leaving.add(key);
    try {
      const now = await fetch().catch((error: unknown) => { throw error instanceof UserError ? changed() : error; });
      if (sha256(now) !== sha256(bytes)) throw changed();
      talk.signal.throwIfAborted();
      if (await account.handOver({ from: draft.from.address, to: receivers }, draft.outgoing) === "uncertain") throw new UserError("unavailable", "It is not certain that this was sent. Look in Sent before trying again.");
      // From here on nothing may read as if it had not been sent.
      if (!filesItself(provider, mail.smtp)) {
        try {
          const sent = (await box.folders()).find(({ use }) => use === "sent");
          if (!sent) throw new Error("no folder for sent mail");
          await box.append(sent.path, bytes, ["\\Seen"]);
        } catch { return answer("It was sent. The copy could not be put into Sent, so the draft is still there."); }
      }
      const kept = await box.removeSent(place.folder, place.uid).then(() => "", () => " The draft could not be removed and is still there. Do not send it again.");
      return answer(`Sent to ${receivers.join(", ")}.${kept}`);
    } finally { leaving.delete(key); }
  },
});

export const sendTools: AccountTool[] = [draftMail, sendDraft];
