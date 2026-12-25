import type { Hook } from "@newharness/protocol";
import { useState } from "react";
import { RequestError } from "../protocol-client.ts";
import { agreeHook, readHook, type ReadHook } from "../state/hooks.ts";
import { strings } from "../strings.ts";
import { useAttemptHere } from "../ui/attempt-here.tsx";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { ActionButton, Notice } from "../ui/parts.tsx";
import { AgreeCard, hostOf } from "./agree-card.tsx";
import { TryIt } from "./try-it.tsx";

const words = strings.hooks;

/** A hook that somebody else wrote. Agreeing holds for exactly what is shown. */
export function LookDialog({ hook, read, place, onClose }: { hook: Hook; read: ReadHook; place: string; onClose: () => void }) {
  const [shown, setShown] = useState(read);
  const [again, setAgain] = useState(false);
  const [problem, attemptHere] = useAttemptHere();
  const { action } = hook;
  const agree = (): Promise<unknown> => attemptHere(async () => {
    try {
      await agreeHook(hook.id, shown.hash);
      onClose();
    } catch (error) {
      if (!(error instanceof RequestError) || error.code !== "conflict") throw error;
      setShown(await readHook(hook.id));
      setAgain(true);
    }
  });
  return (
    <Dialog wide title={hook.name} onClose={onClose}>
      <p className="help">{words.stranger(place)}</p>
      {again && <div role="alert"><Notice tone="warn">{words.readAgain}</Notice></div>}
      {hook.why && <Notice tone="error">{hook.why}</Notice>}
      <AgreeCard point={words.points[hook.point]} definition={shown.definition} files={shown.files} sendsTo={action.kind === "address" && action.content ? hostOf(action.url) : undefined}>
        {hook.unused.length > 0 && <p className="help">{words.unused(hook.unused.join(", "))}</p>}
      </AgreeCard>
      {hook.state === "ready" && <TryIt kind={action.kind} blocked={null} label={words.tryIt} prepare={async () => hook.id} />}
      {problem}
      <div className="dialog-actions dialog-actions-stay">
        <Button onClick={onClose}>{strings.close}</Button>
        {hook.state === "needs-agreement" && <ActionButton look="primary" action={agree}>{words.agree}</ActionButton>}
      </div>
    </Dialog>
  );
}
