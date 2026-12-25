import type { NoticeKind } from "@newharness/protocol";
import { mustAddFactor } from "../server/dispatch.ts";
import type { Services } from "../server/services.ts";
import type { DeviceRow } from "./devices.ts";

/** What a device is sent. All of it is plain text. */
export type Message = {
  title: string; body: string; link: string; kind: NoticeKind | "test"; conversationId: string | null;
  /** First 32 hex characters of the SHA-256 of the conversation's id, or of the notice's id when there is no conversation. */
  mark: string; at: string;
  /** The conversation, or the notice when there is none. A page marks its own notifications with the same, so one browser never shows both. */
  tag: string;
};
export type Sent = { ok: true } | {
  ok: false; status: number | null; problem: string;
  /** The device is there no more, so it is removed. */
  gone?: boolean;
  /** Another try cannot help, so the device pauses at once. */
  pause?: boolean;
};
/** One way of telling a person who has no page open. */
export type Channel = { kind: DeviceRow["kind"]; send: (device: DeviceRow, message: Message, signal: AbortSignal) => Promise<Sent> };
export type Channels = Map<Channel["kind"], Channel>;
/** Work stands still until the person answers. */
export const isUrgent = (kind: Message["kind"]): boolean => kind === "question" || kind === "approval";
export const noAnswer = "It did not work: there was no answer within 10 seconds.";

/**
 * The only way to a channel. Asks first, and at that moment, whether the person may still be told: nothing leaves for an account that is disabled, or
 * that has yet to add the second factor this server requires. Nothing was sent then, and the answer is undefined.
 */
export async function sendTo(s: Services, channel: Channel, device: DeviceRow, message: Message, signal: AbortSignal): Promise<Sent | undefined> {
  const user = s.accounts.user(device.userId);
  return !user || user.disabled || mustAddFactor(s, user.id) ? undefined : channel.send(device, message, signal);
}
