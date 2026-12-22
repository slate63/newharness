import type { Conversation } from "@newharness/protocol";
import { offersWeb } from "../conversation/prefix.ts";
import type { EventOf } from "../conversation/store.ts";
import { UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import { rootOf } from "./root.ts";
import { webOf } from "./web.ts";

/**
 * Whether the person has the web switched on in a conversation. For a helper the conversation it works for decides, so this is asked at each call.
 * Whether the administrator allows the web is another question, which `Web.ready` answers.
 */
export const webOn = (space: UserSpace, conversationId: string): boolean => space.conversation(rootOf(space, conversationId)).web === "on";

/** What is kept in a conversation for a choice of the person's. Nobody can turn on what the administrator does not allow. */
export function webChosen(s: Pick<Services, "spaces">, wanted: boolean | undefined): Pick<Conversation, "web"> {
  if (wanted && !webOf(s).ready("pages")) throw new UserError("refused", "The administrator has not switched the web on.");
  return wanted === undefined ? {} : { web: wanted ? "on" : "off" };
}
/** What a new conversation begins with. Where nobody chose, the person's setting for new chats counts, but never for one that leaves no trace. */
export function webAtFirst(s: Pick<Services, "spaces">, space: UserSpace, incognito: boolean, wanted?: boolean): Pick<Conversation, "web"> {
  if (wanted !== undefined || incognito || !space.settings().web.inNewChats) return webChosen(s, wanted);
  return webOf(s).ready("pages") ? { web: "on" } : {};
}

const notices = {
  off: { label: "web-off", text: "The user has switched the web off here." },
  on: { label: "web-on", text: "The user has switched the web on again." },
};
/**
 * What the model has to be told of the switch, if anything: that the web is off when its beginning says how to use it or the last it heard is that it
 * is on, and that it is on when the last it heard is that it is off. It goes by the branch, so it can be asked at any time and says nothing twice.
 */
export function webNotice(space: UserSpace, conversationId: string): EventOf<"notice">["body"] | undefined {
  const store = space.storeFor(conversationId);
  const path = store.path(conversationId);
  const last = path.findLast((event) => event.kind === "notice" && Object.values(notices).some(({ label }) => label === event.body.label));
  const told = last?.kind === "notice" ? last.body.label : undefined;
  if (webOn(space, conversationId)) return told === notices.off.label ? notices.on : undefined;
  if (told) return told === notices.on.label ? notices.off : undefined;
  const prefix = path.findLast((event) => event.kind === "prefix");
  return prefix && offersWeb(store.prefix(prefix.id).tools) ? notices.off : undefined;
}
