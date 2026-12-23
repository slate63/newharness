import type { Services } from "../server/services.ts";
import { type Channel, isUrgent } from "./channel.ts";
import { post } from "./post.ts";

/** Any address that takes JSON. Gotify reads title, message and priority as they are. */
export const webhookChannel = (fetchFor: Services["fetchFor"]): Channel => ({
  kind: "webhook",
  send: (device, { title, body, link, kind, at }, signal) => {
    const { header } = device.secret;
    return post(fetchFor, device, header ? { [header.name]: header.value } : {}, { title, message: body, priority: isUrgent(kind) ? 8 : 5, link, kind, at }, signal);
  },
});
