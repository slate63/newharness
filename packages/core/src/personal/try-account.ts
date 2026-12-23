import { type AccountPart, type AccountTransport, accountHosts } from "@newharness/protocol";
import { AccountError, entriesBody, longestList, readEntries } from "@newharness/runtime";
import { hostAndPort } from "../connectors/config.ts";
import { UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import { isAtHome } from "./account-rules.ts";
import { type AccountDefinition, type OpenAccount, withoutSecrets } from "./account-server.ts";
import { check, collectionsOf } from "./dav-objects.ts";

type Part = AccountPart["part"];
export type Tried = {
  /** With only the parts that work. Null when none does. */
  transport: AccountTransport | null; parts: AccountPart[];
  /** A certificate of a server at home that nobody vouches for, and that the person has to look at first. */
  certificate: { host: string; sha256: string } | null;
};

const longest = 20_000;
const names: Record<Part, string> = { mail: "Mail", calendar: "Calendar", contacts: "Contacts", files: "Files" };
const count = (many: number, one: string) => `${many} ${one}${many === 1 ? "" : "s"}`;
/** Signs in at one server of an account, and says what was found. */
type Step = { host: string; run: (account: OpenAccount) => Promise<string> };

const mailbox = async (account: OpenAccount): Promise<string> => { await (await account.mailbox()).folders(); return "Mail works."; };
const outgoing = async (account: OpenAccount): Promise<string> => { await account.trySending(); return ""; };
const linked = async (account: OpenAccount): Promise<string> => {
  if (!/^\uFEFF?\s*BEGIN:VCALENDAR/i.test(await account.linkedCalendar())) throw new UserError("invalid", "there is no calendar at this address.");
  return "Calendar: the link works. It can only be read.";
};
const lists = (part: "calendar" | "contacts") => async (account: OpenAccount): Promise<string> => {
  const found = (await collectionsOf(account.dav(part), part)).length, one = part === "calendar" ? "calendar" : "address book";
  if (!found) throw new UserError("invalid", `this account has no ${one}.`);
  return `${names[part]}: ${count(found, one)}.`;
};
const folder = async (account: OpenAccount): Promise<string> => {
  const answer = await account.dav("files").request("PROPFIND", "", { headers: { depth: "0", "content-type": "application/xml; charset=utf-8" }, body: entriesBody, limitBytes: longestList });
  check(answer, names.files, { gone: "there is no folder at this address." });
  if (!(await readEntries(answer)).some(({ isFolder }) => isFolder)) throw new UserError("invalid", "there is no folder at this address.");
  return "Files work.";
};

/** What went wrong, as the rest of a sentence that begins with the part. */
function reason(part: Part, error: unknown): string {
  if (!(error instanceof AccountError || error instanceof UserError)) return "something went wrong inside NewHarness.";
  return error.message.replace(`${names[part]}: `, "").replace(/^(?:The|Nobody) /, (word) => word.toLowerCase());
}

/** Tries every part of an account that is not saved, all at once. `open` gives a way to its servers that ends with the trial. */
export async function tryAccount(open: (definition: AccountDefinition) => OpenAccount, definition: AccountDefinition, limitMs = longest): Promise<Tried> {
  const { transport } = definition;
  const once = async ({ host, run }: Step, certificate = transport.certificate): Promise<string> => {
    const account = open({ ...definition, transport: { ...transport, certificate } });
    // What is only being opened when the time is up is closed as soon as it is open.
    const opened: Promise<{ close: () => Promise<void> }>[] = [];
    const watched: OpenAccount = {
      ...account, mailbox: () => { const box = account.mailbox(); opened.push(box); return box; },
      dav: (part) => { const dav = account.dav(part); opened.push(Promise.resolve(dav)); return dav; },
    };
    let timer: NodeJS.Timeout | undefined;
    const over = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new AccountError("unreachable", `${host} did not answer in time.`)), limitMs); });
    try { return await Promise.race([run(watched), over]); } finally {
      clearTimeout(timer);
      for (const each of opened) each.then((one) => one.close()).catch(() => { /* it is over either way */ });
    }
  };
  let question: Tried["certificate"] = null;
  const attempt = async (step: Step): Promise<{ said: string } | { error: unknown }> => {
    try { return { said: await once(step) }; } catch (error) {
      if (!(error instanceof AccountError) || error.code !== "certificate") return { error };
      if (transport.certificate !== null && error.offered !== undefined) return { error: new AccountError("certificate", `${step.host} shows another certificate than the one you agreed to. An account can have one such certificate.`) };
      if (transport.certificate === null && isAtHome(step.host)) {
        // An empty one never fits, so the server shows its own and gets nothing.
        const shown = await once(step, "").catch((other: unknown) => other);
        if (shown instanceof AccountError && shown.offered !== undefined) question ??= { host: step.host, sha256: shown.offered };
      }
      return { error };
    }
  };

  const { mail, calendar, contacts, files } = transport;
  const at = (place: { url: string }) => new URL(place.url).hostname;
  const steps: Partial<Record<Part, Step>> = {
    ...(mail && { mail: { host: hostAndPort(mail.imap)[0], run: mailbox } }), ...(calendar && { calendar: { host: at(calendar), run: calendar.link ? linked : lists("calendar") } }),
    ...(contacts && { contacts: { host: at(contacts), run: lists("contacts") } }), ...(files && { files: { host: at(files), run: folder } }),
  };
  const [results, sending] = await Promise.all([
    Promise.all((Object.entries(steps) as [Part, Step][]).map(async ([part, step]) => ({ part, result: await attempt(step) }))),
    mail?.smtp ? attempt({ host: hostAndPort(mail.smtp)[0], run: outgoing }) : undefined,
  ]);
  const problem = sending && "error" in sending ? reason("mail", sending.error) : "";
  const parts = results.map(({ part, result }): AccountPart => {
    if ("error" in result) return { part, works: false, text: withoutSecrets(`${names[part]}: ${reason(part, result.error)}`, definition) };
    return { part, works: true, text: withoutSecrets(part === "mail" && problem ? `Mail can be read, but not sent: ${problem}` : result.said, definition) };
  });
  const works = (part: Part) => parts.some((each) => each.part === part && each.works);
  const kept: AccountTransport = {
    ...transport, mail: mail && works("mail") ? { ...mail, smtp: problem ? null : mail.smtp } : null,
    calendar: works("calendar") ? calendar : null, contacts: works("contacts") ? contacts : null, files: works("files") ? files : null,
  };
  // It counts at home alone, and with nothing left there nobody asks for it.
  if (!accountHosts(kept).some((entry) => isAtHome(hostAndPort(entry)[0]))) kept.certificate = null;
  return { transport: parts.some((each) => each.works) ? kept : null, parts, certificate: question };
}

/** Hosts that are open only while something is being tried, and those of them that are private. */
type Opening = { hosts: string[]; home: string[] };
const openings = new WeakMap<Services["spaces"], Set<Opening>>();
/** What the network helper lets through for trials now. */
export const openForTrials = ({ spaces }: Pick<Services, "spaces">): Opening[] => [...(openings.get(spaces) ?? [])];
/** Lets this server reach some hosts for as long as `work` takes. Nothing of it is saved. */
export async function whileOpen<T>({ spaces, network }: Pick<Services, "spaces" | "network">, opening: Opening, work: () => Promise<T>): Promise<T> {
  const all = openings.get(spaces) ?? new Set();
  openings.set(spaces, all.add(opening));
  try { await network.apply(); return await work(); } finally { all.delete(opening); await network.apply(); }
}
