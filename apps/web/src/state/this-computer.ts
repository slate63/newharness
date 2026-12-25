import { type ComputerState, desktop } from "../desktop-bridge.ts";
import { strings } from "../strings.ts";
import { attempt } from "./calls.ts";
import { createStore, useStore } from "./store.ts";
import { showToast } from "./toasts.ts";
import { loadWorkspaces, workspaces } from "./workspaces.ts";

const words = strings.desktop;

/** What the desktop app says of the computer it runs on. In a browser nothing is known of it. */
const thisComputer = createStore<ComputerState>({ connected: false, folders: [] });

/** `open` hears which conversation was asked for by a click on a notification of the app. */
export function watchComputer(open: (conversationId: string) => void): void {
  const app = desktop();
  if (!app) return;
  app.onOpen(open);
  app.onState((state) => thisComputer.set(state));
  // Nobody asked for this, so nobody is told when it fails.
  void attempt(async () => thisComputer.set(await app.state()), () => undefined);
}

/** Whether a workspace is a folder of the computer that shows this page. */
export const useIsHere = (workspaceId: string): boolean => useStore(thisComputer, ({ folders }) => folders.some(({ id }) => id === workspaceId));

/** Lets the person choose and link a folder of this computer. Gives its workspace once the server knows it, or null. */
export async function chooseFolderHere(): Promise<string | null> {
  const chosen = await desktop()?.chooseFolder();
  if (!chosen) return null;
  await loadWorkspaces();
  if (workspaces.get().list?.some(({ id }) => id === chosen.workspaceId)) return chosen.workspaceId;
  showToast("info", words.linked);
  return null;
}
export const showFoldersHere = async (): Promise<void> => desktop()?.openFolders();

export const revealLabel = (): string => words.reveal[desktop()?.platform ?? "linux"];
export const revealFile = (workspaceId: string, path: string): Promise<unknown> => attempt(async () => {
  if ((await desktop()?.reveal(workspaceId, path)) === false) showToast("error", words.notRevealed);
});
