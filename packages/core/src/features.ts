import type { EngineHooks } from "./conversation/engine.ts";
import type { StoredConversation } from "./conversation/store.ts";
import type { Feature, FeatureHooks, FeatureModule, OfferedFind, ReadAddress, Upgrade, UploadRoute } from "./feature.ts";
import type { Route } from "./server/http.ts";
import type { Handlers, Services } from "./server/services.ts";
import type { FindSource } from "./tools/find.ts";
import type { UserSpace } from "./users/space.ts";
import { addressFeature } from "./address/feature.ts";
import { agreementsFeature } from "./agreements/feature.ts";
import { archiveFeature } from "./archive/feature.ts";
import { browseFeature } from "./browse/feature.ts";
import { skillSourcesFeature } from "./skill-sources/feature.ts";
import { chatsFeature } from "./chats/feature.ts";
import { commentsFeature } from "./comments/feature.ts";
import { connectorsFeature } from "./connectors/feature.ts";
import { devicesFeature } from "./devices/feature.ts";
import { factoryFeature } from "./factory/feature.ts";
import { filesFeature } from "./files/feature.ts";
import { foldersFeature } from "./folders/feature.ts";
import { gitHostsFeature } from "./git-hosts/feature.ts";
import { helpersFeature } from "./helpers/feature.ts";
import { hooksFeature } from "./hooks/feature.ts";
import { itemsFeature } from "./items/feature.ts";
import { marketFeature } from "./market/feature.ts";
import { memoryFeature } from "./memory/feature.ts";
import { noticesFeature } from "./notices/feature.ts";
import { offersFeature } from "./offers/feature.ts";
import { onlineFeature } from "./online/feature.ts";
import { personalFeature } from "./personal/feature.ts";
import { picturesFeature } from "./pictures/feature.ts";
import { pluginsFeature } from "./plugins/feature.ts";
import { previewFeature } from "./preview/feature.ts";
import { pullsFeature } from "./pulls/feature.ts";
import { researchFeature } from "./research/feature.ts";
import { reviewFeature } from "./review/feature.ts";
import { sharesFeature } from "./shares/feature.ts";
import { snapshotsFeature } from "./snapshots/feature.ts";
import { startsFeature } from "./starts/feature.ts";
import { terminalsFeature } from "./terminals/feature.ts";
import { voiceFeature } from "./voice/feature.ts";
import { workfilesFeature } from "./workfiles/feature.ts";
import { copiesFeature } from "./workspace/copies-feature.ts";
import { enginesFeature } from "./workspace/engines/feature.ts";
import { gitFeature } from "./workspace/git/feature.ts";

/** Everything that adds itself to the core. Their parts come after the core's own, in this order. */
export const featureModules: readonly FeatureModule[] = [
  noticesFeature, filesFeature, picturesFeature, archiveFeature, agreementsFeature,
  chatsFeature, memoryFeature,
  onlineFeature, researchFeature,
  connectorsFeature, personalFeature,
  enginesFeature, gitFeature, snapshotsFeature, devicesFeature,
  itemsFeature, sharesFeature,
  addressFeature, voiceFeature,
  workfilesFeature, commentsFeature, terminalsFeature, previewFeature, gitHostsFeature, pullsFeature, reviewFeature,
  helpersFeature, hooksFeature, pluginsFeature, startsFeature, offersFeature, copiesFeature,
  foldersFeature, browseFeature, skillSourcesFeature, marketFeature, factoryFeature,
];

type Offer = { offered?: OfferedFind["offered"] };
/** What of a kind is on offer in one conversation, and what is not. */
type Split<T> = { on: T[]; off: T[] };
type SplitFor<T> = (space: UserSpace, conversation: StoredConversation) => Split<T>;

/** All features as one. */
export type Features = {
  handlers: Handlers; routes: Route[]; upgrades: Upgrade[]; uploads: UploadRoute[];
  finds: SplitFor<FindSource>; reads: SplitFor<ReadAddress>;
  hooks: Required<FeatureHooks>;
  outsideText: Services["outsideText"]; privateText: Services["privateText"];
  /** Starts each one, and then does its upkeep for the first time. Nothing waits for it. */
  start: () => void; upkeep: () => void; close: () => Promise<void>;
};

/** Builds every feature. `own` is what the core has itself. One that cannot be built, or that offers what is there already, stops the start: half a feature is worse than none. */
export function buildFeatures(modules: readonly FeatureModule[], services: Services, own: { handlers: Handlers; finds: readonly FindSource[] }): Features {
  const { config, network, removers } = services;
  const tell = (name: string, part: string, error: unknown) => config.log(`Feature "${name}", ${part}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  const built = modules.map(({ name, create }): { name: string; feature: Feature } => {
    try { return { name, feature: create(services) }; } catch (error) { tell(name, "not built", error); throw error; }
  });

  const refuseTwice = (what: string, ofCore: readonly string[], ofFeature: (feature: Feature) => string[]) => {
    const owners = new Map(ofCore.map((key) => [key, "The app itself"]));
    for (const { name, feature } of built) {
      for (const key of ofFeature(feature)) {
        const before = owners.get(key);
        if (before) {
          const problem = `${before} and the feature "${name}" both have ${what} ${key}.`;
          config.log(problem);
          throw new Error(problem);
        }
        owners.set(key, `The feature "${name}"`);
      }
    }
  };
  refuseTwice("the method", Object.keys(own.handlers), (feature) => Object.keys(feature.handlers ?? {}));
  refuseTwice("the kind of find", own.finds.map((source) => source.kind), (feature) => (feature.finds ?? []).map((source) => source.kind));

  // Whoever answers for a person decides what is done without one, so there is one place for it.
  for (const { name, feature } of built) {
    if (!feature.hooks?.unattended || name === "starts") continue;
    const problem = `The features "starts" and "${name}" both answer for a person who is not there. Only "starts" may.`;
    config.log(problem);
    throw new Error(problem);
  }

  /** What one feature does, so that its failure is logged and stays its own. The first step runs at once. */
  const attempt = async <T>(name: string, part: string, work: () => T | Promise<T>): Promise<T | undefined> => {
    try { return await work(); } catch (error) { tell(name, part, error); return undefined; }
  };
  const attemptNow = <T>(name: string, part: string, work: () => T, otherwise: T): T => {
    try { return work(); } catch (error) { tell(name, part, error); return otherwise; }
  };
  const inTurn = async (part: string, call: (hooks: FeatureHooks) => Promise<void> | undefined): Promise<void> => {
    for (const { name, feature } of built) if (feature.hooks) await attempt(name, part, () => call(feature.hooks as FeatureHooks));
  };
  const lists = async <T>(part: string, call: (hooks: FeatureHooks) => Promise<T[]> | undefined): Promise<T[]> => {
    const all: T[] = [];
    for (const { name, feature } of built) if (feature.hooks) all.push(...((await attempt(name, part, () => call(feature.hooks as FeatureHooks))) ?? []));
    return all;
  };
  const all = <T>(parts: (feature: Feature) => T[] | undefined): { name: string; part: T }[] => built.flatMap(({ name, feature }) => (parts(feature) ?? []).map((part) => ({ name, part })));

  const split = <T extends Offer>(parts: { name: string; part: T }[]): SplitFor<T> => (space, conversation) => {
    const { on = [], off = [] } = Object.groupBy(parts, ({ name, part }) => (attemptNow(name, "offered", () => part.offered?.(space, conversation) ?? true, false) ? "on" : "off"));
    return { on: on.map(({ part }) => part), off: off.map(({ part }) => part) };
  };
  const offeredFinds = split(all((feature) => feature.finds));

  for (const { name, part: { purpose, list, private: own } } of all((feature) => feature.hosts)) {
    network.addSource(purpose, () => attemptNow(name, "hosts", list, []), () => attemptNow(name, "private hosts", () => own?.() ?? [], []));
  }
  for (const { feature } of built) if (feature.remove) removers.push((userId) => feature.remove?.(userId));

  const upkeep = (name: string, feature: Feature) => attempt(name, "upkeep", () => feature.upkeep?.());
  return {
    handlers: Object.assign({}, ...built.map(({ feature }) => feature.handlers)) as Handlers,
    routes: all((feature) => feature.routes).map(({ part }) => part),
    upgrades: all((feature) => feature.upgrades).map(({ name, part }): Upgrade => (request, socket, head) => {
      // It may have answered in part already, so nobody else gets the connection.
      try { return part(request, socket, head); } catch (error) { tell(name, "connection", error); socket.destroy(); return true; }
    }),
    uploads: all((feature) => feature.uploads).map(({ part }) => part),
    finds: (space, conversation) => { const { on, off } = offeredFinds(space, conversation); return { on: [...own.finds, ...on], off }; },
    reads: split(all((feature) => feature.reads)),
    hooks: {
      prefixParts: (...given) => lists("prefixParts", (hooks) => hooks.prefixParts?.(...given)),
      background: (...given) => lists("background", (hooks) => hooks.background?.(...given)),
      afterTools: (...given) => lists("afterTools", (hooks) => hooks.afterTools?.(...given)),
      describeReply: (...given) => Object.assign({}, ...built.map(({ name, feature }) => attemptNow(name, "describeReply", () => feature.hooks?.describeReply?.(...given) ?? {}, {}))) as ReturnType<EngineHooks["describeReply"]>,
      beforeTurn: (...given) => inTurn("beforeTurn", (hooks) => hooks.beforeTurn?.(...given)),
      atTurn: (...given) => inTurn("atTurn", (hooks) => hooks.atTurn?.(...given)),
      recorded: (...given) => { for (const { name, feature } of built) void attempt(name, "recorded", () => feature.hooks?.recorded?.(...given)); },
      waiting: (...given) => { for (const { name, feature } of built) void attempt(name, "waiting", () => feature.hooks?.waiting?.(...given)); return false; },
      // One that fails has not answered, so the person is asked.
      unattended: (...given) => built.reduce<ReturnType<EngineHooks["unattended"]>>((said, { name, feature }) => said ?? attemptNow(name, "unattended", () => feature.hooks?.unattended?.(...given), undefined), undefined),
      atMessage: (...given) => inTurn("atMessage", (hooks) => hooks.atMessage?.(...given)),
      beforeTool: async (...given) => {
        for (const { name, feature } of built) {
          if (!feature.hooks?.beforeTool) continue;
          const said = await attempt(name, "beforeTool", () => feature.hooks?.beforeTool?.(...given));
          if (!said) return { refuse: { text: "Something that is asked before each call failed inside the server, so this was not done. Tell the user.", outside: false } };
          if (said.refuse) return said;
        }
        return {};
      },
      afterTool: async (...given) => ({ add: await lists("afterTool", async (hooks) => (await hooks.afterTool?.(...given))?.add ?? []) }),
      atEnd: async (...given) => {
        for (const { name, feature } of built) {
          const said = await attempt(name, "atEnd", () => feature.hooks?.atEnd?.(...given));
          if (said?.goOn) return said;
        }
        return {};
      },
      settled: (...given) => { for (const { name, feature } of built) void attempt(name, "settled", () => feature.hooks?.settled?.(...given)); },
    },
    outsideText: (space, id) => built.some(({ name, feature }) => attemptNow(name, "outsideText", () => feature.outsideText?.(space, id) ?? false, true)),
    privateText: (space, id) => built.flatMap(({ name, feature }) => attemptNow(name, "privateText", () => feature.privateText?.(space, id) ?? [], [`something of "${name}"`])),
    start: () => { for (const { name, feature } of built) void attempt(name, "start", () => feature.start?.()).then(() => upkeep(name, feature)); },
    upkeep: () => { for (const { name, feature } of built) void upkeep(name, feature); },
    close: async () => { for (const { name, feature } of built) await attempt(name, "close", () => feature.close?.()); },
  };
}
