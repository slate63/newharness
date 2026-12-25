import { UserError } from "../errors.ts";
import type { Handlers } from "../server/services.ts";
import { refuseKey } from "../workfiles/questions.ts";
import type { Pulls } from "./pulls.ts";
import type { PullFix } from "./fix.ts";
import type { PullWatch } from "./watch.ts";

export const pullHandlers = (pulls: Pulls, watch: PullWatch, fix: PullFix): Handlers => ({
  "pulls.list": { run: ({ workspaceId }, { space }) => pulls.list(space, workspaceId) },
  "pulls.get": { run: ({ id }, { space }) => { watch.shown(space, id); return pulls.get(space, id); } },
  "pulls.refresh": { run: async (which, { space }) => {
    if (!("id" in which)) return pulls.refreshAll(space, which.workspaceId);
    watch.shown(space, which.id);
    return [pulls.shown(space, await pulls.refresh(space, which.id))];
  } },
  "pulls.changes": { run: ({ id }, { space }) => pulls.changes(space, id) },
  "pulls.log": { run: async ({ id, checkId }, { space }) => ({ text: await pulls.log(space, id, checkId) }) },
  "pulls.checkout": { run: ({ id }, { space }) => pulls.checkout(space, id) },
  // What the host and everybody who can see the repository get is what a person clicked in a browser.
  "pulls.open": { run: (input, caller) => { refuseKey(caller); return pulls.open(caller.space, input); } },
  "pulls.push": { run: ({ id, ...input }, caller) => { refuseKey(caller); return pulls.push(caller.space, id, input); } },
  "pulls.reply": { run: ({ id, threadId, text }, caller) => { refuseKey(caller); return pulls.reply(caller.space, id, threadId, text); } },
  "pulls.watch": {
    // From then on the server pushes without asking.
    sensitive: ({ fixAlone }) => fixAlone === true,
    run: async ({ id, on, fixAlone }, caller, s) => {
      refuseKey(caller);
      const { space } = caller;
      if (fixAlone && !on) throw new UserError("invalid", "The agent can go on by itself only while the pull request is watched.");
      const pull = await watch.set(space, id, on);
      if (fixAlone === undefined || !on) return pull;
      const changed = fix.setAlone(space, id, fixAlone);
      if (fixAlone) s.accounts.audit(caller.user.username, "let the agent repair a pull request by itself", `${changed.address} #${changed.number}`);
      return changed;
    },
  },
  "pulls.fix": { run: ({ id, checkIds, commentIds }, caller) => { refuseKey(caller); return fix.fix(caller.space, id, checkIds, commentIds); } },
  "pulls.merge": {
    run: async ({ id, ...input }, caller, s) => {
      refuseKey(caller);
      const merged = await pulls.merge(caller.space, id, input);
      s.accounts.audit(caller.user.username, "merged a pull request", `${merged.address} #${merged.number}`);
      return merged;
    },
  },
});
