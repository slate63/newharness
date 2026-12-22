import type { Params } from "@newharness/protocol";
import { useEffect } from "react";
import { startable, startWith } from "../skills/slash.ts";
import { connectors } from "../state/connectors.ts";
import { changeDraft, startChat } from "../state/drafts.ts";
import { serverInfo } from "../state/server-info.ts";
import { dismissSetup, isDismissed, loadSetup, type OfferPlace, setup, stepsLeft } from "../state/setup.ts";
import { skills } from "../state/skills.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { IconButton, useServerBlock } from "../ui/button.tsx";
import { ActionButton } from "../ui/parts.tsx";

const words = strings.setupOffer;
const skillName = "set-up-newharness";
/** The server's own MCP server. Its name is reserved, and without it the skill has no tools. */
const builtIn = "NewHarness";
/** Kept apart from what is being written in a new chat. */
const draftId = "setup";

/** Offers to go through the setup in a chat, while something is left to do and everything it needs is switched on. `options` are what was chosen for a new chat on the same screen. */
export function SetupOffer({ place, options = { kind: "chat" } }: { place: OfferPlace; options?: Params<"conversations.create"> }) {
  const { status, dismissed } = useStore(setup);
  const modelReady = useStore(serverInfo, ({ info }) => info?.modelReady ?? false);
  const servers = useStore(connectors, ({ list }) => list);
  const hasSkill = useStore(skills, ({ list }) => startable(list ?? []).some(({ name }) => name === skillName));
  const online = useServerBlock() === null;
  const possible = modelReady && hasSkill && !isDismissed(place, dismissed) && (servers ?? []).some(({ name, enabled }) => name === builtIn && enabled);
  useEffect(() => {
    if (possible && online) void loadSetup();
  }, [possible, online, servers]);
  const left = stepsLeft(status);
  if (!possible || left === 0) return null;

  const begin = async (): Promise<void> => {
    changeDraft(draftId, () => ({ text: startWith(skillName, words.message), files: [] }));
    await startChat(options, draftId);
  };
  const dismiss = (): void => {
    dismissSetup(place);
    showToast("info", place === "start" ? words.dismissedStart : words.dismissedSettings);
    // The offer goes away with its button, so the focus moves on instead of being lost.
    document.querySelector<HTMLElement>(place === "start" ? ".composer textarea" : "#main")?.focus({ preventScroll: true });
  };
  return (
    <section className="setup-offer" aria-label={words.title}>
      <div className="setup-offer-text">
        <strong>{words.title}</strong>
        <p className="help">{words.help} {words.left(left)}</p>
      </div>
      <ActionButton small icon="skill" busyLabel={words.starting} action={begin}>{words.action}</ActionButton>
      <IconButton small icon="close" label={words.dismiss} onClick={dismiss} />
    </section>
  );
}
