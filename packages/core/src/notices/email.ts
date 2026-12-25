import { AccountError } from "@newharness/runtime";
import { UserError } from "../errors.ts";
import { sendMail } from "../personal/for-others.ts";
import type { Services } from "../server/services.ts";
import type { Channel, Sent } from "./channel.ts";

/** Another try cannot help here: the person has to do something first, and then press Test. */
const paused = (problem: string): Sent => ({ ok: false, status: null, problem, pause: true });

/**
 * A mail from the person's own account to that same account and to nobody else, as plain text with the link. The account is asked for right before,
 * so that one that is gone or switched off pauses the device at once. What goes wrong while sending is a failure like another, because then the mail
 * server may only be away for a while.
 */
export const emailChannel = (services: Pick<Services, "connectors" | "spaces">): Channel => ({
  kind: "email",
  send: async ({ userId, secret: { account = "" } }, { title, body, link }) => {
    try { services.connectors.account(userId, account); } catch (error) {
      if (error instanceof UserError && error.code === "not-found") return paused("This mail account is gone. Choose another.");
      if (error instanceof UserError && error.code === "unavailable") return paused("This mail account is switched off. Switch it on again, then press Test.");
      throw error;
    }
    try { await sendMail(services, userId, account, { subject: title, text: `${body}\n\n${link}` }); } catch (error) {
      // Both are written for a person and hold no password. Anything else is logged by whoever called, without its words.
      if (error instanceof UserError || error instanceof AccountError) return { ok: false, status: null, problem: `It did not work: ${error.message}` };
      throw error;
    }
    return { ok: true };
  },
});
