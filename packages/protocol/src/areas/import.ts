import type { AccessOf } from "../method.ts";

export const importMethods = {};
export const importAccess = {} as const satisfies AccessOf<typeof importMethods>;
export const importEvents = [] as const;
