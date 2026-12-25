import type { Params, Preview } from "@newharness/protocol";
import { attempt, call } from "./calls.ts";
import { conversations } from "./conversations.ts";
import { go, route } from "./route.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore, useStore } from "./store.ts";
import { showPanel } from "./view.ts";

/** The previews this page knows, and the one that is shown beside a conversation. */
type PreviewsState = { byId: Record<string, Preview>; beside: string | null };
const empty: PreviewsState = { byId: {}, beside: null };
export const previews = createStore<PreviewsState>(empty);
onLeft(() => previews.set(empty));

const put = (preview: Preview): void => previews.set((state) => ({ ...state, byId: { ...state.byId, [preview.id]: preview } }));
// What is pushed carries no address, so it only says that one has ended.
onPushed((event) => {
  if (event.type !== "preview.changed" || event.preview.state !== "ended" || !previews.get().byId[event.preview.id]) return;
  put(event.preview);
});

export const usePreview = (id: string | null): Preview | null => useStore(previews, ({ byId }) => (id === null ? null : (byId[id] ?? null)));

export const isPage = (path: string): boolean => /\.html?$/i.test(path);

/** Beside the conversation when that works in the same workspace, else on a page of its own. */
export const openPreview = (workspaceId: string, file: string): Promise<unknown> => attempt(async () => {
  const at = route.get();
  const conversationId = at.screen === "conversation" && conversations.get().byId[at.id]?.workspaceId === workspaceId ? at.id : null;
  const preview = await call("previews.open", { workspaceId, file, ...(conversationId !== null && { conversationId }) });
  put(preview);
  const now = route.get();
  // The person may have gone elsewhere meanwhile.
  if (conversationId === null || now.screen !== "conversation" || now.id !== conversationId) return go({ screen: "preview", id: preview.id });
  previews.set((state) => ({ ...state, beside: preview.id }));
  showPanel("preview");
});
/** Says that a page shows it, and gives its address to a page that was loaded anew. */
export const renewPreview = async (id: string): Promise<void> => put(await call("previews.renew", { id }));
/** Passed on for the model of the conversation. What cannot be sent is left out: the person sees it here. */
export const reportPreview = (id: string, entries: Params<"previews.report">["entries"], text: string | undefined): void => void attempt(() => call("previews.report", { id, entries, ...(text !== undefined && { text }) }), () => undefined);
export const stopPreview = (id: string): Promise<unknown> => attempt(() => call("previews.close", { id }));
