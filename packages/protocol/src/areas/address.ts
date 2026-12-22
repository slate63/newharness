import type { AccessOf } from "../method.ts";

export const addressMethods = {};
export const addressAccess = {} as const satisfies AccessOf<typeof addressMethods>;
export const addressEvents = [] as const;
