import type { AccessOf } from "../method.ts";

export const pluginsMethods = {};
export const pluginsAccess = {} as const satisfies AccessOf<typeof pluginsMethods>;
export const pluginsEvents = [] as const;
