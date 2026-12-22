import { notify } from "../host.ts";
import { attempt } from "./calls.ts";
import { loadConversations } from "./conversations.ts";
import { loadModels } from "./models.ts";
import { leaveConversation, openConversation, reopen } from "./open-conversation.ts";
import { loadPreferences, preferences, updatePreferences } from "./preferences.ts";
import { followAddress, go, route } from "./route.ts";
import { loadWorkspaces } from "./workspaces.ts";
import "./users.ts";
import { loadJobs } from "./jobs.ts";
import { loadConnectors } from "./connectors.ts";
import { loadProposals } from "./memory.ts";
import { loadProjects } from "./projects.ts";
import { loadSkills } from "./skills.ts";
import { loadWebStatus } from "./web.ts";
import { refreshInfo } from "./info.ts";
import { onOpened, onPushed, start } from "./session.ts";
import { showToast } from "./toasts.ts";
import { strings } from "../strings.ts";

/** Saves the browser's time zone for a person who has none yet, so that the assistant knows which day it is for them. */
export async function keepTimeZone(): Promise<void> {
  const { timeZone } = new Intl.DateTimeFormat().resolvedOptions();
  if (preferences.get().settings?.timeZone !== null || !timeZone) return;
  // Nobody asked for this, so nobody is told when it fails: the server's own time zone goes on counting.
  await attempt(() => updatePreferences({ timeZone }), () => undefined);
}

/**
 * Asks for everything again. Who the user is comes first: while they still have to add a second factor,
 * the server refuses every other request.
 */
export async function catchUp(): Promise<void> {
  const info = await refreshInfo();
  if (info.mustAddSecondFactor) return;
  reopen();
  const has = (feature: string, load: () => Promise<void>): void => {
    if (info.features.includes(feature)) void attempt(load);
  };
  void attempt(loadConversations);
  void attempt(async () => { await loadPreferences(); await keepTimeZone(); });
  void attempt(loadModels);
  has("skills", loadSkills);
  has("projects", loadProjects);
  has("memory", loadProposals);
  has("connectors", loadConnectors);
  has("agent", loadWorkspaces);
  has("jobs", loadJobs);
  has("web", loadWebStatus);
}

/** Wires the state modules together. After every (re)connection everything is asked for again, so the page catches up. */
export function startInterface(): void {
  onOpened(() => void attempt(catchUp));
  onPushed((event) => {
    if (event.type !== "notification") return;
    const { title, body, conversationId } = event;
    const show = (): void => conversationId !== undefined ? go({ screen: "conversation", id: conversationId }) : undefined;
    const onScreen = document.visibilityState === "visible" && document.hasFocus();
    if (onScreen && conversationId !== undefined && openConversation.get().current?.id === conversationId && route.get().screen === "conversation") return;
    if (!onScreen && preferences.get().settings?.notifications && notify(title, body, show)) return;
    showToast("info", body ? `${title}: ${body}` : title, conversationId !== undefined ? { label: strings.open, run: show } : undefined);
  });
  followAddress();
  // Settings lie over the conversation, so it stays open behind them; a new chat replaces it.
  route.subscribe(() => route.get().screen === "new" && leaveConversation());
  void start();
}
