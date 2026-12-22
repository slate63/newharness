import type { AccessOf } from "../method.ts";

export const workfilesMethods = {};
export const workfilesAccess = {} as const satisfies AccessOf<typeof workfilesMethods>;
export const workfilesEvents = [] as const;
