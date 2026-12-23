import "../styles/web.css";
import type { ModelRef, Params } from "@newharness/protocol";
import { useState } from "react";
import { createPortal } from "react-dom";
import { attempt } from "../state/calls.ts";
import { findModel, models } from "../state/models.ts";
import { preferences, updatePreferences } from "../state/preferences.ts";
import { useResearchReady } from "../state/research.ts";
import { useStore } from "../state/store.ts";
import { useWebReady, webStatus } from "../state/web.ts";
import { strings } from "../strings.ts";
import { Button, IconButton } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";

const words = strings.web.here;

/** The globe beside the paperclip. It is there only where the administrator allows the web, and until the person has agreed once it says first what leaves. */
export function WebSwitch({ on, model, begun = false, research = false, onSwitch }: { on: boolean; model: ModelRef | null; /** Research can run here, where the server offers it. */ research?: boolean; /** The model has read something already. */ begun?: boolean; onSwitch: (on: boolean) => unknown }) {
  const ready = useWebReady("pages");
  const status = useStore(webStatus);
  const web = useStore(preferences, ({ settings }) => settings?.web);
  const cannotCall = useStore(models, ({ connections }) => findModel(connections, model)?.model.tools === false);
  const researches = useResearchReady() && research;
  const [explaining, setExplaining] = useState(false);
  if (!ready || !status || !web) return null;
  const explains = !on && web.inNewChats === null;
  const agree = (inNewChats: boolean): void => {
    setExplaining(false);
    onSwitch(true);
    void attempt(() => updatePreferences({ web: { ...web, inNewChats } }));
  };
  return (
    <>
      <IconButton
        icon="globe" className="web-switch" label={words.use} hint={on ? words.isOn : words.use} aria-pressed={on} aria-haspopup={explains ? "dialog" : undefined}
        needsServer blocked={cannotCall ? (researches ? words.cannotCallButResearch : words.cannotCall) : on ? null : status.problem || null} onClick={() => (explains ? setExplaining(true) : onSwitch(!on))}
      />
      {/* Outside the form of the message box, which Return on the tick would send. */}
      {explaining && createPortal(<Explanation service={status.service} begun={begun} onAgree={agree} onClose={() => setExplaining(false)} />, document.body)}
    </>
  );
}

function Explanation({ service, begun, onAgree, onClose }: { service: string; begun: boolean; onAgree: (inNewChats: boolean) => void; onClose: () => void }) {
  const [inNewChats, setInNewChats] = useState(false);
  return (
    <Dialog title={words.title} onClose={onClose}>
      <p>{service ? words.searches(service) : words.opens} {words.administrator}</p>
      {begun && <p>{words.readsAgain}</p>}
      <label className="radio"><input type="checkbox" checked={inNewChats} onChange={(event) => setInNewChats(event.target.checked)} />{words.inNewChats}</label>
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <Button look="primary" needsServer onClick={() => onAgree(inNewChats)}>{words.switchOn}</Button>
      </div>
    </Dialog>
  );
}

/** The switch of a conversation that does not exist yet. Until it is pressed the person's setting for new chats counts, but never for one that leaves no trace. */
export function useWebChoice(incognito: boolean): { on: boolean; choose: (on: boolean) => void; params: Pick<Params<"conversations.create">, "web"> } {
  const ready = useWebReady("pages");
  const inNewChats = useStore(preferences, ({ settings }) => settings?.web.inNewChats === true);
  const [chosen, setChosen] = useState<{ on: boolean; incognito: boolean } | null>(null);
  // What was switched on before a chat became incognito was not switched on for that.
  const choice = chosen && !(chosen.on && incognito && !chosen.incognito) ? chosen.on : null;
  return { on: ready && (choice ?? (inNewChats && !incognito)), choose: (on) => setChosen({ on, incognito }), params: ready && choice !== null ? { web: choice } : {} };
}
