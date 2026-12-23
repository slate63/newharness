import { z } from "zod";
import { type AccessOf, id } from "../method.ts";

/** What is known of a picture without showing it, in pixels. `moving`: it has more than one frame. */
export const Picture = z.object({ mediaType: z.string(), width: z.number().int(), height: z.number().int(), moving: z.boolean() });
export type Picture = z.infer<typeof Picture>;
/** Beyond either, a browser would take too long or too much memory to draw a picture. */
export const pictureLimits = { bytes: 25_000_000, points: 50_000_000 } as const;

export const picturesMethods = {};
export const picturesAccess = {} as const satisfies AccessOf<typeof picturesMethods>;
export const picturesEvents = [
  /** To pages that opened the conversation: the model is to look at this file, and a browser has to make a smaller copy first, with at most `side` points on its longest side. */
  z.object({ type: z.literal("picture.wanted"), conversationId: id, fileId: id, side: z.number().int() }),
] as const;
