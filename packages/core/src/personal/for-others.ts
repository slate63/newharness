import { AccountError } from "@newharness/runtime";
import type { Services } from "../server/services.ts";
import { firstOf } from "../online/characters.ts";
import { accountsOf } from "./account-server.ts";
import { folderNamed, mailId, textOf } from "./mail.ts";

export type NewMail = { id: string; from: string; subject: string; /** ISO, or empty when the mail names none that can be read. */ date: string; text: string };
const mostMails = 20, mostCharacters = 20_000;

const bare = (person: string) => (/<([^<>]*)>$/.exec(person)?.[1] ?? person).trim().toLowerCase();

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
