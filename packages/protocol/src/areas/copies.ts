import type { AccessOf } from "../method.ts";

export const copiesMethods = {};
export const copiesAccess = {} as const satisfies AccessOf<typeof copiesMethods>;
export const copiesEvents = [] as const;
