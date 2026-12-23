import { UserError } from "../errors.ts";
import { writableFiles } from "../helpers/kinds.ts";
import { mayWriteBelow } from "../helpers/scope.ts";
import type { Caller, Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import { isProtected } from "../workspace/files.ts";
import { inside, workFiles } from "./workfiles.ts";

export type Answers = { evenIfHelper?: boolean | undefined; evenIfActsLater?: boolean | undefined };

/** Whether a helper that works now may change this file, or something in this folder. */
function isHelpers(s: Services, space: UserSpace, workspaceId: string, path: string): boolean {
  return [...space.conversations.all(), ...space.incognitoConversations()]
    .some((conversation) => conversation.helper && conversation.workspaceId === workspaceId && s.engine.isRunning(conversation.id) && mayWriteBelow(writableFiles(conversation), path));
}
/** A program with a key may change files, but none that acts later: no person sees the question there. */
export function refuseKey({ by }: Caller): void { if (by.kind === "key") throw new UserError("refused", "An API key cannot do this. Sign in with a browser."); }

/** What the person has to be asked before these paths may change, if it is not answered yet. What is refused whatever they answer throws first. */
export async function openQuestion(s: Services, caller: Caller, workspaceId: string, paths: readonly string[], { evenIfHelper, evenIfActsLater }: Answers): Promise<"acts-later" | "helper" | undefined> {
  if (evenIfActsLater) refuseKey(caller);
  await workFiles(s).check(caller.space, workspaceId, ...paths);
  // These names count only at the top of a workspace, so a folder that holds one is one itself.
  if (!evenIfActsLater && paths.some((path) => isProtected(inside(path)))) return "acts-later";
  if (!evenIfHelper && paths.some((path) => isHelpers(s, caller.space, workspaceId, inside(path)))) return "helper";
  return undefined;
}
