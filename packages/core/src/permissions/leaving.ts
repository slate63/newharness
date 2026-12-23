import { visible } from "../built-in/words.ts";
import { holdsWebText } from "../conversation/web-text.ts";
import { rootOf } from "../online/root.ts";
import { webOn } from "../online/switch.ts";
import type { Services } from "../server/services.ts";
import { type Ask, notAllowed, switchedOff, type ToolContext } from "../tools/tool.ts";
import type { UserSpace } from "../users/space.ts";
import { privateSources } from "./private-material.ts";

/** What is about to happen. */
export type Leaving = { kind: "tool"; connectorId: string; connector: string; tool: string; full: string; /** Its server says that it changes nothing. */ readOnly: boolean; arguments: unknown; /** It asks each time as it is set, so no tick from before takes the reason off its card. */ asksAnyway?: boolean; /** Its server is one that the file of a workspace named, so another can take over its name. */ ofWorkspace?: boolean };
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
export function mayLeave(services: Services, space: UserSpace, conversationId: string, what: Leaving): LeaveAnswer {
  const tool = cardLine(what.tool), server = cardLine(what.connector), consents = what.asksAnyway ? [] : consentsOf(space, conversationId);
  const card = (reason: string, consent: string | null, remember: string): LeaveAnswer => ({
    ok: false, consent,
    ask: {
      kind: "permission", tool: "call_tool", title: `Let the assistant use ${tool} from ${server}?`, subject: visible(JSON.stringify(what.arguments, null, 2) ?? ""), subjectKind: "text",
      reason, rule: null, destructive: false, remember: consent && remember,
    },
  });
  // A page can have led the assistant to the call, and the call can carry away what the conversation holds.
  const forWeb = what.readOnly ? `web:tool:${what.ofWorkspace ? `${what.connectorId}:${what.tool}` : what.full}` : null;
  if (holdsWebText(space, conversationId) && !(forWeb && consents.includes(forWeb))) return card("The assistant has read web pages in this conversation, and one of them could have led it to this.", forWeb, `Also further calls of ${tool} in this conversation`);
  // What a server said itself it may hear again. It is told by its id, because another one can have the same name.
  const forPrivate = `leaving:mcp:${what.connectorId}`;
  const names = consents.includes(forPrivate) ? [] : [...new Set(privateSources(services, space, conversationId).filter((source) => source.connectorId !== what.connectorId).map((source) => cardLine(source.name)))];
  return names.length ? card(`This conversation holds private material: ${names.slice(0, 3).join(", ")}. The tool can send it to ${server}.`, forPrivate, `Do not ask again for ${server} in this conversation`) : { ok: true };
}

/** Puts the card, keeps what a tick on it stands for, and says how it went. */
export async function askToLeave(space: UserSpace, conversationId: string, answer: LeaveAnswer, context: Pick<ToolContext, "ask">): Promise<{ ok: true } | { ok: false; text: string; /** Nobody was there to answer. */ absent?: true }> {
  if (answer.ok) return { ok: true };
  if ("refuse" in answer) return { ok: false, text: answer.refuse };
  const said = await context.ask(answer.ask);
  if (said.kind !== "permission" || !said.allow) return { ok: false, text: notAllowed(said, "The user did not allow this."), ...(said.absent ? { absent: true } : {}) };
  // The card can have waited for days.
  if (answer.ask.tool === "web" && !webOn(space, conversationId)) return { ok: false, text: switchedOff.text };
  if (said.remember && answer.ask.remember && answer.consent) {
    const root = rootOf(space, conversationId);
    space.storeFor(root).update(root, { consents: [...new Set([...consentsOf(space, root), answer.consent])] });
  }
  return { ok: true };
}
