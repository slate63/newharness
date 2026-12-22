import type { AccessOf } from "../method.ts";

export const commentsMethods = {};
export const commentsAccess = {} as const satisfies AccessOf<typeof commentsMethods>;
export const commentsEvents = [] as const;
