/** What goes between the server's page and the app. The page's side of the bridge and the app's own program both use this. */

/** Everything a page can ask for. Nothing else is answered. */
export const callNames = ["state", "chooseFolder", "openFolders", "connect", "notify", "reveal"] as const;
export type CallName = (typeof callNames)[number];
/** What the app tells the page by itself. */
export const eventNames = ["open", "compose", "state"] as const;
export type EventName = (typeof eventNames)[number];

/** Why a call was not carried out. The page gets this word and no more, so that no message of the system reaches it. */
export type Problem = "refused" | "too-often" | "already-open" | "not-available" | "failed";
export type Answer = { value: unknown } | { problem: Problem };

/** What the app does in the browser's place, by the names that the protocol has for it. `link-folder` belongs here once the app can link one. */
export const offers: readonly string[] = ["notify"];

/** No text of any call is longer. */
export const longestText = 2000;
/** So many calls of a page can wait for their answers at once. */
export const mostWaiting = 20;
