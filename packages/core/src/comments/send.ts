import type { ParsedParams, Result } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import type { EventOf } from "../conversation/store.ts";
import type { Caller, Handler, Services } from "../server/services.ts";
import { newId } from "../storage/ids.ts";
import { lineComments } from "./line-comments.ts";

type Message = Omit<ParsedParams<"conversations.send">, "comments">;
/** What goes along with a message. `eventId` is the id that the message will have. */
export type Along = { eventId?: string; notices: EventOf<"notice">["body"][] };
type Send = (message: Message, caller: Caller, services: Services, along: Along) => Promise<Result<"conversations.send">>;

const without = "Please act on my comments.";

/** Sends a message with the comments it names. Those that were sent already, or that another request is sending now, stay out of it. */
export const withComments = (send: Send): Handler<"conversations.send">["run"] => async ({ comments: named, ...message }, caller, services) => {
  if (!named?.length) return send(message, caller, services, { notices: [] });
  const { space } = caller;
  const comments = lineComments(services);
  // Before the first wait, so that of two requests only one gets them.
  const { ids, release } = comments.claim(space, message.id, named);
  try {
    const empty = !message.text.trim();
    if (!ids.length && empty) throw new UserError("conflict", "These comments were sent already.");
    const notice = await comments.notice(space, message.id, ids);
    if (!notice) return await send(message, caller, services, { notices: [] });
    const eventId = newId();
    comments.goWith(space, message.id, ids, eventId, notice);
    return await send(empty ? { ...message, text: without } : message, caller, services, { eventId, notices: [notice] });
  } finally { release(); }
};
