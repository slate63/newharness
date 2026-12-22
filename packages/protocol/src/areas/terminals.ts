import type { AccessOf } from "../method.ts";

export const terminalsMethods = {};
export const terminalsAccess = {} as const satisfies AccessOf<typeof terminalsMethods>;
export const terminalsEvents = [] as const;
