import type { AccessOf } from "../method.ts";

export const startsMethods = {};
export const startsAccess = {} as const satisfies AccessOf<typeof startsMethods>;
export const startsEvents = [] as const;
