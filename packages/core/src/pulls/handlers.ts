import type { Handlers } from "../server/services.ts";
import { refuseKey } from "../workfiles/questions.ts";
import type { Pulls } from "./pulls.ts";

export const pullHandlers = (pulls: Pulls): Handlers => ({
  "pulls.list": { run: ({ workspaceId }, { space }) => pulls.list(space, workspaceId) },
  "pulls.get": { run: ({ id }, { space }) => pulls.get(space, id) },
  "pulls.refresh": { run: async (which, { space }) => ("id" in which ? [pulls.shown(space, await pulls.refresh(space, which.id))] : pulls.refreshAll(space, which.workspaceId)) },
  "pulls.changes": { run: ({ id }, { space }) => pulls.changes(space, id) },
  "pulls.log": { run: async ({ id, checkId }, { space }) => ({ text: await pulls.log(space, id, checkId) }) },
  "pulls.checkout": { run: ({ id }, { space }) => pulls.checkout(space, id) },
  // What the host and everybody who can see the repository get is what a person clicked in a browser.
  "pulls.open": { run: (input, caller) => { refuseKey(caller); return pulls.open(caller.space, input); } },
  "pulls.push": { run: ({ id, ...input }, caller) => { refuseKey(caller); return pulls.push(caller.space, id, input); } },
  "pulls.reply": { run: ({ id, threadId, text }, caller) => { refuseKey(caller); return pulls.reply(caller.space, id, threadId, text); } },
  "pulls.merge": {
    run: async ({ id, ...input }, caller, s) => {
      refuseKey(caller);
      const merged = await pulls.merge(caller.space, id, input);
      s.accounts.audit(caller.user.username, "merged a pull request", `${merged.address} #${merged.number}`);
      return merged;
    },
  },
});
