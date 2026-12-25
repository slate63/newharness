import type { ConversationEvent } from "@newharness/protocol";
import type { EventOf } from "./store.ts";

/** Stands beside a message that was said aloud and whose answer is going to be heard. */
export const spokenNotice: EventOf<"notice">["body"] = { label: "spoken", text: "This is spoken. Answer in one to three short sentences, without lists or code." };

/** Whether the person said their last message aloud. */
export const wasSpoken = (path: readonly ConversationEvent[]): boolean =>
  path.slice(path.findLastIndex((event) => event.kind === "user") + 1).some((event) => event.kind === "notice" && event.body.label === spokenNotice.label);
