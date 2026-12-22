import type { AccessOf } from "../method.ts";

export const helpersMethods = {};
export const helpersAccess = {} as const satisfies AccessOf<typeof helpersMethods>;
export const helpersEvents = [] as const;
