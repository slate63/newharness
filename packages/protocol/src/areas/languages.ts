import type { AccessOf } from "../method.ts";

export const languagesMethods = {};
export const languagesAccess = {} as const satisfies AccessOf<typeof languagesMethods>;
export const languagesEvents = [] as const;
