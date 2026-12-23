import type { StartDraft } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import type { FeatureModule } from "../feature.ts";
import { webChosen } from "../online/switch.ts";
import type { Handlers, Services } from "../server/services.ts";
import { readServerValue, writeServerSettings, writeServerValue } from "../storage/settings.ts";
import { endAddress, forgetAddresses, newSecret, settleAddress, startRoute, withAddress } from "./address.ts";
import { addToFirst, holdsLastRun, privateLastRun } from "./first-message.ts";
import { provideStarts, type Starts, startsOf } from "./starts.ts";
import { nameTools, unattended } from "./unattended.ts";

/** It can change things, and nobody is asked then. */
const unasked = ({ does, tools }: StartDraft): boolean => (does.kind === "agent" && does.mode === "auto-run") || tools.length > 0;

const handlers: Handlers = {
  "starts.list": { run: (_p, caller, s) => startsOf(s).list(caller.space).map((start) => withAddress(s, caller, start)) },
  "starts.history": { run: ({ id }, { space }, s) => startsOf(s).history(space, id) },
  "starts.save": {
    sensitive: ({ start }) => unasked(start),
    run: async (input, caller, s) => {
      const { user, space, by } = caller;
      const { start } = input;
      if (by.kind === "assistant" && (unasked(start) || !["repeat", "once"].includes(start.when.kind))) throw new UserError("refused", "The assistant cannot do this.");
      if (start.model) s.connections.get(user.id, start.model.connectionId);
      if (start.does.kind === "agent" || start.does.kind === "chat") webChosen(s, start.does.web);
      const before = input.id === undefined ? [] : startsOf(s).namedTools(space, input.id);
      const saved = startsOf(s).save(space, input, await nameTools(s, user.id, start, before));
      settleAddress(s, user.id, saved);
      return withAddress(s, caller, saved);
    },
  },
  "starts.delete": { run: ({ id }, { user, space }, s) => { startsOf(s).delete(space, id); endAddress(s, user.id, id); return {}; } },
  "starts.newSecret": { sensitive: true, run: ({ id }, caller, s) => newSecret(s, caller, id) },
  "starts.runNow": { sensitive: ({ id }, { space }, s) => unasked(startsOf(s).get(space, id)), run: ({ id }, { space }, s) => startsOf(s).runNow(space, id) },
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
function raiseLimits({ config, db, settings, accounts, spaces }: Services, starts: Starts): void {
  if (readServerValue(db, raised, false)) return;
  // Chosen where the server was set up.
  if (config.firstLimits.turns !== before) {
    const { limits } = settings();
    if (limits.turns === before) writeServerSettings(db, { limits: { ...limits, turns: usual } });
    for (const { id } of accounts.users()) try { starts.raiseSteps(spaces.get(id), before, usual); } catch (error) { config.log(`Schedules of account ${id}: ${String(error)}`); }
  }
  writeServerValue(db, raised, true);
}

export const startsFeature: FeatureModule = {
  name: "starts",
  create: (services) => {
    const starts = provideStarts(services);
    services.jobs.starter = starts;
    return {
      handlers,
      routes: [startRoute(services)],
      remove: (userId) => forgetAddresses(services, userId),
      hooks: { beforeTurn: async (space, conversation, event, append) => { addToFirst(services, space, conversation, event, append); }, unattended: unattended(services) },
      outsideText: holdsLastRun,
      privateText: privateLastRun,
      start: () => { raiseLimits(services, starts); },
      upkeep: () => { for (const { id } of services.accounts.users()) starts.forgetContent(services.spaces.get(id)); },
    };
  },
};
