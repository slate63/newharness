import { PROTOCOL_VERSION, type PushedEvent, type SignInState } from "@newharness/protocol";
import { getSession, postSignIn, postSignOut, ProtocolClient, type ConnectionStatus, type SignInKind } from "../protocol-client.ts";
import { strings } from "../strings.ts";
import { createStore } from "./store.ts";
import { forgetKept, startWorker } from "./worker.ts";

export type Phase = "starting" | "unreachable" | "outdated" | "setup" | "signed-out" | "signed-in";
export const session = createStore<{ phase: Phase; notice: string | null }>({ phase: "starting", notice: null });

/** The live connection. `ready` turns true once the server has greeted this page for the first time. */
export const link = createStore<{ status: ConnectionStatus; retryAt: number | null; ready: boolean }>({ status: "closed", retryAt: null, ready: false });

type Hooks = { created: (() => void)[]; opened: (() => void)[]; pushed: ((event: PushedEvent) => void)[]; left: (() => void)[]; signedOut: (() => void)[]; signingOut: (() => Promise<void>)[] };
const hooks: Hooks = { created: [], opened: [], pushed: [], left: [], signedOut: [], signingOut: [] };
/** State modules register here: after each (re)connection, for each pushed event, and when the user signs out. */
export const onOpened = (hook: () => void): void => void hooks.opened.push(hook);
export const onPushed = (hook: (event: PushedEvent) => void): void => void hooks.pushed.push(hook);
export const onLeft = (hook: () => void): void => void hooks.left.push(hook);
/** Only when the user signs out themselves, and not when the session ended without them. */
export const onSignedOut = (hook: () => void): void => void hooks.signedOut.push(hook);
/** What the server still has to be told while the session lasts. It holds nobody up for long, and may fail. */
export const onSigningOut = (hook: () => Promise<void>): void => void hooks.signingOut.push(hook);
/** Runs when this page has just created the account it is now signed in to. */
export const onCreated = (hook: () => void): void => void hooks.created.push(hook);

export const client = new ProtocolClient({
  status(status, retryAt) {
    link.set((previous) => ({ status, retryAt, ready: status === "open" || (previous.ready && status !== "signed-out" && status !== "closed") }));
    if (status === "open") for (const hook of hooks.opened) hook();
    if (status === "outdated") outdated();
    if (status === "signed-out") leave(strings.signIn.ended);
  },
  event(event) {
    for (const hook of hooks.pushed) hook(event);
  },
});

/** The copy of this page is as old as the page, so loading it again must not bring it back, however slow the server is. */
function outdated(): void {
  void forgetKept();
  session.set({ phase: "outdated", notice: null });
}

function leave(notice: string | null): void {
  void forgetKept();
  for (const hook of hooks.left) hook();
  session.set({ phase: "signed-out", notice });
}

function accept(state: SignInState): void {
  if (state.protocolVersion !== PROTOCOL_VERSION) return outdated();
  session.set({ phase: state.state, notice: null });
  if (state.state === "signed-in") client.connect();
}

export async function start(): Promise<void> {
  session.set({ phase: "starting", notice: null });
  void startWorker();
  try {
    accept(await getSession());
  } catch {
    session.set({ phase: "unreachable", notice: null });
  }
}

/** Returns the server's answer so the form can show a problem, ask for a code, or wait. */
export async function submitSignIn(kind: SignInKind, body: Record<string, string>): Promise<SignInState> {
  const state = await postSignIn(kind, body);
  if (!state.problem && !state.needsSecondFactor) {
    if (state.state === "signed-in" && (kind === "setup" || kind === "invitation")) for (const hook of hooks.created) hook();
    accept(state);
    if (kind === "reset" && state.state === "signed-out") session.set({ phase: "signed-out", notice: strings.reset.done });
  }
  return state;
}

const longestFarewell = 3_000;
export async function signOut(): Promise<void> {
  await Promise.race([Promise.allSettled(hooks.signingOut.map((hook) => hook())), new Promise((resolve) => { setTimeout(resolve, longestFarewell); })]);
  await postSignOut();
  client.close();
  for (const hook of hooks.signedOut) hook();
  leave(null);
}
