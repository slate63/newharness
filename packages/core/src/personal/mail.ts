import type { CallToolResult } from "@modelcontextprotocol/server";
import { AccountError, type Mailbox, type MailHead, type MailQuery } from "@newharness/runtime";
import { z } from "zod";
import { largestFile, sizeInWords } from "../connectors/results.ts";
import { UserError } from "../errors.ts";
import { firstOf, readable } from "../online/characters.ts";
import { cleanMail } from "../online/clean-page.ts";
import type { AccountTalk, AccountTool, OpenAccount } from "./account-server.ts";

/** Where a mail lies. `validity` changes when the server counts the mails of a folder anew, and then no old number means the same mail. */
export type MailPlace = { folder: string; validity: string; uid: number };
const lastUid = 4_294_967_295;
export const mailId = (folder: string, validity: string, uid: number): string => `${Buffer.from(folder).toString("base64url")}.${validity}.${uid}`;
export function readMailId(id: string): MailPlace {
  const [, name = "", validity = "", number = ""] = /^([\w-]+)\.(\d{1,10})\.([1-9]\d{0,9})$/.exec(id) ?? [];
  const folder = Buffer.from(name, "base64url").toString(), uid = Number(number);
  if (!name || /\p{Cc}/u.test(folder) || uid > lastUid || mailId(folder, validity, uid) !== id) throw new UserError("invalid", "That is not the id of a mail. Use one from search_mail.");
  return { folder, validity, uid };
}
/** The address alone, to compare it. */
export const bare = (person: string): string => (/<([^<>]*)>$/.exec(person)?.[1] ?? person).trim().toLowerCase();
const gone = () => new UserError("not-found", "That mail is no longer there. Search again.");

/** Does something with mails that were found before. */
export async function whereItWas<T>(box: Mailbox, places: Pick<MailPlace, "folder" | "validity">[], work: () => Promise<T>): Promise<T> {
  for (const [folder, validity] of new Map(places.map((place) => [place.folder, place.validity]))) {
    // No mail can lie above the last number, so this only opens the folder.
    const now = await box.search(folder, { aboveUid: lastUid - 1 }, 1).catch((error: unknown) => { throw error instanceof AccountError && error.code === "refused" ? gone() : error; });
    if (now.validity !== validity || places.some((place) => place.folder === folder && place.validity !== validity)) throw gone();
  }
  try { return await work(); } catch (error) { throw error instanceof AccountError && error.code === "gone" ? gone() : error; }
}

/** The folder that is marked for this use, or else has this name. */
export async function folderNamed(box: Mailbox, name: string): Promise<string> {
  const folders = await box.folders(), plain = name.toLowerCase();
  const found = folders.find(({ use }) => use === plain) ?? folders.find(({ path }) => path === name) ?? folders.find(({ path }) => path.toLowerCase() === plain);
  // Not "not-found": for who uses an account without a conversation that means the account itself is gone.
  if (!found) throw new UserError("invalid", `There is no folder "${name}". There are: ${folders.slice(0, 100).map(({ path }) => path).join(", ")}.`);
  return found.path;
}

const mostCharacters = 400_000;
/** What a person reads in a mail. When it cannot be shown, the reason stands in its place. */
export async function textOf({ plain, html }: { plain: string | null; html: string | null }): Promise<string> {
  if (plain?.trim()) return `${readable(firstOf(plain, mostCharacters)).trim()}${plain.length > mostCharacters ? "\n[The mail goes on. Only the first 400,000 characters were kept.]" : ""}`;
  if (!html?.trim()) return "";
  try { return await cleanMail(html, "drop"); } catch (error) {
    if (error instanceof UserError) return `[${error.message}]`;
    throw error;
  }
}

/** Nothing that a person cannot see goes to the model, whoever wrote it. */
export const answer = (text: string): CallToolResult => ({ content: [{ type: "text", text: readable(text) }] });
const mails = (count: number) => `${count} ${count === 1 ? "mail" : "mails"}`;
const firstFew = (all: string[], most: number) => `${all.slice(0, most).join(", ")}${all.length > most ? ` and ${all.length - most} more` : ""}`;
/** A time as the person's clock shows it. */
export const onClock = (iso: string, timeZone: string) => (iso ? new Date(iso).toLocaleString("sv-SE", { timeZone, dateStyle: "short", timeStyle: "short" }) : "unknown");
const subjectOf = ({ subject }: MailHead, longest = 1000) => firstOf(subject, longest) || "(none)";

const tool = <Shape extends z.ZodRawShape>(name: string, description: string, shape: Shape, rights: { looks: boolean; quiet: boolean }, run: (args: z.output<z.ZodObject<Shape>>, account: OpenAccount, talk: AccountTalk) => Promise<CallToolResult>): AccountTool =>
  ({ name, description, parameters: z.object(shape), part: "mail", ...rights, asksItself: false, run });
const looking = { looks: true, quiet: true };
const words = z.string().min(1).max(1000);
const id = z.string().max(5000);

const searchMail = tool("search_mail", "Searches the user's mail, newest first. Returns ids for read_mail.", {
  text: words.optional(), from: words.optional(), to: words.optional(), subject: words.optional(),
  after: z.string().optional().describe("YYYY-MM-DD, this day or later"), before: z.string().optional().describe("YYYY-MM-DD, earlier than this day"),
  folder: words.optional().describe("Without it: all mail, or the inbox"), unread: z.boolean().optional(), limit: z.int().min(1).max(50).default(20),
}, looking, async ({ folder: name, limit, ...asked }, { mailbox, timeZone }) => {
  const box = await mailbox();
  const folder = name === undefined ? (await box.folders()).find(({ use }) => use === "all")?.path ?? "INBOX" : await folderNamed(box, name);
  const found = await box.search(folder, asked as MailQuery, limit);
  if (!found.mails.length) return answer(`No mail in ${folder} matches that.`);
  const each = found.mails.map((mail) => [
    `id: ${mailId(folder, found.validity, mail.uid)}`, `From: ${mail.from}`, `To: ${firstFew(mail.to, 5)}`, `Date: ${onClock(mail.date, timeZone)}`, `Subject: ${subjectOf(mail, 300)}`,
    ...(mail.files.length ? [`Files: ${firstFew(mail.files.map((file) => file.name), 5)}`] : []), ...(mail.unread ? ["Unread"] : []),
  ].join("\n"));
  return answer(`${mails(each.length)} in ${folder}:\n\n${each.join("\n\n")}${each.length === limit ? "\n\nThere can be more. Narrow the search to see them." : ""}`);
});

const readMail = tool("read_mail", "Reads one mail: who, when, its text and the names of its files.", { id }, looking, async (args, { mailbox, timeZone }) => {
  const place = readMailId(args.id), box = await mailbox();
  const { head, ...contents } = await whereItWas(box, [place], () => box.text(place.folder, place.uid));
  const files = head.files.map(({ name, mediaType, bytes }, index) => `${index + 1}. ${name}, ${mediaType}, about ${sizeInWords(bytes)}`);
  return answer([
    `From: ${head.from}`, `To: ${firstFew(head.to, 50)}`, ...(head.cc.length ? [`Cc: ${firstFew(head.cc, 50)}`] : []), `Date: ${onClock(head.date, timeZone)}`, `Subject: ${subjectOf(head)}`,
    ...(files.length ? ["Files, which save_attachment fetches by their number:", ...files] : []), "", await textOf(contents) || "(No text.)",
  ].join("\n"));
});

const saveAttachment = tool("save_attachment", "Fetches one file of a mail, so that it can be read.", { id, number: z.int().min(1).max(200).describe("From the list of read_mail") }, looking, async ({ number, ...args }, { mailbox }) => {
  const place = readMailId(args.id), box = await mailbox();
  return await whereItWas(box, [place], async () => {
    const { files } = (await box.text(place.folder, place.uid)).head, file = files[number - 1];
    if (!file) throw new UserError("not-found", `This mail has ${files.length} ${files.length === 1 ? "file" : "files"}, and no number ${number}.`);
    const tooLarge = (size: string) => new UserError("refused", `${file.name} has ${size}. At most ${sizeInWords(largestFile)} can be fetched. Open it in your mail program.`);
    // The size is worked out from the encoded one and can be a little off. What is close is fetched and measured.
    if (file.bytes > largestFile * 1.02) throw tooLarge(`about ${sizeInWords(file.bytes)}`);
    const bytes = await box.file(place.folder, place.uid, number);
    if (bytes.length > largestFile) throw tooLarge(`${bytes.length.toLocaleString("en")} bytes`);
    return { content: [{ type: "resource", resource: { uri: `mail:///${encodeURIComponent(readable(file.name).toWellFormed())}`, mimeType: file.mediaType, blob: bytes.toString("base64") } }] };
  });
});

const moveMail = tool("move_mail", "Moves mails to a folder, or marks them.", { ids: z.array(id).min(1).max(100), to: words.describe('A folder name, "bin", "read" or "unread"') }, { looks: false, quiet: false }, async ({ ids, to }, { mailbox }) => {
  const places = [...new Set(ids)].map(readMailId), box = await mailbox();
  const byFolder = Map.groupBy(places, ({ folder }) => folder);
  const marks = to === "read" || to === "unread";
  const target = marks ? null : await folderNamed(box, to);
  let done = 0;
  try {
    await whereItWas(box, places, async () => {
      for (const [folder, its] of byFolder) {
        // Moved into its own folder, a mail would only get another id.
        if (folder === target) continue;
        const uids = its.map(({ uid }) => uid);
        await (target === null ? box.mark(folder, uids, to === "read") : box.move(folder, uids, target));
        done += uids.length;
      }
    });
  } catch (error) {
    if (!done || !(error instanceof AccountError || error instanceof UserError)) throw error;
    throw new UserError("unavailable", `${mails(done)} of ${places.length} ${done === 1 ? "was" : "were"} changed. Then this happened: ${error.message}`);
  }
  if (target === null) return answer(`Marked ${mails(done)} as ${to}.`);
  if (!done) return answer(`Nothing to move: ${places.length === 1 ? "this is" : "these are"} in ${target} already.`);
  return answer(`Moved ${mails(done)} to ${target}. A mail gets a new id when it is moved. One that was gone before is passed over.`);
});

export const mailTools: AccountTool[] = [searchMail, readMail, saveAttachment, moveMail];
