import type { AccessOf } from "../method.ts";

export const chatsMethods = {};
export const chatsAccess = {} as const satisfies AccessOf<typeof chatsMethods>;
export const chatsEvents = [] as const;
