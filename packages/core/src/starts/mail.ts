import type { Start } from "@newharness/protocol";
import { AccountError } from "@newharness/runtime";
import { hostAndPort } from "../connectors/config.ts";
import { UserError } from "../errors.ts";
import { firstOf, readable } from "../online/characters.ts";
import { within } from "../online/fetch-page.ts";
import { accountsOf } from "../personal/account-server.ts";
import { newMail } from "../personal/for-others.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import type { Looked, WatchSource } from "./watcher.ts";

type Needs = Pick<Services, "mayReach" | "settings" | "spaces">;

/** For everything one look asks. A server that answers slowly would hold up the looks of everybody. */
const longestMs = 5 * 60_000, longestProblem = 1000;

/** Looks for new mail in a folder of an account. `closing` ends what runs when the server stops. */
export function mailSource(services: Needs, closing: AbortSignal): WatchSource {
  const whenOf = ({ when }: Pick<Start, "when">) => { if (when.kind !== "mail") throw new Error("Not a mailbox."); return when; };
  /** Host and port of the mailbox. Throws when the account is gone or switched off. */
  const serverOf = (space: UserSpace, accountId: string): string => {
    const { mail } = accountsOf(services).openFor(space.id, accountId).transport;
    if (!mail) throw new UserError("unavailable", "This account has no mail.");
    return mail.imap;
  };
  const ask = async (space: UserSpace, start: Pick<Start, "when">, cursor: string | null) => {
    const { accountId, folder, from, subject } = whenOf(start);
    return await within(() => newMail(services, space.id, accountId, { folder, ...(from?.trim() && { from: from.trim() }), ...(subject?.trim() && { subject: subject.trim() }) }, cursor), AbortSignal.any([closing, AbortSignal.timeout(longestMs)]));
  };
  /** The words are kept and can be sent to a phone, and a mail server can repeat what it was sent. */
  const said = (space: UserSpace, start: Pick<Start, "when">, message: string) => firstOf(readable(accountsOf(services).withoutSecrets(space.id, whenOf(start).accountId, message)), longestProblem);
  return {
    host(start, space) {
      // The look says what is wrong with the account.
      try { return serverOf(space, whenOf(start).accountId); } catch (error) { if (error instanceof UserError) return null; throw error; }
    },
    async refuse(space, start) {
      // One that is switched off can be saved whatever has become of the account.
      if (!start.enabled) return;
      const { accountId } = whenOf(start);
      try { serverOf(space, accountId); } catch (error) {
        // While the account is switched off, the start waits for it.
        if (error instanceof UserError && error.code === "unavailable") return;
        throw error;
      }
      if (services.settings().offline) return;
      try { await ask(space, start, null); } catch (error) {
        if (error instanceof UserError && error.code === "invalid") throw new UserError("invalid", said(space, start, error.message));
        // What else is wrong with the account or its server can pass, and the start shows it until then.
        if (!(error instanceof UserError || error instanceof AccountError || (error instanceof Error && error.name === "TimeoutError"))) throw error;
      }
    },
    async look(space, start, kept): Promise<Looked> {
      const state = kept as string | null, { accountId } = whenOf(start), same = { state, private: true, news: [] };
      if (services.settings().offline) return { ...same, held: "The server's offline mode is on." };
      let host = "The mail server";
      try {
        const [name, port] = hostAndPort(serverOf(space, accountId));
        host = name;
        if (!services.mayReach(space.id, name, port)) return { ...same, held: `${name} is not on the administrator's list of hosts. Ask them to add it.` };
        const { mails, cursor } = await ask(space, start, state);
        return { state: cursor, private: true, news: mails.map(({ id, from, subject, text }) => ({ key: `${accountId} ${id}`, event: "New mail", title: readable(subject), author: readable(from), address: "", text: readable(text) })) };
      } catch (error) {
        if (error instanceof UserError && error.code === "unavailable") return { ...same, held: error.message };
        if (error instanceof UserError && error.code === "not-found") return { ...same, gone: error.message };
        if (error instanceof UserError || error instanceof AccountError) throw new UserError("unavailable", said(space, start, error.message));
        if (error instanceof Error && error.name === "TimeoutError") throw new UserError("unavailable", `${host} did not answer in time.`);
        throw error;
      }
    },
  };
}
