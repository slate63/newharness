import { z } from "zod";
import { ModelRef } from "../entities.ts";
import { type AccessOf, done, id, method, none } from "../method.ts";

const time = z.string();
const path = z.string().min(1).max(1000);
const count = (most: number) => z.number().int().min(1).max(most);
const command = z.string().min(1).max(2000);
const words = z.string().max(20_000);

/**
 * Where a work order stands. `brief`: the model writes one. `approve`: the person decides on it. `reproduce`: a test has to show the bug. `clean`: the
 * same checks run in a fresh copy with only the change in it.
 */
export const OrderState = z.enum(["brief", "approve", "waiting", "reproduce", "repair", "clean", "review", "ready", "open", "merged", "turned-down", "stopped"]);
export type OrderState = z.infer<typeof OrderState>;
/** A command of the person's that passes with exit code 0. */
export const Check = z.object({ name: z.string().min(1).max(80), command, minutes: count(60) });
export type Check = z.infer<typeof Check>;
export const LineSettings = z.object({
  checks: z.array(Check).max(8),
  /** Both commands write a JUnit report to `{report}`. `one` runs the single file `{file}`. */
  tests: z.object({ all: command, one: command, minutes: count(60) }),
  /** Patterns. What matches `testFiles` is a test, and what matches `locked` stays as it is besides what always does. */
  testFiles: z.array(z.string().min(1).max(300)).min(1).max(100), locked: z.array(z.string().min(1).max(300)).max(100),
  /** `files` and `lines` that one order may change, `minutes` and `turns` for one step, `hours` of work for one order. */
  limits: z.object({ files: count(1000), lines: count(100_000), minutes: count(10_000), turns: count(1000), hours: count(1000) }),
  /** Null: the main model. */
  models: z.object({ brief: ModelRef.nullable(), work: ModelRef.nullable() }),
});
export type LineSettings = z.infer<typeof LineSettings>;
/** How often the model may try to show the bug, and to repair it. */
export const mostTries = { reproduce: 2, repair: 3 } as const;
/** `reason` says why it did not pass, and `output` is the end of what it wrote. `expected`: it did not pass, and the server took that as showing the bug. */
export const CheckResult = z.object({
  name: z.string(), command: z.string(), ok: z.boolean(), exitCode: z.number().int().nullable(), ms: z.number(), reason: z.string(), output: z.string().max(16_000), expected: z.literal(true).optional(),
});
export type CheckResult = z.infer<typeof CheckResult>;
/** What a workspace has for its work orders. `base`: the branch they begin on. `tried`: how the checks went on the unchanged code. `trying`: they run now. */
export const FactoryLine = z.object({
  id, version: z.number().int(), workspaceId: id, name: z.string(), base: z.string(), settings: LineSettings, on: z.boolean(), problem: z.string(),
  tried: z.object({ at: time, ok: z.boolean(), results: z.array(CheckResult) }).nullable(), trying: z.boolean(),
});
export type FactoryLine = z.infer<typeof FactoryLine>;
/** `show`: how the bug can be seen. `statements`: what must hold afterwards. */
export const Brief = z.object({ happens: words, should: words, show: words, files: z.array(path).max(100), statements: z.array(z.string().min(1).max(2000)).min(2).max(5), outOfScope: words });
export type Brief = z.infer<typeof Brief>;
/** Why an order needs the person, or cannot go on now. `release`: the repair needs this locked file. */
export const Asks = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("release"), path: z.string(), text: z.string() }),
  z.object({ kind: z.enum(["work-ended", "packages", "cannot-now"]), text: z.string() }),
]);
export type Asks = z.infer<typeof Asks>;
/** One line of an order's log, which is only added to. */
export const OrderLog = z.object({ seq: z.number().int(), at: time, state: OrderState, reason: z.string(), conversationId: id.nullable(), commit: z.string().nullable(), results: z.array(CheckResult) });
export type OrderLog = z.infer<typeof OrderLog>;
/** One bug, from its report to the checked repair. `base` is the commit it began on, `workspaceId` its copy, and `test` the file that shows the bug. `checking`: programs check it now. */
export const WorkOrder = z.object({
  id, number: z.number().int(), version: z.number().int(), lineId: id, title: z.string(), report: z.string(), state: OrderState, asks: Asks.nullable(), reason: z.string(), try: z.number().int(),
  brief: Brief.nullable(), briefHash: z.string().nullable(), base: z.string().nullable(), branch: z.string().nullable(), workspaceId: id.nullable(), conversationId: id.nullable(), test: z.string().nullable(),
  /** `files` counts them all, and `paths` names the first 1,000. */
  changed: z.object({ files: z.number().int(), lines: z.number().int(), paths: z.array(z.string()) }).nullable(), commit: z.string().nullable(), checking: z.boolean(), createdAt: time, changedAt: time,
});
export type WorkOrder = z.infer<typeof WorkOrder>;

export const factoryMethods = {
  "factory.lines": method(none, z.array(FactoryLine)),
  /**
   * Commands and patterns that fit the workspace, for the person to look at. Nothing is saved. `possible`: the workspace can have a line now, so without
   * `settings` the person writes them. `keys`: files whose names say that they may hold a key, also those that git ignores. Copies get them too.
   * `whole`: these are all there are, not counting installed packages. `unseen`: folders that were not looked through to the end.
   */
  "factory.propose": method(z.object({ workspaceId: id }), z.object({ possible: z.boolean(), settings: LineSettings.nullable(), problem: z.string(), keys: z.array(z.string()), unseen: z.array(z.string()), whole: z.boolean() })),
  /** With the `id` of a line goes the `version` that was changed, so that nothing is saved over what came since. */
  "factory.saveLine": method(z.object({ id: id.optional(), version: z.number().int().optional(), workspaceId: id, name: z.string().trim().min(1).max(120), settings: LineSettings }), FactoryLine),
  "factory.deleteLine": method(z.object({ id }), done),
  /** Runs the checks and tests once on the unchanged code. A line can be switched on only when they passed. */
  "factory.tryChecks": method(z.object({ id }), FactoryLine),
  "factory.switchLine": method(z.object({ id, on: z.boolean() }), FactoryLine),
  "factory.orders": method(z.object({ lineId: id.optional() }), z.array(WorkOrder)),
  "factory.order": method(z.object({ id }), z.object({ order: WorkOrder, log: z.array(OrderLog) })),
  "factory.create": method(z.object({ lineId: id, title: z.string().trim().min(1).max(200), report: z.string().trim().min(1).max(20_000) }), WorkOrder),
  /** `version` is that of the order whose brief was edited. */
  "factory.saveBrief": method(z.object({ id, version: z.number().int(), brief: Brief }), WorkOrder),
  /** `briefHash` is that of the brief the person read, so that no other one is approved. */
  "factory.approve": method(z.object({ id, briefHash: z.string().min(1).max(100) }), WorkOrder),
  /** Lets this order change one locked file that it asked for. */
  "factory.release": method(z.object({ id, path }), WorkOrder),
  /** Tries again what the order asks about. */
  "factory.goOn": method(z.object({ id }), WorkOrder),
  "factory.turnDown": method(z.object({ id, reason: z.string().trim().min(1).max(1000) }), WorkOrder),
  /** Only for an order that was turned down. */
  "factory.deleteOrder": method(z.object({ id }), done),
};
export const factoryAccess = {
  "factory.lines": "read", "factory.orders": "read", "factory.order": "read", "factory.create": "change",
  "factory.propose": "browser", "factory.saveLine": "browser", "factory.deleteLine": "browser", "factory.tryChecks": "browser", "factory.switchLine": "browser", "factory.saveBrief": "browser",
  "factory.approve": "browser", "factory.release": "browser", "factory.goOn": "browser", "factory.turnDown": "browser", "factory.deleteOrder": "browser",
} as const satisfies AccessOf<typeof factoryMethods>;
export const factoryEvents = [
  /** A line or a work order was made, changed or deleted, or its checks began or ended. */
  z.object({ type: z.literal("factory.changed") }),
] as const;
