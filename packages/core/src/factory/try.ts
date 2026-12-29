import type { CheckResult } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import { inUse } from "../server/session-place.ts";
import { now } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";
import { judged, named } from "./gates.ts";
import type { Judge } from "./judge.ts";
import { isTest, matching } from "./patterns.ts";
import { filesOf, packagesHash } from "./propose.ts";
import { type FactoryStore, type StoredLine, tryingChecks } from "./store.ts";

/** Runs everything a line has once on the unchanged code, with nobody else at work in the workspace, and keeps how it went. */
export async function tryLine(s: Services, kept: FactoryStore, judge: Judge, space: UserSpace, id: string, signal: AbortSignal): Promise<StoredLine> {
  const { workspaceId, base, settings } = kept.line(space, id), manager = s.workspaceManager;
  const may = judge.offered(space, workspaceId);
  if (!may.ok) throw new UserError("unavailable", may.reason);
  const git = manager.git(space, workspaceId), tell = () => { for (const type of ["workspaces.changed", "factory.changed"] as const) s.bus.toUser(space.id, { type }); };
  try {
    return await manager.alone(workspaceId, tryingChecks, () => inUse(s, space, workspaceId), async () => {
      tell();
      if (manager.branch(space, workspaceId) !== base) throw new UserError("conflict", `The workspace is not on its base branch ${base}.`);
      if ((await git.status()).length) throw new UserError("conflict", "The workspace has changes that are not committed.");
      const [file] = await matching((await filesOf(s, space, workspaceId)).list, (path) => isTest(settings, path), 1);
      if (file === undefined) throw new UserError("conflict", "No file of the workspace matches the patterns for test files.");

      // A server that stops now leaves the line as it was.
      signal.throwIfAborted();
      // A try that is cut off counts for nothing, and orders begin only on a line whose checks passed.
      const before = kept.line(space, id), begun = kept.saveLine(space, { ...before, on: false, problem: "", tried: null });
      const results: CheckResult[] = [];
      for (const check of settings.checks) results.push(await judge.check(space, workspaceId, check, signal));
      results.push(judged(await judge.test(space, workspaceId, settings.tests, null, signal)));
      const alone = await judge.test(space, workspaceId, settings.tests, file, signal), one = judged(alone);
      const wide = `This was tried with ${named([file])}. If that is no test file of this runner, the patterns for test files are too wide.`;
      results.push({ ...one, name: `Tests of ${file}`, reason: alone.report ? one.reason : `${one.reason} ${wide}`.trim() });

      const left = (await git.status()).map(({ path }) => path), passed = results.every(({ ok }) => ok);
      const problem = left.length ? `The checks leave files behind that git does not ignore: ${named(left)}.` : passed ? "" : "The checks did not pass.";
      const packages = problem ? null : await packagesHash(s, space, workspaceId);
      // Read again, because it can have been switched off or deleted meanwhile. Its settings are the same: none are saved while the workspace is busy.
      const line = kept.line(space, id), isOn = before.on && line.version === begun.version && !problem;
      return kept.saveLine(space, { ...line, on: isOn, problem, tried: { at: now(), ok: !problem, results }, packages: packages ?? line.packages });
    });
  } finally {
    manager.measureAfterWork(space, workspaceId);
    tell();
  }
}
