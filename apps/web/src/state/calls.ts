import type { MethodName, Params, Result } from "@newharness/protocol";
import { RequestError, type Confirm } from "../protocol-client.ts";
import { strings } from "../strings.ts";
import { askPassword, closePassword } from "./confirm.ts";
import { serverInfo } from "./server-info.ts";
import { client, onLeft } from "./session.ts";
import { showToast } from "./toasts.ts";

/** The user closed the password dialog; nothing went wrong and nothing is shown. */
export class Cancelled extends Error {}

let confirming: Promise<unknown> = Promise.resolve();

/** Makes a request. When the core asks for the password, asks the user and sends the same request again. */
export async function call<M extends MethodName>(method: M, params: Params<M>): Promise<Result<M>> {
  try {
    return await client.request(method, params);
  } catch (error) {
    if (!needsConfirmation(error)) throw error;
    // One dialog at a time, even when two actions need it at once.
    const attempt = confirming.then(() => onceConfirmed(method, params, error));
    confirming = attempt.catch(() => undefined);
    return attempt;
  }
}

const needsConfirmation = (error: unknown): error is RequestError =>
  error instanceof RequestError && (error.code === "password-required" || error.code === "second-factor-required" || error.code === "wrong-password");

async function onceConfirmed<M extends MethodName>(method: M, params: Params<M>, first: RequestError): Promise<Result<M>> {
  let needsCode = first.code === "second-factor-required" || serverInfo.get().info?.user.secondFactor === true;
  let problem: string | null = null;
  for (;;) {
    const confirm: Confirm | null = await askPassword(problem, needsCode);
    if (!confirm) throw new Cancelled();
    try {
      const result = await client.request(method, params, confirm);
      closePassword();
      return result;
    } catch (error) {
      if (!needsConfirmation(error)) {
        closePassword();
        throw error;
      }
      needsCode ||= error.code === "second-factor-required";
      problem = error.message;
    }
  }
}
onLeft(closePassword);

export function explain(error: unknown): string {
  if (error instanceof RequestError) {
    if (error.code === "disconnected") return strings.errors.disconnected;
    if (error.code === "unreadable") return error.message ? `${strings.errors.unreadable} (${error.message})` : strings.errors.unreadable;
    return error.message || strings.errors.internal;
  }
  console.error(error);
  return strings.errors.unknown;
}

/** Runs an action started by a click: a failure becomes a message, a cancelled password prompt is silent. */
export async function attempt<T>(action: () => Promise<T>, tell = (problem: string): void => showToast("error", problem)): Promise<T | undefined> {
  try {
    return await action();
  } catch (error) {
    if (!(error instanceof Cancelled)) tell(explain(error));
    return undefined;
  }
}
