import { useEffect, useRef, type ReactNode } from "react";
import { openLayer } from "../state/layers.ts";
import { preferences } from "../state/preferences.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Icon, type IconName } from "../ui/icons.tsx";
import { loudness } from "./dictate.ts";
import type { TalkState } from "./talk.ts";
import { end, pause, talk, tap } from "./talk-session.ts";
import "../styles/voice.css";

const words = strings.voice.talk;
const signs: Record<TalkState, IconName> = { listening: "microphone", thinking: "more", speaking: "speaker", paused: "pause", ended: "pause" };
const says: Record<TalkState, string> = { listening: words.listening, thinking: words.thinking, speaking: words.speaking, paused: words.paused, ended: "" };
const taps: Partial<Record<TalkState, string>> = { thinking: words.tapThinking, speaking: words.tapSpeaking };

/** Lies over the whole screen while somebody talks. `cards` are what waits for a decision, which is made here with a finger and never by voice. */
export function TalkView({ cards }: { cards: ReactNode }) {
  const { state, starting, last, problem } = useStore(talk);
  const canInterrupt = useStore(preferences, ({ settings }) => settings?.voice.interrupt ?? false);
  const element = useRef<HTMLDialogElement>(null);
  const main = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const dialog = element.current;
    const before = document.activeElement;
    if (dialog && !dialog.open) dialog.showModal();
    main.current?.focus({ preventScroll: true });
    return () => {
      dialog?.close();
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => openLayer(end), []);
  // A card that was answered takes the focus with it.
  useEffect(() => { if (!problem && document.activeElement === document.body) main.current?.focus({ preventScroll: true }); }, [problem]);

  const isPaused = state === "paused" && !starting;
  const now = starting ? strings.voice.starting : isPaused && problem ? problem : says[state];
  const hint = starting ? "" : state === "speaking" && canInterrupt ? words.speakOver : (taps[state] ?? "");
  return (
    <dialog
      ref={element} className="talk" aria-label={words.talk} data-state={starting ? "starting" : state}
      onCancel={(event) => { event.preventDefault(); end(); }}
      // A browser may close it without asking. Nobody may be listened to without seeing it.
      onClose={({ currentTarget }) => { if (!currentTarget.open) end(); }}
      onClick={({ target }) => { if (target instanceof Element && !target.closest("button, a, .pending")) tap(); }}
    >
      <div className="talk-middle">
        <button type="button" className="talk-sign" aria-label={hint || (isPaused ? strings.voice.goOn : now)} onClick={tap}>
          {state === "listening" && <Ring />}
          <Icon name={starting ? "microphone" : signs[state]} size={64} />
        </button>
        <p className="talk-state">{now}</p>
        {/* Read out only while the microphone is off. Otherwise a screen reader's own voice would be heard as the person's. */}
        <p className="visually-hidden" role="status">{isPaused ? now : ""}</p>
        <p className="talk-hint">{isPaused ? "" : problem || hint}</p>
        <p className="talk-last" dir="auto">{last}</p>
      </div>
      {cards}
      <div className="talk-actions">
        <Button ref={main} icon={isPaused ? "play" : "pause"} onClick={isPaused ? tap : pause}>{isPaused ? strings.voice.goOn : strings.voice.pause}</Button>
        <Button icon="close" onClick={end}>{words.end}</Button>
      </div>
    </dialog>
  );
}

/** Grows with how loud it is, so that the person sees that they are heard. */
function Ring() {
  const level = useStore(loudness, (now) => now.level);
  return <span className="talk-ring" aria-hidden="true" style={{ transform: `scale(${1 + Math.min(Math.sqrt(level * 4), 1) * 0.35})` }} />;
}
