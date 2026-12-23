import type { PanelItem } from "@newharness/protocol";
import { useState } from "react";
import { useKeepPlace } from "../files/keep-place.tsx";
import { attempt, call } from "../state/calls.ts";
import { conversations } from "../state/conversations.ts";
import { saveNow } from "../state/item-edits.ts";
import { serverInfo } from "../state/server-info.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { SelectField } from "../ui/field.tsx";
import { ActionButton, Notice } from "../ui/parts.tsx";
import { isServerFormat, waysOf } from "./download-ways.ts";
import { picturesFor } from "./hidden-frame.ts";
import { paperFor } from "./paper.ts";

const words = strings.items.keep;

/** Puts an item as a file where it outlives the chat. Only what the server can write itself is offered. */
export function KeepItemDialog({ item: { id, conversationId, title, type }, onClose }: { item: PanelItem; onClose: () => void }) {
  const isIncognito = useStore(conversations, (state) => state.byId[conversationId]?.incognito);
  const made = useStore(serverInfo, ({ info }) => info?.exports) ?? [];
  const ways = waysOf(type, made, []);
  const [chosen, setChosen] = useState<string | null>(null);
  const way = ways.find((each) => each.way === chosen) ?? ways[0];
  const { place, target, fields } = useKeepPlace(conversationId);
  const keep = (): Promise<unknown> => attempt(async () => {
    if (!target || !way) return;
    await saveNow(id);
    const format = isServerFormat(way.way) ? way.way : "source";
    const { name, lost } = await call("panel.keep", { conversationId, id, format, paper: paperFor(navigator.language), to: target.to, ...await picturesFor({ conversationId, id }, format) });
    onClose();
    showToast("info", [words.kept(name, target.called), ...lost].join(" "));
  });
  return (
    <Dialog title={words.title(title || strings.panel.untitled)} onClose={onClose} unsaved={false}>
      {!place ? <Notice>{strings.files.nowhere}</Notice> : (
        <>
          <p className="help">{words.help}</p>
          {isIncognito && <p>{words.fromIncognito}</p>}
          {ways.length > 1 && way && <SelectField label={words.kind} value={way.way} onChange={setChosen}>{ways.map((each) => <option key={each.way} value={each.way}>{each.name}</option>)}</SelectField>}
          {fields}
        </>
      )}
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        {place && <ActionButton look="primary" busyLabel={strings.items.download.making} action={keep}>{strings.files.keep}</ActionButton>}
      </div>
    </Dialog>
  );
}
