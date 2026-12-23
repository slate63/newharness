import { join } from "node:path";
import { createDialer } from "@newharness/nethelper";
import { holdsOutsideText } from "../conversation/outside-text.ts";
import { UserError } from "../errors.ts";
import type { FeatureModule } from "../feature.ts";
import { today } from "../storage/settings.ts";
import { type AccountTool, AccountServers, accountTools, provideAccounts } from "./account-server.ts";
import { forgetNextcloudOf } from "./nextcloud.ts";
import { openForTrials } from "./try-account.ts";

/** The accounts of this server, with these tools. */
export const personalWith = (tools: AccountTool[]): FeatureModule => ({
  name: "personal",
  create: (services) => {
    const { config, connectors, spaces, mayReach } = services;
    const dial = createDialer(join(config.runDir, "egress.sock"));
    const servers = new AccountServers({
      account: (userId, id) => connectors.account(userId, id), timeZone: (userId) => today(spaces.get(userId)).timeZone, log: config.log, tools,
      outsideText: (userId, conversationId) => holdsOutsideText(services, spaces.get(userId), conversationId),
      dial: (userId) => async ({ host, port }) => {
        // The administrator can have taken it from the list since it was agreed to.
        if (!mayReach(userId, host, port)) throw new UserError("refused", `${host} is not on the administrator's list of hosts. Ask them to add it.`);
        return await dial({ host, port, purpose: "connector", user: userId });
      },
    });
    provideAccounts(services, servers);
    connectors.equip({ accounts: servers });
    const open = () => openForTrials(services);
    return {
      hosts: [{ purpose: "connector", list: () => open().flatMap(({ hosts }) => hosts), private: () => open().flatMap(({ home }) => home) }],
      remove: (userId) => { servers.closeAll(userId); forgetNextcloudOf(services, userId); }, close: () => servers.closeAll(),
    };
  },
});
export const personalFeature = personalWith(accountTools);
