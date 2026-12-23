import { X509Certificate } from "node:crypto";
import type { Services } from "../server/services.ts";
import { today } from "../storage/settings.ts";

/*
 * When a certificate is renewed, and who hears of it when that fails. No number of days stands here, because authorities give certificates shorter
 * and shorter lives: everything is a part of the certificate's own life.
 */

const lifeOf = (certificate: string): { until: number; life: number } => {
  const { validFromDate, validToDate } = new X509Certificate(certificate);
  return { until: validToDate.getTime(), life: validToDate.getTime() - validFromDate.getTime() };
};

/** When to renew: when the authority says so, or else once a third of the life is left. Never so late that a failure could not be told in time. */
export function renewalOf(certificate: string, said: { from: Date } | null): Date {
  const { until, life } = lifeOf(certificate);
  return new Date(said ? Math.min(said.from.getTime(), until - life / 6) : until - life / 3);
}
/** Whether so little is left that people have to know when it cannot be renewed. */
export function isLate(certificate: string): boolean {
  const { until, life } = lifeOf(certificate);
  return Date.now() >= until - life / 6;
}

type Parts = Pick<Services, "accounts" | "spaces" | "engine">;
const administrators = ({ accounts }: Parts) => accounts.users().filter(({ role, disabled }) => role === "administrator" && !disabled);
/** Where the server's administrators are. The server's own clock is often that of no place in particular. */
export function zoneOf(parts: Parts): string | undefined {
  const [first] = administrators(parts);
  return first && today(parts.spaces.get(first.id)).timeZone;
}
export const endOf = (certificate: string, timeZone: string | undefined): string => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone }).format(lifeOf(certificate).until);
export const offlineWords = (certificate: string, timeZone: string | undefined): string => `Offline mode stops renewal. The certificate ends on ${endOf(certificate, timeZone)}.`;

/** Says to every administrator that the certificate will end. `reason` is null while offline mode is on. */
export function tellAdministrators(parts: Parts, certificate: string, reason: string | null): void {
  for (const { id } of administrators(parts)) {
    const space = parts.spaces.get(id), { timeZone } = today(space);
    const state = reason === null ? offlineWords(certificate, timeZone) : `The certificate ends on ${endOf(certificate, timeZone)} and could not be renewed: ${reason}`;
    parts.engine.notices.tell(space, { kind: "server", title: "NewHarness", state, text: "" });
  }
}
