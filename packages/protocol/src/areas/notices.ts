import { z } from "zod";
import { type AccessOf, done, id, method, none } from "../method.ts";

/** What a notification is about. */
export const NoticeKind = z.enum(["reply", "question", "approval", "job", "schedule", "research", "pull", "server"]);
export type NoticeKind = z.infer<typeof NoticeKind>;

/** How much a notification says that leaves the server: that there is something, the title of the conversation, or the beginning of the text too. */
export const NoticeText = z.enum(["nothing", "title", "text"]);
export type NoticeText = z.infer<typeof NoticeText>;
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const QuietHours = z.object({ from: clock, to: clock, timeZone: z.string().max(100) });
export type QuietHours = z.infer<typeof QuietHours>;
/** Somewhere a person is told although no page is open. */
export const NoticeDevice = z.object({
  id, kind: z.enum(["push", "ntfy", "webhook", "email"]), name: z.string().max(100), /** It is this browser. */ here: z.boolean(),
  kinds: z.array(NoticeKind), text: NoticeText, quiet: QuietHours.nullable(),
  /** The host only; the rest may be a secret. */ address: z.string(),
  paused: z.boolean(), lastOkAt: z.string().nullable(), problem: z.string(),
});
export type NoticeDevice = z.infer<typeof NoticeDevice>;
/** `host` is `host:port` in answers. `home`: it may lead to a private address. */
export const NoticeHost = z.object({ host: z.string().max(300), home: z.boolean() });
export type NoticeHost = z.infer<typeof NoticeHost>;

const deviceName = z.string().min(1).max(100);
const text = NoticeText.optional();
/** For an administrator who allows the host of the new device in the same step. */
const allow = z.object({ home: z.boolean() }).optional();

export const noticesMethods = {
  /**
   * Whether someone is using this page now, and which conversation it shows. Held with the connection and never written down. In use means visible, with
   * the focus, and with a key, pointer, wheel or touch in the last three minutes. Turning to the page counts as one.
   */
  "presence.set": method(z.object({ looking: z.boolean(), conversationId: id.nullable() }), done),
  /** `pushKey` is what a browser needs to take push messages of this server. `blocked` says why push cannot be used here, or is empty. */
  "notices.devices": method(none, z.object({ devices: z.array(NoticeDevice), pushKey: z.string().nullable(), blocked: z.string() })),
  /** The password is needed, except for this browser when it says nothing but that there is something. */
  "notices.addDevice": method(z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("push"), name: deviceName, text, endpoint: z.string().max(2000), p256dh: z.string().max(200), auth: z.string().max(50) }),
    z.object({ kind: z.literal("ntfy"), name: deviceName, text, allow, url: z.string().max(300), /** Left out: the server makes one. */ topic: z.string().regex(/^[-_A-Za-z0-9]{1,64}$/).optional(), token: z.string().max(200).optional() }),
    z.object({ kind: z.literal("webhook"), name: deviceName, text, allow, url: z.string().max(2000), header: z.object({ name: z.string().max(100), value: z.string().max(1000) }).optional() }),
    z.object({ kind: z.literal("email"), name: deviceName, text, account: id }),
  ]), z.object({ device: NoticeDevice, /** For ntfy, this once. */ topic: z.string().nullable() })),
  /** What is left out stays as it is. The password is needed for a device that is to say more than before. */
  "notices.updateDevice": method(z.object({ id, name: deviceName.optional(), kinds: z.array(NoticeKind).optional(), text, quiet: QuietHours.nullable().optional() }), NoticeDevice),
  "notices.removeDevice": method(z.object({ id }), done),
  /** Sends one message at once. */
  "notices.test": method(z.object({ id }), z.object({ sent: z.boolean(), problem: z.string() })),
  /** What notifications may use: the push services of the browser makers, and hosts for the other devices. */
  "notices.server": method(none, z.object({ push: z.boolean(), hosts: z.array(NoticeHost) })),
  "notices.setServer": method(z.object({ push: z.boolean(), hosts: z.array(NoticeHost).max(20) }), done),
};
/** A program must not be able to keep the person from being told, nor to open a lasting way out. */
export const noticesAccess = {
  "presence.set": "browser", "notices.devices": "read", "notices.addDevice": "browser", "notices.updateDevice": "browser", "notices.removeDevice": "browser",
  "notices.test": "change", "notices.server": "read", "notices.setServer": "browser",
} as const satisfies AccessOf<typeof noticesMethods>;
export const noticesEvents = [
  /** Someone looked at the conversation or answered it, so nothing that was shown of it is news any more. */
  z.object({ type: z.literal("notification.gone"), conversationId: id }),
  /** The person's devices are others than before, or one of them stopped or works again. */
  z.object({ type: z.literal("notices.devices-changed") }),
] as const;
