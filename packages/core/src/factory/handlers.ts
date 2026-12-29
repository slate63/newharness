import type { LineSettings } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import { filesProblem } from "../helpers/scope.ts";
import { savedAuthor } from "../pulls/commit.ts";
import type { Handlers, Services } from "../server/services.ts";
import { snapshotsOf } from "../snapshots/service.ts";
import type { UserSpace } from "../users/space.ts";
import { type Judge, marksProblem } from "./judge.ts";
import { keysIn, mostIgnored } from "./keys.ts";
import type { Factory } from "./line.ts";
import { countProblem } from "./patterns.ts";
import { filesOf, propose } from "./propose.ts";
import { isBuilding } from "./states.ts";
import { type FactoryStore, sentLine, sentOrder, type StoredLine } from "./store.ts";
import { tryLine } from "./try.ts";

/** The branch that the orders of a workspace begin on, or why it can have no line now. Fails for one that is not this person's. */
function placeOf({ workspaceManager: manager }: Services, space: UserSpace, id: string): { base: string } | { problem: string } {
  if (manager.kind(space, id) !== "clone" || manager.copyInfo(space, id)) return { problem: "A line needs a workspace that was cloned from a git host, and no copy of one." };
  const doing = manager.doing(id), base = manager.branch(space, id);
  if (doing) return { problem: `This workspace is busy: ${doing}.` };
  if (!manager.trusted(space, id)) return { problem: "Trust this workspace first." };
  return base === null ? { problem: "The workspace is on no branch. Choose or make a branch first." } : { base };
}
/** Why these settings cannot work, or undefined. */
function settingsProblem(settings: LineSettings): string | undefined {
  const { tests: { all, one }, testFiles, locked } = settings;
  if (!all.includes("{report}")) return "The command for all tests needs {report}, where it writes its JUnit report.";
  if (all.includes("{file}")) return "The command for all tests cannot have {file}, which stands for a single test file.";
  if (!one.includes("{report}") || !one.includes("{file}")) return "The command for one test file needs {file}, and {report}, where it writes its JUnit report.";
  const wrong = [...testFiles, ...locked].find((pattern) => filesProblem([pattern]));
  return wrong === undefined ? countProblem(settings) ?? marksProblem(all) ?? marksProblem(one) : `"${wrong.slice(0, 200)}" cannot be used as a pattern. Give paths or patterns inside the workspace, such as src/**/*.test.ts, without "..".`;
}
/** Why a line cannot be switched on, or undefined. */
function switchProblem(judge: Judge, space: UserSpace, { workspaceId, tried, problem }: StoredLine): string | undefined {
  if (!tried?.ok) return problem || "Try the checks first.";
  const may = judge.offered(space, workspaceId);
  if (!may.ok) return may.reason;
  return savedAuthor(space) ? undefined : "Enter your name and address for commits first.";
}

/** Does work that can take long. It is ended and waited for when the server stops. */
export type Lasting = <T>(work: (signal: AbortSignal) => Promise<T>) => Promise<T>;

export const factoryHandlers = (kept: FactoryStore, factory: Factory, judge: Judge, lasting: Lasting): Handlers => ({
  "factory.lines": { run: (_p, { space }, s) => kept.lines(space).map((line) => sentLine(line, s.workspaceManager)) },
  "factory.deleteLine": {
    run: ({ id }, { space }) => lasting(async () => {
      const needIdle = () => { if (kept.orders(space, id).some(isBuilding)) throw new UserError("conflict", "A work order of this line is being built. Turn it down first."); };
      needIdle();
      for (const order of kept.orders(space, id)) await factory.clear(space, order.id);
      needIdle();
      const orders = kept.orders(space, id);
      // Nobody would know any more whose copy it is.
      if (orders.some((order) => factory.holds(space, order.id))) throw new UserError("conflict", "A work order of this line still has a copy. Turn it down first, or wait until its copy is deleted.");
      kept.deleteLine(space, id);
      // A brief can still be written for one of them, and nobody would read it.
      const failed: unknown[] = [];
      for (const order of orders) try { await factory.endWork(space, order.id); } catch (error) { failed.push(error); }
      if (failed.length) throw failed[0];
      return {};
    }),
  },
  "factory.orders": {
    run: ({ lineId }, { space }, s) => {
      if (lineId !== undefined) kept.line(space, lineId);
      return kept.orders(space, lineId).map((order) => sentOrder(order, s.workspaceManager));
    },
  },
  "factory.order": { run: ({ id }, { space }, s) => ({ order: sentOrder(kept.order(space, id), s.workspaceManager), log: kept.log(space, id) }) },
  "factory.deleteOrder": {
    run: ({ id }, { space }) => lasting(async () => {
      if (kept.order(space, id).state !== "turned-down") throw new UserError("conflict", "Turn this work order down first.");
      await factory.clear(space, id);
      if (factory.holds(space, id)) throw new UserError("conflict", "The copy of this work order could not be deleted yet. Try again in a moment.");
      kept.deleteOrder(space, id);
      return {};
    }),
  },
  "factory.propose": {
    run: async ({ workspaceId }, { space }, s) => {
      const place = placeOf(s, space, workspaceId), may = judge.offered(space, workspaceId);
      const problem = "problem" in place ? place.problem : may.ok ? undefined : may.reason;
      if (problem !== undefined) return { possible: false, settings: null, problem, keys: [], unseen: [], whole: false };
      const files = await filesOf(s, space, workspaceId), there = s.workspaceManager.files(space, workspaceId);
      const ignored = await snapshotsOf(s).of(space).of(workspaceId, s.workspaceManager.folder(space, workspaceId)).ignored(mostIgnored + 1);
      return { possible: true, ...await propose(files), ...await keysIn({ tracked: files.list, ignored, list: (path) => there.list(`/workspace/${path}`) }) };
    },
  },
  "factory.saveLine": {
    // Its commands run without a question from then on.
    sensitive: true,
    run: ({ id, version, workspaceId, name, settings }, { user, space }, s) => {
      const before = id === undefined ? undefined : kept.line(space, id);
      if (before && before.workspaceId !== workspaceId) throw new UserError("conflict", "A line stays with its workspace. Make another one for this workspace.");
      const place = placeOf(s, space, workspaceId), problem = settingsProblem(settings);
      if ("problem" in place) throw new UserError("conflict", place.problem);
      if (before && before.version !== version) throw new UserError("conflict", "This line has changed. Look again.");
      if (problem !== undefined) throw new UserError("invalid", problem);
      const line = kept.saveLine(space, { ...(id !== undefined && { id }), workspaceId, name, base: place.base, settings, on: false, problem: "", tried: null, packages: null });
      s.accounts.audit(user.username, "factory line saved", name);
      factory.look(space);
      return sentLine(line, s.workspaceManager);
    },
  },
  "factory.tryChecks": { run: async ({ id }, { space }, s) => lasting(async (signal) => { try { return sentLine(await tryLine(s, kept, judge, space, id, signal), s.workspaceManager); } finally { factory.look(space); } }) },
  "factory.switchLine": {
    sensitive: ({ on }) => on,
    run: ({ id, on }, { user, space }, s) => {
      const line = kept.line(space, id), problem = on ? switchProblem(judge, space, line) : undefined;
      if (problem !== undefined) throw new UserError("conflict", problem);
      const saved = kept.saveLine(space, { ...line, on });
      s.accounts.audit(user.username, `factory line switched ${on ? "on" : "off"}`, line.name);
      factory.look(space);
      return sentLine(saved, s.workspaceManager);
    },
  },

  "factory.create": { run: (input, { space }) => factory.create(space, input) },
  "factory.saveBrief": { run: (input, { space }) => factory.saveBrief(space, input) },
  "factory.approve": {
    run: (input, { user, space }, s) => {
      const order = factory.approve(space, input);
      // Without its title, which is the person's own business.
      s.accounts.audit(user.username, "work order brief approved", `#${order.number}`);
      return order;
    },
  },
  "factory.release": {
    run: (input, { user, space }, s) => {
      const order = factory.release(space, input);
      s.accounts.audit(user.username, "work order file released", `#${order.number}`);
      return order;
    },
  },
  "factory.goOn": { run: (input, { space }) => lasting(() => factory.goOn(space, input)) },
  "factory.turnDown": { run: (input, { space }) => lasting(() => factory.turnDown(space, input)) },
});
