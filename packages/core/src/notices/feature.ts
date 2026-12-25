import type { FeatureModule } from "../feature.ts";
import type { Handlers } from "../server/services.ts";
import type { Channels } from "./channel.ts";
import { Delivery } from "./deliver.ts";
import { deviceHandlers } from "./device-handlers.ts";
import { homeHosts, NoticeDevices, noticeHosts, pauseAll } from "./devices.ts";
import { emailChannel } from "./email.ts";
import { ntfyChannel } from "./ntfy.ts";
import { pushChannel } from "./push.ts";
import { webhookChannel } from "./webhook.ts";

const handlers: Handlers = {
  "presence.set": {
    run: ({ looking, conversationId }, { space, open }, s) => {
      if (conversationId !== null && !space.has(conversationId)) s.bus.looks(open, looking, null);
      // Refuses one that is not the caller's, or that was deleted while the page showed it.
      if (conversationId !== null) space.conversation(conversationId);
      s.bus.looks(open, looking, conversationId);
      if (looking && conversationId !== null) s.engine.notices.looked(space, conversationId);
      return {};
    },
  },
};

export const noticesFeature: FeatureModule = {
  name: "notices",
  create: (services) => {
    const { notices } = services.engine;
    notices.connect(services);
    const { accounts, bus, db } = services;
    const devices = new NoticeDevices(services);
    /** The ways of telling a person who has no page open, by the kind of device. */
    const channels: Channels = new Map([ntfyChannel(services.fetchFor), webhookChannel(services.fetchFor), emailChannel(services), pushChannel(services)].map((channel) => [channel.kind, channel]));
    const delivery = new Delivery(services, devices, channels);
    accounts.onEverythingEnded((userId) => { pauseAll(db, userId); bus.toUser(userId, { type: "notices.devices-changed" }); });
    accounts.onSessionsEnded(() => { delivery.lookAtSessions(); });
    return {
      handlers: { ...handlers, ...deviceHandlers(devices, delivery) },
      hosts: [{ purpose: "notify", list: () => noticeHosts(db), private: () => homeHosts(db) }],
      start: () => { delivery.start(); },
      close: () => { delivery.close(); notices.close(); },
    };
  },
};
