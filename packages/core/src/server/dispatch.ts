import { type Confirmation, methods } from "@newharness/protocol";
import type { z } from "zod";
import { databaseProblem, UserError } from "../errors.ts";
import { DatabaseError } from "../storage/database.ts";
import { readServerSettings } from "../storage/settings.ts";
import type { Caller, Handler, Handlers, Services } from "./services.ts";

/** What works for someone who still has to add the second factor this server requires. */
const beforeSecondFactor = new Set(["server.info", "settings.get", "account.startSecondFactor", "account.finishSecondFactor", "account.sessions"]);

export const factorProblem = "This server requires a second factor. Add one to your account first.";
/** This server requires a second factor and this person has not added one. Nothing of theirs is served until they do. */
export const mustAddFactor = (s: Services, userId: string): boolean => readServerSettings(s.db).requireSecondFactor && !s.accounts.hasSecondFactor(userId);

export type Request = { method: string; params?: unknown; confirm?: z.infer<typeof Confirmation> | undefined };
/** Answers with the method's result, or fails with a `UserError` whose message is fit for the person. */
export type Dispatch = (caller: Caller, request: Request) => Promise<unknown>;

/** What the person is told about any failure. One that was not meant for them goes to the log. */
export function forPerson(s: Services, method: string, error: unknown): UserError {
  if (error instanceof UserError) return error;
  s.config.log(`${method}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  const passing = error instanceof DatabaseError ? databaseProblem(error.code) : undefined;
  return new UserError("internal", passing ?? "Something went wrong inside the server. The administrator can see the details in the log.");
}

/**
 * The one way to run a protocol method, whoever asks: a browser over its WebSocket, or a part of the core.
 * `caller.by` says how they ask. Every check is here, so no way in can have fewer of them than another.
 */
export const createDispatch = (s: Services, handlers: Handlers): Dispatch => async (caller, { method, params, confirm }) => {
  const { accounts } = s;
  try {
    const { by } = caller;
    // Checked for every request, not only when the connection opened. The assistant has no session: it works for the account, also in a job that runs when nobody is signed in.
    const alive = by.kind === "assistant" || accounts.sessionAlive(caller.sessionId);
    const user = alive ? accounts.user(caller.user.id) : undefined;
    if (!user || user.disabled) throw new UserError("refused", by.kind === "assistant" ? "This account is not in use any more." : "Your session has ended. Sign in again.");
    const current: Caller = { ...caller, user };
    const handler = Object.hasOwn(handlers, method) ? (handlers[method as keyof Handlers] as Handler<never> | undefined) : undefined;
    if (!handler) throw new UserError("not-found", `This server has no "${method}" request.`);
    if (!beforeSecondFactor.has(method) && mustAddFactor(s, user.id)) throw new UserError("refused", factorProblem);
    if (handler.administrator && user.role !== "administrator") throw new UserError("refused", "Only an administrator can do this.");
    const parsed = methods[method as keyof typeof methods].params.safeParse(params ?? {});
    if (!parsed.success) throw new UserError("invalid", parsed.error.issues.map((issue) => `${issue.path.join(".") || "request"}: ${issue.message}`).slice(0, 3).join(" "));
    const sensitive = typeof handler.sensitive === "function" ? handler.sensitive(parsed.data as never, current, s) : handler.sensitive;
    // The password was checked with the answer to the card. A code from an authenticator works only once, so it cannot be checked again here.
    if (sensitive && !(by.kind === "assistant" && by.confirmed)) await accounts.confirm(user, confirm);
    return await handler.run(parsed.data as never, current, s);
  } catch (error) { throw forPerson(s, method, error); }
};
