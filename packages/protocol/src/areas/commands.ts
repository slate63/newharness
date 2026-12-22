import type { AccessOf } from "../method.ts";

export const commandsMethods = {};
export const commandsAccess = {} as const satisfies AccessOf<typeof commandsMethods>;
export const commandsEvents = [] as const;
