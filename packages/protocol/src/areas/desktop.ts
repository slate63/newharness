import type { AccessOf } from "../method.ts";

export const desktopMethods = {};
export const desktopAccess = {} as const satisfies AccessOf<typeof desktopMethods>;
export const desktopEvents = [] as const;
