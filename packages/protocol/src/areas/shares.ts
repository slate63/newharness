import type { AccessOf } from "../method.ts";

export const sharesMethods = {};
export const sharesAccess = {} as const satisfies AccessOf<typeof sharesMethods>;
export const sharesEvents = [] as const;
