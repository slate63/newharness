import type { AccessOf } from "../method.ts";

export const researchMethods = {};
export const researchAccess = {} as const satisfies AccessOf<typeof researchMethods>;
export const researchEvents = [] as const;
