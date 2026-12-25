import type { CommandStatus } from "@newharness/protocol";
import type { StoredConversation } from "../../conversation/store.ts";
import type { Services } from "../../server/services.ts";
import type { UserSpace, UserSpaces } from "../../users/space.ts";
import { cannotRun, type CommandEngine, type CommandsOf, type EnginePlace, type EngineSource } from "./engine.ts";

/** Asked in this order, for whatever lies on the server. */
const order = ["runner", "sandbox", "built-in"] as const;
const nowhere: CommandStatus = { engine: "none", reason: "", background: false, network: false, device: null };

type Name = "held" | (typeof order)[number];

/** The places where commands can run, and which one each conversation has. The first that can, does. */
export class Engines {
  readonly #sources = new Map<Name, EngineSource>();

  set(name: Name, source: EngineSource): void { this.#sources.set(name, source); }

  #find(space: UserSpace | null, of: CommandsOf, names: readonly (typeof order)[number][] = order): { status: CommandStatus; source?: EngineSource } {
    // A folder on a person's computer has that computer or nothing. What it says is final, whatever could run here.
    const held = this.#sources.get("held");
    const there = held?.status(space, of);
    if (held && there) return { status: there, ...(there.engine === "none" ? {} : { source: held }) };
    let reason = "";
    for (const name of names) {
      const source = this.#sources.get(name);
      const status = source?.status(space, of);
      if (source && status && status.engine !== "none") return { status, source };
      // The last one asked is the one that would have had to do.
      reason = status?.reason || reason;
    }
    return { status: { ...nowhere, reason } };
  }
  status(space: UserSpace | null, of: CommandsOf): CommandStatus { return this.#find(space, of).status; }
  /** Where this server itself would run them, whatever computer was chosen. Of a folder on a person's computer it runs none. */
  here(space: UserSpace, of: CommandsOf): CommandStatus { return this.#find(space, of, order.filter((name) => name !== "runner")).status; }
  /** Without a conversation it is for the workspace that `place` names. */
  open(space: UserSpace, conversation: StoredConversation | null, place: EnginePlace): CommandEngine {
    const { status, source } = this.#find(space, conversation ?? { kind: "agent", workspaceId: place.workspaceId });
    if (!source) throw cannotRun(status);
    return source.open(place);
  }
}

const made = new WeakMap<UserSpaces, Engines>();
/** Those of this server. Several can run in one process. */
export function enginesOf({ spaces }: Pick<Services, "spaces">): Engines {
  let engines = made.get(spaces);
  if (!engines) made.set(spaces, (engines = new Engines()));
  return engines;
}
