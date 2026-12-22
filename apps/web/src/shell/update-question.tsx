import { useEffect, useState } from "react";
import { attempt, call } from "../state/calls.ts";
import { useFeature, useIsAdministrator } from "../state/server-info.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { IconButton } from "../ui/button.tsx";
import { ActionButton, Notice } from "../ui/parts.tsx";

const words = strings.server;
const askedKey = "newharness.asked-updates";

function wasAsked(): boolean {
  try {
    return localStorage.getItem(askedKey) !== null;
  } catch {
    return false;
  }
}

/** Asked once, of the administrator. Closing it without an answer leaves the check off; it can be changed in Server settings. */
export function UpdateQuestion() {
  const exists = useFeature("update-check");
  const administrator = useIsAdministrator() && exists;
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!administrator || wasAsked()) return;
    let wanted = true;
    // Failing to ask is no reason to bother anyone.
    call("server.settings", {}).then((settings) => wanted && setOpen(settings.updateCheck === null), () => undefined);
    return () => {
      wanted = false;
    };
  }, [administrator]);
  const close = (): void => {
    setOpen(false);
    try {
      localStorage.setItem(askedKey, "1");
    } catch {
      // Storage may be switched off; the question then comes back next time.
    }
  };
  const answer = (updateCheck: boolean) => (): Promise<unknown> =>
    attempt(async () => {
      await call("server.updateSettings", { updateCheck });
      close();
      showToast("info", updateCheck ? words.updatesOn : words.updatesOff);
    });
  if (!open) return null;
  return (
    <section className="question-bar" aria-label={words.updates}>
      <Notice action={<span className="row-actions"><ActionButton small action={answer(true)}>{strings.yes}</ActionButton><ActionButton small action={answer(false)}>{strings.no}</ActionButton><IconButton small icon="close" label={words.updatesLater} onClick={close} /></span>}>
        <strong>{words.updatesQuestion}</strong> {words.updatesHelp}
      </Notice>
    </section>
  );
}
