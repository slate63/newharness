import type { Services } from "../server/services.ts";
import { type Channel, isUrgent } from "./channel.ts";
import { post } from "./post.ts";

/** A topic of an ntfy server. The topic stands in the body, so it is in no address. A later message about the same conversation takes the place of the one before. */
export const ntfyChannel = (fetchFor: Services["fetchFor"]): Channel => ({
  kind: "ntfy",
  send: (device, { title, body, link, kind, mark }, signal) => {
    const { topic, token } = device.secret;
    return post(fetchFor, device, token ? { authorization: `Bearer ${token}` } : {}, { topic, title, message: body, click: link, priority: isUrgent(kind) ? 4 : 3, sequence_id: mark }, signal);
  },
});
