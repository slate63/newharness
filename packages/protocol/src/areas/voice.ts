import type { AccessOf } from "../method.ts";

export const voiceMethods = {};
export const voiceAccess = {} as const satisfies AccessOf<typeof voiceMethods>;
export const voiceEvents = [] as const;
