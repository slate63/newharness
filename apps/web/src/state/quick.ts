import { desktop } from "../desktop-bridge.ts";
import { getSession } from "../protocol-client.ts";
import { strings } from "../strings.ts";
import { attempt } from "./calls.ts";
import { go, goInstead, routeAddress } from "./route.ts";
import { onLeft, onOpened, session, start } from "./session.ts";
import { showToast } from "./toasts.ts";

/** Whether this page is the small one, with only a message box and the reply. The desktop app opens it with a key, and in a browser it is an address like any other. */
export const isQuick = (): boolean => new URLSearchParams(location.search).get("view") === "quick";

/** Shows a conversation in the app's main window, or in a browser in a tab of its own. The small page is then free for the next question. */
export const openInWindow = (id: string): Promise<unknown> => attempt(async () => {
  const app = desktop();
  if (app && !(await app.openConversation(id))) return showToast("error", strings.quick.notOpened);
  // A browser that opens no tab shows it here.
  if (!app && !window.open(`/${routeAddress({ screen: "conversation", id })}`, "_blank")) return go({ screen: "conversation", id });
  go({ screen: "new" });
});

/**
 * The small page stays while its window is hidden, so the person may sign in again in another one. Each page says when it is signed in, and no more
 * than that. A small one that is at the sign-in form then asks the server.
 */
export function watchQuick(): void {
  const signedIn = new BroadcastChannel("signed-in");
  onOpened(() => signedIn.postMessage(null));
  if (!isQuick()) return;
  // Whoever signs in next begins with an empty box, and not at the chat of the one before.
  onLeft(() => goInstead({ screen: "new" }));
  signedIn.addEventListener("message", () => {
    if (session.get().phase !== "signed-out") return;
    getSession().then(({ state }) => { if (state === "signed-in" && session.get().phase === "signed-out") void start(); }, () => undefined);
  });
}
