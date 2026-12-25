/** What goes between the server's page and the app. The page's side of the bridge and the app's own program both use this. */

/** Everything a page can ask for. Nothing else is answered. */
export const callNames = ["state", "chooseFolder", "openFolders", "connect", "notify", "reveal", "take", "openConversation"] as const;
export type CallName = (typeof callNames)[number];
/** All that the page in the small window can ask for, and what only that one can: to show a conversation in the main window. */
export const quickCalls: readonly CallName[] = ["notify", "openConversation"];
export const mainCalls: readonly CallName[] = callNames.filter((name) => name !== "openConversation");
/** What the app tells the page by itself. `compose` only says that something waits, and the page then asks for it with `take`. */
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

/** Why something that was opened with the app did not come along. */
export type Note = "folder" | "not-a-file" | "too-large" | "too-many" | "changed" | "unreadable" | "late" | "connected" | "not-available";
/**
 * One thing that was opened with the app: a file from the person, or what a link names. It is the only way in which bytes go to the page. A file has its
 * name and never its place.
 */
export type Opened =
  | { kind: "file"; name: string; bytes: Uint8Array }
  | { kind: "text"; text: string }
  | { kind: "conversation"; id: string }
  | { kind: "note"; note: Note; /** The file it is about. */ name?: string };
