import { UserError } from "../errors.ts";
import type { FeatureModule } from "../feature.ts";
import type { Handlers, Services } from "../server/services.ts";
import { readServerValue, writeServerSettings, writeServerValue } from "../storage/settings.ts";

const handlers: Handlers = {
  "conversations.goOn": {
    run: ({ id }, { space, by }, s) => {
      s.engine.refuseUnlessPaused(space, id);
      const job = s.jobs.forConversation(space, id);
      if (!job || job.state === "finished" || job.state === "cancelled") s.engine.goOn(space, id, { quiet: by.kind === "key" });
      else if (job.state === "paused" || job.state === "failed") s.jobs.resume(space, job.id);
      else throw new UserError("conflict", "It is still working.");
      return {};
    },
  },
};

const raised = "limits-raised";
const before = 40;
const usual = 200;
/** Work once stopped after 40 steps unless somebody chose otherwise. That becomes the present limit once, so a 40 chosen afterwards stays. */
function raiseLimits({ config, db, settings, accounts, spaces, jobs }: Services): void {
  if (readServerValue(db, raised, false)) return;
  // Chosen where the server was set up.
  if (config.firstLimits.turns !== before) {
    const { limits } = settings();
    if (limits.turns === before) writeServerSettings(db, { limits: { ...limits, turns: usual } });
    for (const { id } of accounts.users()) try { jobs.raiseSteps(spaces.get(id), before, usual); } catch (error) { config.log(`Schedules of account ${id}: ${String(error)}`); }
  }
  writeServerValue(db, raised, true);
}

export const startsFeature: FeatureModule = {
  name: "starts",
  create: (services) => ({ handlers, start: () => { raiseLimits(services); } }),
};
