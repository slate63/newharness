import { z } from "zod";
import type { Memories } from "../memory/memories.ts";
import { decide } from "../permissions/permissions.ts";
import type { UserSpaces } from "../users/space.ts";
import { defineTool, type ToolContext } from "./tool.ts";

/** Whether this turn has read anything the person did not write: files, results, skills from elsewhere. */
export type TurnIsTainted = (context: ToolContext) => boolean;

export const noteTool = (spaces: UserSpaces, memories: Memories, tainted: TurnIsTainted, proposed: (userId: string) => void) => defineTool({
  name: "note",
  description: "Propose something to remember. scope everywhere: a lasting fact or preference about the user, for all conversations. scope project: something about this project, for its notes. The user decides whether it is kept.",
  kinds: ["chat", "agent"],
  parameters: z.object({ text: z.string().min(1).max(500).describe("One short sentence"), scope: z.enum(["project", "everywhere"]).optional() }),
  run: async ({ text, scope = "everywhere" }, context) => {
    const space = spaces.get(context.userId);
    const { conversation } = context;
    const done = (message: string, ok = true) => ({ ok, text: message, summary: `note: ${text.slice(0, 80)}` });
    if (decide({ kind: "propose-memory" }, space.conversation(conversation.id).mode) === "block") return done("Plan mode is on, so nothing is noted.", false);
    if (conversation.incognito) return done("This is an incognito conversation, so nothing is remembered.", false);
    if (!memories.enabled(space, conversation.projectId, false)) return done("The user has turned memory off, so nothing is remembered.", false);
    if (scope === "project" && !conversation.projectId) return done("This conversation is not in a project. Use scope everywhere, or leave it.", false);
    if (space.storeFor(conversation.id).path(conversation.id).some((event) => event.kind === "user" && event.body.attachments.some((attachment) => attachment.private))) return done("This conversation holds a private attachment, so nothing from it is remembered.", false);
    const outcome = memories.propose(space, { scope, projectId: conversation.projectId, text, conversationId: conversation.id, untrusted: tainted(context), reason: "model" });
    proposed(context.userId);
    return done({ kept: "Noted.", waiting: "Proposed. The user will decide whether to keep it. Carry on.", known: "Already known.", secret: "Not kept: it looks like a password, key or account number." }[outcome], outcome !== "secret");
  },
});
