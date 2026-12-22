import type { AccessOf } from "../method.ts";

export const devicesMethods = {};
export const devicesAccess = {} as const satisfies AccessOf<typeof devicesMethods>;
export const devicesEvents = [] as const;
