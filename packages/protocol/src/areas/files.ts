import type { AccessOf } from "../method.ts";

export const filesMethods = {};
export const filesAccess = {} as const satisfies AccessOf<typeof filesMethods>;
export const filesEvents = [] as const;
