import type { WorkOrder } from "@newharness/protocol";
import { useState } from "react";
import { call } from "../state/calls.ts";
import { putOrder } from "../state/factory.ts";
import { strings } from "../strings.ts";
import { useAttemptHere } from "../ui/attempt-here.tsx";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { TextArea } from "../ui/field.tsx";

const words = strings.factory;
const inCopy: readonly WorkOrder["state"][] = ["reproduce", "repair", "clean"];

export function TurnDownDialog({ order: { id, number, state, asks, workspaceId }, onClose }: { order: WorkOrder; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, attemptHere] = useAttemptHere();
  const blocked = busy ? strings.saving : reason.trim() ? null : strings.passwords.required;
  const turnDown = async (): Promise<void> => {
    setBusy(true);
    const order = await attemptHere(() => call("factory.turnDown", { id, reason: reason.trim() }));
    setBusy(false);
    if (!order) return;
    putOrder(order);
    onClose();
  };
  return (
    <Dialog title={words.turnDownTitle(number)} onClose={onClose}>
      <form onSubmit={(event) => { event.preventDefault(); if (blocked === null) void turnDown(); }}>
        <TextArea label={words.reason} help={words.reasonHelp} rows={3} maxLength={1000} value={reason} onChange={setReason} data-autofocus />
        {asks === null && inCopy.includes(state) ? <p>{words.unfinished}</p> : workspaceId !== null && <p>{words.copyGoes}</p>}
        {problem}
        <div className="dialog-actions">
          <Button onClick={onClose}>{strings.cancel}</Button>
          <Button type="submit" look="danger" needsServer blocked={blocked}>{words.turnDown}</Button>
        </div>
      </form>
    </Dialog>
  );
}
