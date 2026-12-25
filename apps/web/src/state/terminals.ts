import type { Terminal, Workspace } from "@newharness/protocol";
import { strings } from "../strings.ts";
import { attempt, call } from "./calls.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore, useStore } from "./store.ts";

/** The terminals of each workspace that was looked at, and which of them is shown. `opening` are the workspaces in which one is being opened. */
type TerminalsState = { of: Record<string, Terminal[]>; shown: Record<string, string>; opening: Record<string, boolean> };
const empty: TerminalsState = { of: {}, shown: {}, opening: {} };
export const terminals = createStore<TerminalsState>(empty);
onLeft(() => terminals.set(empty));

type Output = { seq: number; text: string };
/** Output goes straight to the screen that draws it, and through no store. */
const screens = new Map<string, (output: Output) => void>();
export function onOutput(id: string, draw: (output: Output) => void): () => void {
  screens.set(id, draw);
  return () => { if (screens.get(id) === draw) screens.delete(id); };
}

const change = (workspaceId: string, next: (list: Terminal[]) => Terminal[]): void => terminals.set((state) => ({ ...state, of: { ...state.of, [workspaceId]: next(state.of[workspaceId] ?? []) } }));
const put = (terminal: Terminal): void => change(terminal.workspaceId, (list) => (list.some(({ id }) => id === terminal.id) ? list.map((each) => (each.id === terminal.id ? terminal : each)) : [...list, terminal]));
/** Closed here a moment ago. What the server still says of them brings none back. */
const closed = new Set<string>();
onPushed((event) => {
  if (event.type === "terminal.output") screens.get(event.id)?.(event);
  // A workspace nobody looked at is asked for as a whole when somebody does.
  if (event.type === "terminal.changed" && terminals.get().of[event.terminal.workspaceId] && !closed.has(event.terminal.id)) put(event.terminal);
});

export const useTerminals = (workspaceId: string): Terminal[] | null => useStore(terminals, ({ of }) => of[workspaceId] ?? null);
export const showTerminal = (workspaceId: string, id: string): void => terminals.set((state) => ({ ...state, shown: { ...state.shown, [workspaceId]: id } }));
export async function loadTerminals(workspaceId: string): Promise<void> {
  const before = terminals.get().of[workspaceId] ?? [];
  const list = await call("terminals.list", { workspaceId });
  // One that this page showed and the server does not know ended with the server.
  const lost = before.filter((each) => !closed.has(each.id) && !list.some(({ id }) => id === each.id)).map((each): Terminal => (each.state === "ended" ? each : { ...each, state: "ended", busy: false, endedWhy: strings.terminals.restarted }));
  // One that was opened while this was asked stays as well.
  change(workspaceId, (now) => [...lost, ...list, ...now.filter(({ id }) => ![...before, ...list].some((each) => each.id === id))]);
}
const isOpening = (workspaceId: string, opening: boolean): void => terminals.set((state) => ({ ...state, opening: { ...state.opening, [workspaceId]: opening } }));
export async function openTerminal(workspaceId: string): Promise<void> {
  if (terminals.get().opening[workspaceId]) return;
  isOpening(workspaceId, true);
  // Its real size is known once it is drawn.
  await attempt(async () => {
    const terminal = await call("terminals.open", { workspaceId, cols: 80, rows: 24 });
    put(terminal);
    showTerminal(workspaceId, terminal.id);
  });
  isOpening(workspaceId, false);
}
/** For the buttons that lead to the terminals: whoever has none gets one. */
export const showTerminals = (workspaceId: string): Promise<unknown> => attempt(async () => {
  await loadTerminals(workspaceId);
  if (!terminals.get().of[workspaceId]?.some(({ state }) => state !== "ended")) await openTerminal(workspaceId);
});
export async function closeTerminal({ id, workspaceId }: Terminal): Promise<void> {
  closed.add(id);
  change(workspaceId, (list) => list.filter((each) => each.id !== id));
  // The server may have forgotten it already.
  await attempt(() => call("terminals.close", { id }), () => undefined);
}

/** Why no terminal can be opened in a workspace, or null. */
export function terminalBlock({ commands, held }: Workspace): string | null {
  if (held) return strings.folders.onlyThere(held.deviceName);
  switch (commands?.engine) {
    case "none": return strings.terminals.noCommands;
    case "runner": return strings.terminals.noRunner;
    // Where nothing is said, the server answers when one is opened.
    default: return null;
  }
}

const readAloudKey = "newharness.terminal-read-aloud";
function wasReadAloud(): boolean { try { return localStorage.getItem(readAloudKey) === "yes"; } catch { return false; } }
/** Belongs to the device, as the program that reads the screen does. */
export const readAloud = createStore<{ on: boolean }>({ on: wasReadAloud() });
export function setReadAloud(on: boolean): void {
  readAloud.set({ on });
  try { localStorage.setItem(readAloudKey, on ? "yes" : "no"); } catch { /* It then lasts until the page is reloaded. */ }
}
