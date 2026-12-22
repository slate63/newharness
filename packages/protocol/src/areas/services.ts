import type { AccessOf } from "../method.ts";

export const servicesMethods = {};
export const servicesAccess = {} as const satisfies AccessOf<typeof servicesMethods>;
export const servicesEvents = [] as const;
