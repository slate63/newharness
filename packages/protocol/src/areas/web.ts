import type { AccessOf } from "../method.ts";

export const webMethods = {};
export const webAccess = {} as const satisfies AccessOf<typeof webMethods>;
export const webEvents = [] as const;
