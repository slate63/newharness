import { AccountError, composeMail } from "@newharness/runtime";
import { UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import { firstOf } from "../online/characters.ts";
import { accountsOf } from "./account-server.ts";
import { bare, folderNamed, mailId, textOf } from "./mail.ts";
import { newMessageId } from "./send-mail.ts";

export type NewMail = { id: string; from: string; subject: string; /** ISO, or empty when the mail names none that can be read. */ date: string; text: string };
const mostMails = 20, mostCharacters = 20_000;

/**
 * Writes to the person at the account's own address and to nobody else, which is why it needs no card. It is tried once: when the connection
 * breaks after the mail was handed over, it may have arrived, and that counts as sent.
 */
export async function sendMail(services: Pick<Services, "spaces">, userId: string, accountId: string, { subject, text }: { subject: string; text: string }): Promise<void> {
  const account = accountsOf(services).openFor(userId, accountId), from = account.transport.mail?.from;
  if (from === undefined) throw new UserError("unavailable", "This account has no mail.");
  const own = /<([^<>]*)>$/.exec(from)?.[1] ?? from;
  // The subject can be the title of a chat. A line break in it is no reason to tell the person nothing.
  const line = firstOf(subject.replace(/[\p{Cc}\s]+/gu, " ").trim(), 1000);
  const bytes = await composeMail({ from, to: [own], cc: [], subject: line, text: firstOf(text, 50_000), messageId: newMessageId(from), files: [], notice: true });
  await account.handOver({ from: own, to: [own] }, bytes);
}

/**
 * The mails that came to a folder since the cursor, oldest first, at most 20. Without a cursor, or when the folder counts anew, it begins at the present end.
 * Its own notifications are left out, or work started by a mail would start itself. Everything in a mail was written outside: whoever hands it to a model marks it as such.
 */
export async function newMail(services: Pick<Services, "spaces">, userId: string, accountId: string, look: { folder: string; from?: string; subject?: string }, cursor: string | null): Promise<{ mails: NewMail[]; cursor: string }> {
  const account = accountsOf(services).openFor(userId, accountId), box = await account.mailbox();
  const { from, subject } = look, folder = await folderNamed(box, look.folder);
  // Asked for first: what comes while the search runs is then found by it or lies above.
  const { validity, mails: [newest] } = await box.search(folder, {}, 1);
  const [, counted, last] = /^(\d+):(\d+)$/.exec(cursor ?? "") ?? [], end = newest?.uid ?? 0;
  if (counted !== validity) return { mails: [], cursor: `${validity}:${end}` };
  const above = Number(last);
  const found = await box.search(folder, { ...(from && { from }), ...(subject && { subject }), aboveUid: above, oldest: true }, mostMails);
  if (found.validity !== validity) return { mails: [], cursor: `${found.validity}:${Math.max(0, ...found.mails.map(({ uid }) => uid))}` };

  const own = bare(account.transport.mail?.from ?? "");
  const mails: NewMail[] = [];
  for (const head of found.mails) {
    if (head.notice && bare(head.from) === own) continue;
    let text: string;
    try { text = await textOf(await box.text(folder, head.uid)); } catch (error) {
      if (!(error instanceof AccountError) || !["gone", "limit", "refused"].includes(error.code)) throw error;
      if (error.code === "gone") continue;
      // One mail that cannot be read must not hold up all that come after it.
      text = `[${error.message}]`;
    }
    mails.push({ id: mailId(folder, validity, head.uid), from: head.from, subject: head.subject, date: head.date, text: firstOf(text, mostCharacters) });
  }
  const lastFound = found.mails.at(-1)?.uid ?? 0;
  return { mails, cursor: `${validity}:${found.mails.length === mostMails ? lastFound : Math.max(above, end, lastFound)}` };
}
