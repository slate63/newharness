import { UserError } from "../errors.ts";
import type { Handlers } from "../server/services.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import { type Channels, sendTo } from "./channel.ts";
import { type NoticeDevices, noticeServer, saveNoticeServer, saysMore } from "./devices.ts";

const notYet = "This is not available yet.";
const longestTry = 10_000;

export const deviceHandlers = (devices: NoticeDevices, channels: Channels): Handlers => ({
  "notices.devices": { run: (_p, { user, sessionId }) => ({ devices: devices.list(user.id, sessionId), pushKey: null, blocked: notYet }) },
  "notices.addDevice": {
    // A page repairs the push address of its browser by itself, so that asks for no password while it gives nothing away.
    sensitive: ({ kind, text }) => kind !== "push" || saysMore(text, "nothing"),
    run: async (input, caller, s) => {
      if (input.kind === "push" || input.kind === "email") throw new UserError("unavailable", "This is not available yet.");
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
    run: ({ id, ...change }, { user, sessionId }) => devices.update(user.id, id, change, sessionId),
  },
  "notices.removeDevice": { run: ({ id }, { user }) => { devices.remove(user.id, id); return {}; } },
  "notices.test": {
    run: async ({ id }, { user }, s) => {
      const device = devices.own(user.id, id);
      const channel = channels.get(device.kind);
      if (!channel) return { sent: false, problem: notYet };
      const message = { title: "NewHarness", body: "This is a test.", link: `${device.origin}/`, kind: "test" as const, conversationId: null, mark: sha256(newId()).slice(0, 32), at: now() };
      const sent = await sendTo(s, channel, device, message, AbortSignal.timeout(longestTry));
      if (!sent) return { sent: false, problem: "This account is not in use any more." };
      devices.result(id, sent);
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
