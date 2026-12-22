import type { AccessOf } from "../method.ts";

export const pullsMethods = {};
export const pullsAccess = {} as const satisfies AccessOf<typeof pullsMethods>;
export const pullsEvents = [] as const;
