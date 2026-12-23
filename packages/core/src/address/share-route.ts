import { discard } from "../server/body.ts";
import type { Route } from "../server/http.ts";

/**
 * `POST /share`: where a phone sends what somebody shares with the installed app. The service worker takes it before it leaves the phone. It comes
 * here only when there is no worker, or from a page elsewhere, so nothing of it is looked at or kept.
 */
export const shareRoute: Route = async (request, response, url) => {
  if (url.pathname !== "/share" || request.method !== "POST") return false;
  discard(request);
  response.writeHead(303, { location: "/#/new", "cache-control": "no-store", "content-length": 0 }).end();
  return true;
};
