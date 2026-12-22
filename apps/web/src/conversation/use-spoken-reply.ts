import type { ConversationEvent } from "@newharness/protocol";
import { useEffect, useRef } from "react";
import { announce } from "../state/announcer.ts";
import type { Partial } from "../state/open-conversation.ts";
import { strings } from "../strings.ts";
import { speakableEnd, speakableText } from "./history.ts";

const interval = 3000;
const say = (text: string): void => announce(speakableText(text, strings.code.text));

/** Reads a streaming reply to screen readers a few sentences at a time instead of piece by piece. */
export function useSpokenReply(partial: Partial | null, events: ConversationEvent[], running: boolean): void {
  const text = useRef("");
  const spoken = useRef(0);
  const live = useRef(false);
  const last = events.at(-1);

  useEffect(() => {
    if (partial) {
      if (!live.current || partial.text.length < spoken.current) spoken.current = 0;
      live.current = true;
      text.current = partial.text;
      return;
    }
    if (!live.current) return;
    live.current = false;
    if (last?.kind === "assistant") say(last.body.text.slice(spoken.current));
    spoken.current = 0;
  }, [partial, last]);

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      const end = live.current ? speakableEnd(text.current, spoken.current) : -1;
      if (end < 0) return;
      say(text.current.slice(spoken.current, end));
      spoken.current = end;
    }, interval);
    return () => {
      clearInterval(timer);
      announce(strings.chat.finished);
    };
  }, [running]);
}
