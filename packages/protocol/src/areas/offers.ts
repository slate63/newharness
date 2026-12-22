import type { AccessOf } from "../method.ts";

export const offersMethods = {};
export const offersAccess = {} as const satisfies AccessOf<typeof offersMethods>;
export const offersEvents = [] as const;
