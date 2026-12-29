import { useState } from "react";
import { call } from "../state/calls.ts";
import { factory, putOrder } from "../state/factory.ts";
import { go } from "../state/route.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { useAttemptHere } from "../ui/attempt-here.tsx";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { SelectField, TextArea, TextField } from "../ui/field.tsx";

const words = strings.factory.create;

export function NewOrderDialog({ onClose }: { onClose: () => void }) {
  const lines = useStore(factory, (state) => state.lines) ?? [];
  const [chosen, setChosen] = useState("");
  const [title, setTitle] = useState("");
  const [report, setReport] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, attemptHere] = useAttemptHere();
  // One that is on is the usual one. One that was deleted meanwhile is not kept.
  const line = lines.find(({ id }) => id === chosen) ?? lines.find(({ on }) => on) ?? lines[0];
  const blocked = busy ? strings.saving : !line ? strings.factory.noLine : title.trim() && report.trim() ? null : strings.passwords.required;
  const create = async (): Promise<void> => {
    if (!line) return;
    setBusy(true);
    const order = await attemptHere(() => call("factory.create", { lineId: line.id, title: title.trim(), report: report.trim() }));
    setBusy(false);
    if (!order) return;
    putOrder(order);
    onClose();
    go({ screen: "order", id: order.id });
  };
  return (
    <Dialog wide title={strings.factory.newOrder} onClose={onClose} unsaved={title.trim() !== "" || report.trim() !== ""}>
      <form onSubmit={(event) => { event.preventDefault(); if (blocked === null) void create(); }}>
        {lines.length > 1 && <SelectField label={words.line} value={line?.id ?? ""} onChange={setChosen}>{lines.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</SelectField>}
        {line && !line.on && <p className="help">{words.off}</p>}
        <TextField label={words.title} help={words.titleHelp} value={title} onChange={setTitle} maxLength={200} autoFocus />
        <TextArea label={words.report} help={words.reportHelp} rows={10} maxLength={20_000} value={report} onChange={setReport} />
        {problem}
        <div className="dialog-actions dialog-actions-stay">
          <Button onClick={onClose}>{strings.cancel}</Button>
          <Button type="submit" look="primary" needsServer blocked={blocked}>{words.action}</Button>
        </div>
      </form>
    </Dialog>
  );
}
