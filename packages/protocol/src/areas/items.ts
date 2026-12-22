import type { AccessOf } from "../method.ts";

export const itemsMethods = {};
export const itemsAccess = {} as const satisfies AccessOf<typeof itemsMethods>;
export const itemsEvents = [] as const;
