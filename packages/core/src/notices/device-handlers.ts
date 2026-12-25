import { UserError } from "../errors.ts";
import type { Handlers } from "../server/services.ts";
import type { Delivery } from "./deliver.ts";
import { type NoticeDevices, noticeServer, saveNoticeServer, saysMore } from "./devices.ts";
import { pushOffer } from "./push.ts";

export const deviceHandlers = (devices: NoticeDevices, delivery: Delivery): Handlers => ({
  "notices.devices": { run: (_p, { user, sessionId }, s) => ({ devices: devices.list(user.id, sessionId), ...pushOffer(s) }) },
  "notices.addDevice": {
    // A page repairs the push address of its browser by itself, so that asks for no password while it gives nothing away.
    sensitive: ({ kind, text }) => kind !== "push" || saysMore(text, "nothing"),
    run: async (input, caller, s) => {
      const { blocked } = input.kind === "push" ? pushOffer(s) : { blocked: "" };
      if (blocked) throw new UserError("refused", blocked);
      // The password was looked at meanwhile. A device added now would be left out when all sessions end at that moment.
      if (!s.accounts.sessionAlive(caller.sessionId)) throw new UserError("refused", "Your session has ended. Sign in again.");
      const added = await devices.add(caller, input);
      await s.network.apply();
      return added;
    },
  },
  "notices.updateDevice": {
    // Of a device that is not the caller's nothing is said here; the change itself is refused.
    sensitive: ({ id, text }, { user, sessionId }) => { const device = devices.list(user.id, sessionId).find((each) => each.id === id); return device !== undefined && saysMore(text, device.text); },
    run: ({ id, ...change }, { user, sessionId }) => {
      const device = devices.update(user.id, id, change, sessionId);
      delivery.wake();
      return device;
    },
  },
  "notices.removeDevice": { run: ({ id }, { user }) => { devices.remove(user.id, id); return {}; } },
  "notices.test": {
    run: async ({ id }, { user, sessionId, by }, s) => {
      const { paused } = devices.own(user.id, id);
      const sent = await delivery.test(id);
      // A program that was let in earlier must not go on by itself. Nor a page whose session ended while the test was on its way.
      if (sent.ok && paused === "sessions-ended" && by.kind === "session" && s.accounts.sessionAlive(sessionId)) devices.resume(user.id, id);
      return { sent: sent.ok, problem: sent.ok ? "" : sent.problem };
    },
  },
  "notices.server": { administrator: true, run: (_p, _c, { db }) => noticeServer(db) },
  "notices.setServer": {
    administrator: true, sensitive: true,
    run: async (change, { user }, s) => {
      const { push, hosts } = saveNoticeServer(s.db, change);
      s.accounts.audit(user.username, "changed what notifications may use", [`push services ${push ? "on" : "off"}`, ...hosts.map(({ host, home }) => (home ? `${host} (home network)` : host))].join(", "));
      await s.network.apply();
      return {};
    },
  },
});
