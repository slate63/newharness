import type { Result, Workspace } from "@newharness/protocol";
import { strings } from "../strings.ts";
import { attempt, call } from "./calls.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore } from "./store.ts";
import { loadWorkspaces, putWorkspace } from "./workspaces.ts";

const words = strings.folders;
type Folder = NonNullable<Workspace["offered"]>;

/** The folders of the server's machine that this person may use. */
export const myFolders = createStore<Result<"folders.mine">>([]);
onLeft(() => myFolders.set([]));

export const loadFolders = async (): Promise<void> => myFolders.set(await call("folders.mine", {}));
onPushed((event) => {
  if (event.type !== "folders.changed") return;
  // Nobody asked for this here, so nobody is told when it fails.
  void attempt(loadFolders, () => undefined);
  // The entries of such folders say what may be done in them.
  void attempt(loadWorkspaces, () => undefined);
});

/** Makes the workspace that stands for a folder, or finds the one that is there. */
export async function openFolder(name: string): Promise<true> {
  putWorkspace(await call("workspaces.create", { kind: "offered", name, offered: name }));
  return true;
}
/** Why work cannot begin now in a folder on a computer, or null. */
export const heldBlock = (held: Workspace["held"]): string | null => (!held || held.state === "online" ? null : words.heldBlocks[held.state](held.deviceName));
/** How a folder on a computer is called where it stands beside others. */
export const heldName = ({ name, held }: Workspace): string => (held ? words.onComputer(held.deviceName, name) : name);
/** What to know before work changes anything in such a folder. */
export const aboutFolder = ({ writable }: Folder): string => (writable ? words.whereTheyAre : words.readOnly);
