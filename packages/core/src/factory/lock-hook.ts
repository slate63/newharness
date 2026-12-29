import { posix } from "node:path";
import type { EngineHooks } from "../conversation/engine.ts";
import type { Services } from "../server/services.ts";
import { snapshotsOf } from "../snapshots/service.ts";
import { inside } from "../workfiles/workfiles.ts";
import { isLocked, isTest, nameProblem } from "./patterns.ts";
import type { FactoryStore, StoredOrder } from "./store.ts";

type Call = { name: string; args: unknown };

/** The files that a call would change, as the tools will find them: from the top of the workspace, or with a `/` in front when they lie elsewhere. Undefined for any other tool. */
function changedBy({ name, args }: Call): string[] | undefined {
  if (name !== "edit" && name !== "write") return undefined;
  // The engine has checked their form.
  const { path, move_to } = args as { path: string; move_to?: string };
  return [path, ...(move_to === undefined ? [] : [move_to])].map((each) => inside(posix.resolve("/workspace", each.replace(/^~(?=\/|$)/, "/workspace"))));
}

/** What the model is told when a call would change a file that has to stay as it is now, or undefined. `isAtBase`: whether the order began with something under this path. */
export function refusalAt({ state, settings, released, test }: StoredOrder, call: Call, isAtBase: (path: string) => boolean): string | undefined {
  const paths = changedBy(call);
  if (!paths) return undefined;
  if (state === "reproduce") {
    if (settings && paths.every((path) => isTest(settings, path) && !isAtBase(path))) return paths.map((path) => nameProblem(settings, path)).find((problem) => problem !== undefined);
    return `In this step you may only write one new test file${settings ? `, such as ${settings.testFiles[0]}` : ""}. Nothing else may change.`;
  }
  if (state !== "repair") return undefined;
  const path = paths.find((each) => !settings || isLocked(settings, released, each) || each.toLowerCase() === test?.toLowerCase());
  return path === undefined ? undefined : `${path} is locked for this work. Repair the code instead. If the repair cannot be made without it, end your answer with the line: NEEDS LOCKED FILE: ${path}`;
}

/**
 * Asked before every call of every conversation, so whatever is no change to a file of a work order is let through first. A helper works in the
 * workspace of its conversation, and is held to the same. What a command changes is not seen here.
 */
export const lockHook = (services: Services, kept: FactoryStore): EngineHooks["beforeTool"] => async (space, { workspaceId }, call) => {
  if (workspaceId === null) return {};
  const paths = changedBy(call), order = paths && kept.at(space, workspaceId);
  if (!paths || !order) return {};
  const atBase = new Set<string>();
  if (order.state === "reproduce") for (const path of paths) {
    try {
      const states = snapshotsOf(services).of(space).of(workspaceId, services.workspaceManager.folder(space, workspaceId));
      if (order.held === null || await states.hasLike(order.held, path)) atBase.add(path);
    } catch (error) {
      // Nobody knows, so it counts as there.
      atBase.add(path);
      services.config.log(`Factory, what work order ${order.id} began with: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const text = refusalAt(order, call, (path) => atBase.has(path));
  return text === undefined ? {} : { refuse: { text, outside: false } };
};
