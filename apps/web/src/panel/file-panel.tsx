import { conversations } from "../state/conversations.ts";
import { useStore } from "../state/store.ts";
import { useWorkspace } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { FileBrowser } from "../workspaces/file-browser.tsx";
import { PanelHead } from "./side-panel.tsx";

/** The files of the workspace that agent work happens in, beside the conversation. */
export function FilePanel({ conversationId }: { conversationId: string }) {
  const workspace = useWorkspace(useStore(conversations, ({ byId }) => byId[conversationId]?.workspaceId));
  return (
    <>
      <PanelHead><h2>{strings.workfiles.title}</h2></PanelHead>
      <div className="panel-body">{workspace ? <FileBrowser key={workspace.id} workspace={workspace} /> : <p className="empty">{strings.workfiles.noWorkspace}</p>}</div>
    </>
  );
}
