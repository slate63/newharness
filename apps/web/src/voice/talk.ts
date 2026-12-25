/** What happens next while somebody talks with the assistant. Only the rules; `talk-session.ts` does it. */

export type TalkState = "listening" | "thinking" | "speaking" | "paused" | "ended";
export type TalkEvent =
  /** The person has finished a turn. */ | "said"
  /** There was no word in it, or none that was understood. */ | "nothing"
  /** A sentence of the answer can be spoken. */ | "sentence"
  /** One has been spoken. */ | "spoken"
  /** Nothing more of the answer will come. */ | "finished"
  | "tap"
  /** The page cannot be seen any more, or the person paused. */ | "hidden"
  /** Something has to be decided on the screen, never by voice. */ | "card"
  /** It cannot go on by itself. */ | "failed"
  | "end";

/** `queued`: sentences not spoken yet. `replying`: more of the answer can still come. */
export function nextTalk(state: TalkState, event: TalkEvent, { queued, replying }: { queued: number; replying: boolean }): TalkState {
  if (state === "ended") return state;
  const onward = queued > 0 ? "speaking" : replying ? "thinking" : "listening";
  switch (event) {
    case "end": return "ended";
    case "hidden":
    case "card":
    case "failed": return "paused";
    case "tap": return state === "paused" ? onward : "listening";
    case "said": return state === "listening" ? "thinking" : state;
    case "nothing": return state === "thinking" ? "listening" : state;
    case "sentence": return state === "thinking" ? "speaking" : state;
    case "spoken": return state === "speaking" ? onward : state;
    case "finished": return state === "thinking" ? onward : state;
  }
}
