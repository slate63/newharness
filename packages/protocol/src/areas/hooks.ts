import type { AccessOf } from "../method.ts";

export const hooksMethods = {};
export const hooksAccess = {} as const satisfies AccessOf<typeof hooksMethods>;
export const hooksEvents = [] as const;
