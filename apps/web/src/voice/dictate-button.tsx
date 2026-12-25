import { type RefObject, useEffect, useLayoutEffect, useState } from "react";
import { preferences } from "../state/preferences.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { IconButton } from "../ui/button.tsx";
import { ActionButton, Notice } from "../ui/parts.tsx";
import { closeProblem, dictate, dictation, failures, finish, loudness, tryAgain } from "./dictate.ts";
import { useListening } from "./status.ts";
import "../styles/voice.css";

const words = strings.voice;

/** Whether what is said goes into this message, or is still being written there. */
export const useDictating = (draftId: string): boolean => useStore(dictation, (now) => now.draftId === draftId && now.state !== "off");

/** The microphone beside the send button. */
export function DictateButton({ draftId, box }: { draftId: string; box: RefObject<HTMLTextAreaElement | null> }) {
  const isOff = useStore(preferences, ({ settings }) => settings?.voice.dictateWith === "off");
  const { how, reason } = useListening();
  const state = useStore(dictation, (now) => (now.draftId === draftId ? now.state : "off"));
  const written = useStore(dictation, (now) => (now.draftId === draftId ? now.written : 0));
  // The browser puts the cursor at the end whenever the text changes from outside.
  useLayoutEffect(() => {
    const { caret, draftId: current } = dictation.get();
    if (written > 0 && current === draftId) box.current?.setSelectionRange(caret, caret);
  }, [written, draftId, box]);
  // Whoever leaves the conversation is no longer talking to it.
  useEffect(() => () => { if (dictation.get().draftId === draftId) finish(); }, [draftId]);
  const isOn = state === "starting" || state === "listening";
  useEffect(() => {
    if (!isOn) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      finish();
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, [isOn]);
  if (isOff) return null;
  const begin = (): void => {
    if (!how) return;
    const element = box.current;
    const length = element?.value.length ?? 0;
    // Nobody has put the cursor anywhere yet.
    const caret = element && (element.selectionStart > 0 || document.activeElement === element) ? element.selectionStart : length;
    void dictate(draftId, caret, how);
  };
  if (isOn) return <IconButton className="dictate dictate-on" icon="stop" label={words.stopListening} aria-pressed onClick={() => finish()} />;
  return <IconButton className="dictate" icon="microphone" label={words.dictate} needsServer={how === "server"} blocked={reason ?? (state === "writing" ? words.writing : null)} onClick={begin} />;
}

/** Above the text while somebody speaks, and as long as something of it is missing. */
export function DictateBar({ draftId }: { draftId: string }) {
  const { draftId: current, state, since, problem } = useStore(dictation);
  const failed = useStore(failures, (all) => all.filter((each) => each.draftId === draftId).length);
  const now = current === draftId ? state : "off";
  return (
    <>
      <div className="dictate-bar" role="status" hidden={now === "off"}>
        {now === "starting" && words.starting}
        {now === "listening" && <><span>{words.listening}</span><Level /><Time since={since} /></>}
        {now === "writing" && words.writing}
      </div>
      {current === draftId && problem && <div className="dictate-problem" role="alert"><Notice tone="warn" action={<IconButton small icon="close" label={strings.close} onClick={closeProblem} />}>{problem}</Notice></div>}
      {failed > 0 && now === "off" && (
        <div className="dictate-bar">
          <span>{words.failed(failed)}</span>
          <ActionButton small look="quiet" busyLabel={words.writing} action={() => tryAgain(draftId)}>{words.tryAgain}</ActionButton>
        </div>
      )}
    </>
  );
}

function Level() {
  const level = useStore(loudness, (now) => now.level);
  // Speech is mostly far below the loudest a microphone can give.
  return <span className="dictate-level" aria-hidden="true"><span style={{ inlineSize: `${Math.round(Math.min(Math.sqrt(level * 4), 1) * 100)}%` }} /></span>;
}

function Time({ since }: { since: number }) {
  const [now, setNow] = useState(since);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  return <span className="dictate-time" aria-hidden="true">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>;
}
