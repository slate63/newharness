import { z } from "zod";
import type { AccessOf } from "../method.ts";

/** What is known of a picture without showing it, in pixels. `moving`: it has more than one frame. */
export const Picture = z.object({ mediaType: z.string(), width: z.number().int(), height: z.number().int(), moving: z.boolean() });
export type Picture = z.infer<typeof Picture>;

export const picturesMethods = {};
export const picturesAccess = {} as const satisfies AccessOf<typeof picturesMethods>;
export const picturesEvents = [] as const;
