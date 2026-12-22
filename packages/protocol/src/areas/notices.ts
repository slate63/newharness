import type { AccessOf } from "../method.ts";

export const noticesMethods = {};
export const noticesAccess = {} as const satisfies AccessOf<typeof noticesMethods>;
export const noticesEvents = [] as const;
