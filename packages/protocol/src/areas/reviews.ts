import type { AccessOf } from "../method.ts";

export const reviewsMethods = {};
export const reviewsAccess = {} as const satisfies AccessOf<typeof reviewsMethods>;
export const reviewsEvents = [] as const;
