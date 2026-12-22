import { saveTicket } from "../host.ts";
import { attempt, call } from "../state/calls.ts";

export const exportConversation = (id: string, format: "markdown" | "json"): Promise<void | undefined> =>
  attempt(async () => saveTicket((await call("conversations.export", { id, format })).ticket));
