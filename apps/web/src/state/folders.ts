import type { Result, Workspace } from "@newharness/protocol";
import { strings } from "../strings.ts";
import { attempt, call } from "./calls.ts";
import { conversations } from "./conversations.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore, useStore } from "./store.ts";
import { loadWorkspaces, putWorkspace, useWorkspace } from "./workspaces.ts";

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
/** What to know before work changes anything in such a folder. */
export const aboutFolder = ({ writable, undo }: Folder): string => `${writable ? words.whereTheyAre : words.readOnly}${undo ? "" : ` ${words.noUndo}`}`;
/** Whether the files that a conversation changed stay as they are, because it works in a folder where nothing can be put back. */
export function useNoUndo(conversationId: string): boolean {
  const folder = useWorkspace(useStore(conversations, ({ byId }) => byId[conversationId]?.workspaceId))?.offered;
  return folder !== undefined && !folder.undo;
}
