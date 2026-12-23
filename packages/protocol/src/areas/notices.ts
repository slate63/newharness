import { z } from "zod";
import { type AccessOf, done, id, method } from "../method.ts";

/** What a notification is about. */
export const NoticeKind = z.enum(["reply", "question", "approval", "job", "schedule", "research", "pull", "server"]);
export type NoticeKind = z.infer<typeof NoticeKind>;

export const noticesMethods = {
  /**
   * Whether someone is using this page now, and which conversation it shows. Held with the connection and never written down. In use means visible, with
   * the focus, and with a key, pointer, wheel or touch in the last three minutes. Turning to the page counts as one.
   */
  "presence.set": method(z.object({ looking: z.boolean(), conversationId: id.nullable() }), done),
};
/** Not with a key: a program must not be able to keep the person from being told. */
export const noticesAccess = { "presence.set": "browser" } as const satisfies AccessOf<typeof noticesMethods>;
export const noticesEvents = [
  /** Someone looked at the conversation or answered it, so nothing that was shown of it is news any more. */
  z.object({ type: z.literal("notification.gone"), conversationId: id }),
] as const;
