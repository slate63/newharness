import { visible } from "../built-in/words.ts";
import { holdsWebText } from "../conversation/web-text.ts";
import { rootOf } from "../online/root.ts";
import { webOn } from "../online/switch.ts";
import type { Services } from "../server/services.ts";
import { type Ask, switchedOff, type ToolContext } from "../tools/tool.ts";
import type { UserSpace } from "../users/space.ts";

/** What is about to happen. */
export type Leaving = { kind: "tool"; connectorId: string; connector: string; tool: string; full: string; /** Its server says that it changes nothing. */ readOnly: boolean; arguments: unknown };
export type PermissionAsk = Extract<Ask, { kind: "permission" }>;
/** `consent` is what a tick on the card keeps in the conversation. */
export type LeaveAnswer = { ok: true } | { ok: false; refuse: string } | { ok: false; ask: PermissionAsk; consent: string | null };

/** A name or title from outside for a card: on one line, with hidden characters shown, unable to end the quotation marks around it, and short. */
export function cardLine(text: string, longest = 100): string {
  const line = Array.from(visible(text.replace(/[\s\p{Zl}\p{Zp}]+/gu, " ").trim()).replace(/["“”„«»]/g, "'"));
  return line.length > longest ? `${line.slice(0, longest - 1).join("")}…` : line.join("");
}

/** What was agreed to by a tick, for the conversation and all its helpers. */
export const consentsOf = (space: UserSpace, conversationId: string): readonly string[] => space.conversation(rootOf(space, conversationId)).consents;

/** Asked before every tool of an MCP server runs, whatever the tool's setting is. The first rule that wants a card gives it. */
export function mayLeave(_services: Services, space: UserSpace, conversationId: string, what: Leaving): LeaveAnswer {
  // A page can have led the assistant to the call, and the call can carry away what the conversation holds.
  const consent = what.readOnly ? `web:tool:${what.full}` : null;
  if (!holdsWebText(space, conversationId) || (consent && consentsOf(space, conversationId).includes(consent))) return { ok: true };
  const tool = cardLine(what.tool);
  return {
    ok: false, consent,
    ask: {
      kind: "permission", tool: "call_tool", title: `Let the assistant use ${tool} from ${cardLine(what.connector)}?`, subject: visible(JSON.stringify(what.arguments, null, 2) ?? ""), subjectKind: "text",
      reason: "The assistant has read web pages in this conversation, and one of them could have led it to this.", rule: null, destructive: false,
      remember: consent && `Also further calls of ${tool} in this conversation`,
    },
  };
}

/** Puts the card, keeps what a tick on it stands for, and says how it went. */
export async function askToLeave(space: UserSpace, conversationId: string, answer: LeaveAnswer, context: Pick<ToolContext, "ask">): Promise<{ ok: true } | { ok: false; text: string }> {
  if (answer.ok) return { ok: true };
  if ("refuse" in answer) return { ok: false, text: answer.refuse };
  const said = await context.ask(answer.ask);
  if (said.kind !== "permission" || !said.allow) return { ok: false, text: `The user did not allow this.${said.kind === "permission" && said.feedback ? ` They said: ${said.feedback}` : ""}` };
  // The card can have waited for days.
  if (answer.ask.tool === "web" && !webOn(space, conversationId)) return { ok: false, text: switchedOff.text };
  if (said.remember && answer.ask.remember && answer.consent) {
    const root = rootOf(space, conversationId);
    space.storeFor(root).update(root, { consents: [...new Set([...consentsOf(space, root), answer.consent])] });
  }
  return { ok: true };
}
