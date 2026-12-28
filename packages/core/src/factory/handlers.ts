import { UserError } from "../errors.ts";
import type { Handlers } from "../server/services.ts";
import { isBuilding } from "./states.ts";
import { type FactoryStore, sentLine, sentOrder } from "./store.ts";

const notReady = (): UserError => new UserError("unavailable", "This is not ready yet.");

export const factoryHandlers = (kept: FactoryStore): Handlers => ({
  "factory.lines": { run: (_p, { space }) => kept.lines(space).map(sentLine) },
  "factory.deleteLine": {
    run: ({ id }, { space }) => {
      if (kept.orders(space, id).some(isBuilding)) throw new UserError("conflict", "A work order of this line is being built. Turn it down first.");
      kept.deleteLine(space, id);
      return {};
    },
  },
  "factory.orders": {
    run: ({ lineId }, { space }) => {
      if (lineId !== undefined) kept.line(space, lineId);
      return kept.orders(space, lineId).map(sentOrder);
    },
  },
  "factory.order": { run: ({ id }, { space }) => ({ order: sentOrder(kept.order(space, id)), log: kept.log(space, id) }) },
  "factory.deleteOrder": {
    run: ({ id }, { space }) => {
      if (kept.order(space, id).state !== "turned-down") throw new UserError("conflict", "Turn this work order down first.");
      kept.deleteOrder(space, id);
      return {};
    },
  },

  // Each looks up what it names first, so that somebody else's is refused as one that is not there.
  "factory.propose": { run: ({ workspaceId }, { space }, s) => { s.workspaceManager.kind(space, workspaceId); throw notReady(); } },
  "factory.saveLine": {
    run: ({ id, workspaceId }, { space }, s) => {
      if (id !== undefined) kept.line(space, id);
      s.workspaceManager.kind(space, workspaceId);
      throw notReady();
    },
  },
  "factory.tryChecks": { run: ({ id }, { space }) => { kept.line(space, id); throw notReady(); } },
  "factory.switchLine": { run: ({ id }, { space }) => { kept.line(space, id); throw notReady(); } },
  "factory.create": { run: ({ lineId }, { space }) => { kept.line(space, lineId); throw notReady(); } },
  "factory.saveBrief": { run: ({ id }, { space }) => { kept.order(space, id); throw notReady(); } },
  "factory.approve": { run: ({ id }, { space }) => { kept.order(space, id); throw notReady(); } },
  "factory.release": { run: ({ id }, { space }) => { kept.order(space, id); throw notReady(); } },
  "factory.goOn": { run: ({ id }, { space }) => { kept.order(space, id); throw notReady(); } },
  "factory.turnDown": { run: ({ id }, { space }) => { kept.order(space, id); throw notReady(); } },
});
