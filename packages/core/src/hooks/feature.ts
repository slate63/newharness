import type { FeatureModule } from "../feature.ts";
import type { Handlers, Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import { enginesOf } from "../workspace/engines/engines.ts";
import { needReachable } from "./address.ts";
import { noPlace } from "./command.ts";
import { HookRunner, holdsHookText, readByChecks } from "./run.ts";
import { type HeldHook, hookHosts, HookStore, hooksOf, provideHooks } from "./store.ts";
import { tryHook } from "./try.ts";

/** Opens and closes the hosts that hooks reach, and tells the person's pages. */
export async function hooksChanged(s: Services, space: UserSpace): Promise<void> {
  await s.network.apply();
  s.bus.toUser(space.id, { type: "hooks.changed" });
}
/** A command says at once when there is no place for it. */
function shown(s: Services, space: UserSpace, hook: HeldHook, workspaceId: string | null = hook.source === "workspace" ? hook.placeId : null): Omit<HeldHook, "shape"> {
  const { shape: _shape, ...rest } = hook;
  if (hook.action.kind !== "command" || hook.state === "unusable" || enginesOf(s).status(space, { kind: "agent", workspaceId }).engine !== "none") return rest;
  return { ...rest, state: "unusable", why: noPlace };
}

const handlers: Handlers = {
  "hooks.list": { run: (place, { space }, s) => hooksOf(s).list(space, place).map((hook) => shown(s, space, hook, place.workspaceId ?? null)) },
  "hooks.read": { run: ({ id }, { space }, s) => hooksOf(s).read(space, id) },
  "hooks.save": {
    sensitive: ({ hook: { action } }) => action.kind === "command" || action.kind === "address",
    run: async (given, { space }, s) => {
      if (given.hook.action.kind === "address") await needReachable(s, space, given.hook.action.url);
      const hook = hooksOf(s).save(space, given);
      await hooksChanged(s, space);
      return shown(s, space, hook);
    },
  },
  "hooks.update": { run: async ({ id, enabled }, { space }, s) => { const hook = hooksOf(s).update(space, id, enabled); await hooksChanged(s, space); return shown(s, space, hook); } },
  "hooks.agree": {
    sensitive: true,
    run: async ({ id, hash }, { space }, s) => {
      const { action } = hooksOf(s).get(space, id);
      if (action.kind === "address") await needReachable(s, space, action.url);
      const hook = hooksOf(s).agree(space, id, hash);
      await hooksChanged(s, space);
      return shown(s, space, hook);
    },
  },
  "hooks.delete": { run: async ({ id }, { space }, s) => { hooksOf(s).delete(space, id); await hooksChanged(s, space); return {}; } },
  "hooks.try": { run: ({ id, workspaceId }, { space }, s) => tryHook(s, space, id, workspaceId) },
};

export const hooksFeature: FeatureModule = {
  name: "hooks",
  create: (services) => {
    provideHooks(services, new HookStore(services));
    const closing = new AbortController();
    const runner = new HookRunner(services, closing.signal);
    services.engine.onForget.push((_space, id) => runner.forget(id));
    return {
      handlers,
      hosts: [{ purpose: "hook", list: () => hookHosts(services) }],
      hooks: {
        atMessage: (...given) => runner.atMessage(...given), beforeTool: (...given) => runner.beforeTool(...given),
        afterTool: (...given) => runner.afterTool(...given), atEnd: (...given) => runner.atEnd(...given),
        waiting: (space, id, pending) => { runner.waiting(space, id, pending); return false; },
      },
      outsideText: holdsHookText,
      privateText: readByChecks,
      close: () => { closing.abort(); },
    };
  },
};
