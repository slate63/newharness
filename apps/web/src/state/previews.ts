import type { Params, Preview, Workspace } from "@newharness/protocol";
import { strings } from "../strings.ts";
import { attempt, call } from "./calls.ts";
import { conversations } from "./conversations.ts";
import { openConversation } from "./open-conversation.ts";
import { go, route } from "./route.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore, useStore } from "./store.ts";
import { showPanel } from "./view.ts";

/** A program that can be previewed: a command in the background of a conversation, or without a conversation what runs in a terminal, whose id is then the handle. */
export type ProgramPlace = { workspaceId: string; conversationId: string | null; handle: string };
/** The previews this page knows, those of programs with where they run, and the one that is shown beside a conversation. */
type PreviewsState = { byId: Record<string, Preview>; programs: Record<string, ProgramPlace>; beside: string | null };
const empty: PreviewsState = { byId: {}, programs: {}, beside: null };
export const previews = createStore<PreviewsState>(empty);
/** The ports that programs have opened since this page was loaded, in the order in which they did. */
export type Offer = ProgramPlace & { port: number };
export const offers = createStore<Offer[]>([]);
onLeft(() => { previews.set(empty); offers.set([]); });
export const isAt = (one: ProgramPlace, other: ProgramPlace): boolean => one.workspaceId === other.workspaceId && one.conversationId === other.conversationId && one.handle === other.handle;

const put = (preview: Preview): void => previews.set((state) => ({ ...state, byId: { ...state.byId, [preview.id]: preview } }));
onPushed((event) => {
  if (event.type === "preview.port") {
    const { workspaceId, conversationId, handle, port } = event;
    const offer: Offer = { workspaceId, conversationId, handle, port };
    offers.set((list) => (list.some((each) => each.port === port && isAt(each, offer)) ? list : [...list, offer]));
  }
  if (event.type !== "preview.changed") return;
  const { preview } = event;
  const held = previews.get().byId[preview.id];
  if (!held) return;
  if (preview.state === "ended") return put(preview);
  // What is pushed goes to every browser of the person, so it has no address and does not know whether this one runs scripts. The answer to this browser does.
  put({ ...held, state: preview.state, why: preview.why });
  renewPreview(preview.id).catch(() => undefined);
});
// The handles of commands are given out again from the first when the server was restarted. A port of one that ended must not be offered for the next.
let background: unknown;
openConversation.subscribe(() => {
  const { current } = openConversation.get();
  if (current?.status !== "ready" || current.background === background) return;
  background = current.background;
  const isGone = ({ conversationId, handle }: Offer): boolean => conversationId === current.id && !current.background.some((each) => each.running && each.handle === handle);
  offers.set((list) => (list.some(isGone) ? list.filter((each) => !isGone(each)) : list));
});

export const usePreview = (id: string | null): Preview | null => useStore(previews, ({ byId }) => (id === null ? null : (byId[id] ?? null)));

export const isPage = (path: string): boolean => /\.html?$/i.test(path);

/** The conversation on screen, when it works in this workspace. */
function conversationIn(workspaceId: string): string | null {
  const at = route.get();
  return at.screen === "conversation" && conversations.get().byId[at.id]?.workspaceId === workspaceId ? at.id : null;
}
/** Beside the conversation it was asked for in, else on a page of its own. */
function show(preview: Preview, conversationId: string | null): void {
  const now = route.get();
  // The person may have gone elsewhere meanwhile.
  if (conversationId === null || now.screen !== "conversation" || now.id !== conversationId) return go({ screen: "preview", id: preview.id });
  previews.set((state) => ({ ...state, beside: preview.id }));
  showPanel("preview");
}
export const openPreview = (workspaceId: string, file: string): Promise<unknown> => attempt(async () => {
  const conversationId = conversationIn(workspaceId);
  const preview = await call("previews.open", { workspaceId, file, ...(conversationId !== null && { conversationId }) });
  put(preview);
  show(preview, conversationId);
});
/** Shows what a program answers on a port. A failure is for the caller to show. `opened` is called before the page changes. */
export async function openProgram(place: ProgramPlace, port: number, opened?: () => void): Promise<void> {
  const { workspaceId, conversationId, handle } = place;
  const beside = conversationIn(workspaceId);
  const preview = await call("previews.open", { workspaceId, handle, port, ...(conversationId !== null && { conversationId }) });
  previews.set((state) => ({ ...state, programs: { ...state.programs, [preview.id]: place } }));
  put(preview);
  opened?.();
  show(preview, beside);
}
/** Why no program of a workspace can be previewed, or null. */
export function programBlock({ commands, held }: Workspace): string | null {
  if (held) return strings.folders.onlyThere(held.deviceName);
  switch (commands?.engine) {
    case "none": case "built-in": return strings.previews.noPrograms;
    case "runner": return strings.previews.noRunner;
    // Where nothing is said, the server answers when one is opened.
    default: return null;
  }
}
/** Says that a page shows it, and gives its address to a page that was loaded anew. */
export const renewPreview = async (id: string): Promise<void> => put(await call("previews.renew", { id }));
/** Passed on for the model of the conversation. What cannot be sent is left out: the person sees it here. */
export const reportPreview = (id: string, entries: Params<"previews.report">["entries"], text: string | undefined): void => void attempt(() => call("previews.report", { id, entries, ...(text !== undefined && { text }) }), () => undefined);
export const stopPreview = (id: string): Promise<unknown> => attempt(() => call("previews.close", { id }));
