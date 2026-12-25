import type { CommandStatus } from "@newharness/protocol";
import type { StoredConversation } from "../../conversation/store.ts";
import { devicesOf } from "../../devices/devices.ts";
import { notFound, UserError } from "../../errors.ts";
import { rootOf } from "../../online/root.ts";
import { inUse } from "../../server/session-place.ts";
import type { Caller, Services } from "../../server/services.ts";
import type { UserSpace } from "../../users/space.ts";
import { isElsewhere, placeOf } from "./engine.ts";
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
    if (kind === "held") throw new UserError("refused", "The files of this workspace lie on a computer of yours, so its commands run there too.");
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

/** "Run here" on the card of a command that waits for a computer. Its workspace is the person's, and what is asked for this is what choosing asks for. */
export function runHere(s: Services, caller: Caller, conversationId: string, deviceId: string): void {
  const { space } = caller;
  needBrowser(caller);
  const { workspaceId } = space.conversation(conversationId);
  // Chosen anew meanwhile, and then the command goes on by itself.
  if (workspaceId === null || s.workspaceManager.commandsOn(space, workspaceId) !== deviceId) return;
  if (enginesOf(s).here(space, { kind: "agent", workspaceId }).engine === "none") throw new UserError("unavailable", "Commands cannot run on this server.");
  // Work that waits for this computer itself is not disturbed by the move.
  const waits = (id: string) => s.engine.pendingOf(rootOf(space, id)).some((request) => request.kind === "device" && request.device.id === deviceId);
  const reason = inUse(s, space, workspaceId, undefined, waits);
  if (reason) throw new UserError("conflict", reason);
  s.workspaceManager.commandsBack(space, workspaceId);
  leftPlace(s, space, workspaceId, deviceId);
}

/** Where commands run now, in a sentence for a conversation. */
function inWords({ engine, device, reason }: CommandStatus): string {
  if (engine === "none") return `Commands cannot run now.${reason ? ` ${reason}` : ""}`;
  return `Commands now run ${engine === "runner" ? `on ${device?.name ?? "another computer"}` : device ? `on ${device.name}` : engine === "sandbox" ? "in the command sandbox" : "in the built-in shell"}.`;
}
/**
 * What a conversation is told before its next turn when its commands run somewhere else than it was last told. That follows from the history the model
 * reads alone, so it holds after a restart and on another branch too.
 */
export function placeNews(s: Services, space: UserSpace, conversation: StoredConversation): { label: string; text: string; place: string } | undefined {
  if (conversation.kind !== "agent" || conversation.workspaceId === null) return undefined;
  const store = space.storeFor(conversation.id);
  const path = store.path(conversation.id);
  const prefix = path.findLast((event) => event.kind === "prefix");
  if (prefix?.kind !== "prefix") return undefined;
  const body = store.prefix(prefix.id);
  const first = body.since ?? prefix.id;
  const last = path.slice(path.findIndex((event) => event.id === first) + 1).findLast((event) => event.kind === "notice" && event.body.place !== undefined);
  const told = last?.kind === "notice" ? last.body.place : body.since === undefined ? body.commandsFrom : store.prefix(first).commandsFrom;
  const status = enginesOf(s).status(space, conversation);
  const place = placeOf(status);
  if (told === place) return undefined;
  if (!isElsewhere(place) && !isElsewhere(told)) {
    // Nothing is known of an older conversation, one without the tool has nothing to learn, and a command says itself that nothing runs.
    if (told === undefined || place === "none" || (prefix.body.protocol !== "shell" && !body.tools.some((tool) => tool.function.name === "run"))) return undefined;
  }
  return { label: "commands", text: inWords(status), place };
}

/** Brings workspaces back to this server whose computer cannot be used any more. `isGone` says of a chosen one whether this person cannot. */
export function bringBack(s: Services, space: UserSpace, isGone: (deviceId: string) => boolean): void {
  for (const { id, deviceId } of s.workspaceManager.onComputers(space)) {
    if (!isGone(deviceId)) continue;
    s.workspaceManager.commandsBack(space, id);
    copiesOf(s).forget(space, id);
  }
}
