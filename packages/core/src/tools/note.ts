import { z } from "zod";
import { holdsWebText } from "../conversation/web-text.ts";
import type { Memories } from "../memory/memories.ts";
import { rootOf } from "../online/root.ts";
import { decide } from "../permissions/permissions.ts";
import type { UserSpace, UserSpaces } from "../users/space.ts";
import { defineTool } from "./tool.ts";

const own = "Propose something to remember. scope everywhere: a lasting fact or preference about the user, for all conversations. scope project: something about this project, for its notes. The user decides whether it is kept.";
/** How many notes a helper may propose in one run. */
const mostInRun = 2;
const waiting = "Proposed. The user will decide whether to keep it. Carry on.";
const secret = "Not kept: it looks like a password, key or account number.";
const inHelper = "Propose something to remember for your own next runs, such as where things are or what to avoid. At most 2 in a run. The user decides whether it is kept. Leave scope out.";

export const noteTool = (spaces: UserSpaces, memories: Memories, tainted: (space: UserSpace, conversationId: string) => boolean, proposed: (userId: string) => void) => defineTool({
  name: "note",
  description: own,
  describe: ({ helper }) => (helper ? inHelper : own),
  kinds: ["chat", "agent"],
  parameters: z.object({ text: z.string().min(1).max(500).describe("One short sentence"), scope: z.enum(["project", "everywhere"]).optional() }),
  run: async ({ text, scope = "everywhere" }, context) => {
    const space = spaces.get(context.userId);
    const { conversation } = context;
    const done = (message: string, ok = true) => ({ ok, text: message, summary: `note: ${text.slice(0, 80)}` });
    if (decide({ kind: "propose-memory" }, space.conversation(conversation.id).mode) === "block") return done("Plan mode is on, so nothing is noted.", false);
    if (conversation.incognito) return done("This is an incognito conversation, so nothing is remembered.", false);
    if (!memories.enabled(space, conversation.projectId, false)) return done("The user has turned memory off, so nothing is remembered.", false);
    const helper = conversation.helper?.own;
    if (!helper && scope === "project" && !conversation.projectId) return done("This conversation is not in a project. Use scope everywhere, or leave it.", false);
    const holdsPrivate = (id: string) => space.storeFor(id).path(id).some((event) => event.kind === "user" && event.body.attachments.some((attachment) => attachment.private));
    // A helper's task was written by the conversation it works for.
    const root = rootOf(space, conversation.id);
    if (holdsPrivate(conversation.id) || (root !== conversation.id && holdsPrivate(root))) return done("This conversation holds a private attachment, so nothing from it is remembered.", false);
    if (helper) {
      const before = space.storeFor(conversation.id).path(conversation.id).filter((event) => event.kind === "tool" && (event.body.detail as { proposed?: boolean } | undefined)?.proposed).length;
      if (before >= mostInRun) return done(`You have proposed ${mostInRun} notes in this run already, and that is the most. Carry on without more.`, false);
      const from = holdsWebText(space, conversation.id) ? "web" : tainted(space, conversation.id) ? "outside" : "";
      // The card stands in the conversation that stays, because that of the helper is deleted.
      const outcome = memories.proposeNote(space, { helperId: helper.id, text, conversationId: root, from });
      if (outcome === "waiting") { proposed(context.userId); return { ...done(waiting), detail: { proposed: true } }; }
      return done({ known: "Already known.", secret, gone: "The user has deleted this helper, so nothing is noted." }[outcome], outcome === "known");
    }
    const outcome = memories.propose(space, { scope, projectId: conversation.projectId, text, conversationId: conversation.id, untrusted: tainted(space, conversation.id), reason: "model" });
    proposed(context.userId);
    return done({ kept: "Noted.", waiting, known: "Already known.", secret }[outcome], outcome !== "secret");
  },
});
