import { devicesOf } from "../../devices/devices.ts";
import { notFound, UserError } from "../../errors.ts";
import { inUse } from "../../server/session-place.ts";
import type { Caller, Services } from "../../server/services.ts";
import type { UserSpace } from "../../users/space.ts";
import { enginesOf } from "./engines.ts";
import { copiesOf } from "./runner-copy.ts";

function needQuiet(s: Services, space: UserSpace, workspaceId: string): void {
  const reason = inUse(s, space, workspaceId);
  if (reason) throw new UserError("conflict", reason);
}
/** Only a person in a browser chooses on which computer things run or are deleted. */
function needBrowser({ by }: Caller): void { if (by.kind !== "session") throw new UserError("refused", "Only you can do this, in a browser where you are signed in."); }

/** Whether the commands of a workspace may run on this computer from now on. Null: on this server. Gives false when it is so already. */
export function mayMove(s: Services, caller: Caller, workspaceId: string, deviceId: string | null): boolean {
  const { space } = caller;
  needBrowser(caller);
  const kind = s.workspaceManager.kind(space, workspaceId);
  if (s.workspaceManager.commandsOn(space, workspaceId) === deviceId) return false;
  if (deviceId !== null) {
    if (kind === "offered") throw new UserError("refused", "The files of this workspace lie in a folder of the server's machine, so its commands run there too.");
    const device = devicesOf(s).usable(space.id, deviceId);
    if (!device) throw notFound("computer");
    if (!device.abilities.includes("commands")) throw new UserError("refused", `${device.name} does not run commands.`);
  }
  needQuiet(s, space, workspaceId);
  return true;
}
/** Before it: terminals there in which nothing runs stand in nobody's way, and what was written in them last comes back first. */
export async function endTerminalsThere(s: Services, space: UserSpace, workspaceId: string): Promise<void> {
  await copiesOf(s).endTerminals(workspaceId);
  // That takes a moment, and something can have been started meanwhile.
  needQuiet(s, space, workspaceId);
}
/** After another place was chosen: the copy at the old one goes, at once or when that computer is back. */
export function leftPlace(s: Services, space: UserSpace, workspaceId: string, deviceId: string | null): void {
  if (deviceId === null) return;
  copiesOf(s).forget(space, workspaceId);
  void devicesOf(s).clearCopies(deviceId, workspaceId, "all").catch((error: unknown) => { s.config.log(`The old copy of a workspace: ${String(error)}`); });
}
/** Deletes the copy on the computer that is chosen now. */
export async function clearCopy(s: Services, caller: Caller, workspaceId: string): Promise<void> {
  const { space } = caller;
  needBrowser(caller);
  // Fails for one that is not this person's.
  s.workspaceManager.kind(space, workspaceId);
  const deviceId = s.workspaceManager.commandsOn(space, workspaceId);
  if (deviceId === null) return;
  needQuiet(s, space, workspaceId);
  await endTerminalsThere(s, space, workspaceId);
  copiesOf(s).forget(space, workspaceId);
  await devicesOf(s).clearCopies(deviceId, workspaceId, "all");
}

/** Where the commands of a workspace run now, in a sentence for its conversations. */
export function placeInWords(s: Services, space: UserSpace, workspaceId: string): string {
  const { engine, device, reason } = enginesOf(s).status(space, { kind: "agent", workspaceId });
  if (engine === "none") return `Commands cannot run now.${reason ? ` ${reason}` : ""}`;
  return `Commands now run ${engine === "runner" ? `on ${device?.name ?? "another computer"}` : engine === "sandbox" ? "in the command sandbox" : "in the built-in shell"}.`;
}

/** Brings workspaces back to this server whose computer cannot be used any more, and tells their conversations. */
export class ComingBack {
  readonly #s: Services;
  /** What conversations are told that were at work, by their id. Between a call of the model and its result nothing may stand. */
  readonly #waiting = new Map<string, string>();
  constructor(s: Services) { this.#s = s; }

  /** `isGone` says of a chosen computer whether this person cannot use it any more. */
  look(space: UserSpace, isGone: (deviceId: string) => boolean): void {
    const { workspaceManager: manager, engine } = this.#s;
    for (const { id, deviceId } of manager.onComputers(space)) {
      if (!isGone(deviceId)) continue;
      manager.commandsBack(space, id);
      copiesOf(this.#s).forget(space, id);
      const text = placeInWords(this.#s, space, id);
      for (const conversation of [...space.conversations.all(), ...space.incognitoConversations()]) {
        if (conversation.workspaceId !== id || conversation.kind !== "agent") continue;
        if (engine.isRunning(conversation.id)) this.#waiting.set(conversation.id, text);
        else if (!conversation.parentId && space.storeFor(conversation.id).head(conversation.id)) engine.append(space, conversation.id, "notice", { label: "commands", text });
      }
    }
  }
  /** What a conversation is told before its next turn. */
  take(conversationId: string): string | undefined {
    const text = this.#waiting.get(conversationId);
    this.#waiting.delete(conversationId);
    return text;
  }
}
