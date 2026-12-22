import type { AccessOf } from "../method.ts";

export const previewsMethods = {};
export const previewsAccess = {} as const satisfies AccessOf<typeof previewsMethods>;
export const previewsEvents = [] as const;
