import { z } from "zod";
import { type AccessOf, method, none } from "../method.ts";

/** What can turn speech into text here, or text into speech. `machine` is the computer that hears it or gets the text. Both are empty where nothing is chosen. */
const Listening = z.object({ available: z.boolean(), model: z.string(), machine: z.string() });

export const voiceMethods = {
  /** `voices` is empty where the program does not name its voices. */
  "voice.status": method(none, z.object({ listen: Listening, speak: Listening.extend({ voices: z.array(z.string()) }) })),
  /** Has the one model say a sentence and the other write down what it heard. `problem` is empty when all went well. */
  "voice.test": method(none, z.object({ spoken: z.boolean(), heard: z.string(), speakMs: z.number(), listenMs: z.number(), problem: z.string() })),
};
export const voiceAccess = { "voice.status": "read", "voice.test": "change" } as const satisfies AccessOf<typeof voiceMethods>;
export const voiceEvents = [] as const;
