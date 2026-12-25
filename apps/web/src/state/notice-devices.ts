import type { Result } from "@newharness/protocol";
import { attempt, call } from "./calls.ts";
import { onLeft, onOpened, onPushed } from "./session.ts";
import { createStore } from "./store.ts";

/** Where this person is told when no page of theirs is in use. Null until a screen asked for it. */
export const noticeDevices = createStore<Result<"notices.devices"> | null>(null);
onLeft(() => noticeDevices.set(null));

export const loadNoticeDevices = async (): Promise<void> => noticeDevices.set(await call("notices.devices", {}));
/** Nobody asked for this here, so nobody is told when it fails. */
const again = (): void => { if (noticeDevices.get()) void attempt(loadNoticeDevices, () => undefined); };
onPushed((event) => { if (event.type === "notices.devices-changed") again(); });
onOpened(again);

type NoticeServer = Result<"notices.server">;
/** What notifications may use. Only an administrator can ask for it. */
export const noticeServer = createStore<NoticeServer | null>(null);
onLeft(() => noticeServer.set(null));

export const loadNoticeServer = async (): Promise<void> => noticeServer.set(await call("notices.server", {}));
/** The whole of it is saved, so it is read right before: another administrator may have changed it. */
export async function changeNoticeServer(change: (now: NoticeServer) => NoticeServer): Promise<true> {
  await call("notices.setServer", change(await call("notices.server", {})));
  await loadNoticeServer();
  // It says there too whether this browser can be told.
  again();
  return true;
}
