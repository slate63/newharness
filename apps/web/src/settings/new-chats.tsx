import { ReasoningEffort, type UserSettings } from "@newharness/protocol";
import { useState } from "react";
import { choosable, isChoosable } from "../conversation/model-menu.tsx";
import { OwnModelAway } from "../conversation/own-default.tsx";
import { attempt } from "../state/calls.ts";
import { modelLabel, models, nameAmong } from "../state/models.ts";
import { preferences, updatePreferences } from "../state/preferences.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { SelectField } from "../ui/field.tsx";
import { decode, encode } from "./model-settings.tsx";

const words = strings.chats;

/** The model and the effort this person's new chats and new agent work begin with. */
export function NewChats() {
  const saved = useStore(preferences, ({ settings }) => settings?.newChat);
  // What was picked, until the server has it. The two are saved together, so a second choice builds on the first.
  const [picked, setPicked] = useState<UserSettings["newChat"] | null>(null);
  const own = picked ?? saved;
  const connections = useStore(models, (state) => state.connections);
  if (!own || !connections) return null;
  const save = (change: Partial<UserSettings["newChat"]>): void => {
    const newChat = { ...own, ...change };
    setPicked(newChat);
    void attempt(() => updatePreferences({ newChat })).finally(() => setPicked((now) => (now === newChat ? null : now)));
  };
  return (
    <>
      <SelectField label={words.ownModel} help={words.ownModelHelp} value={encode(own.model)} onChange={(value) => save({ model: decode(value) })}>
        <option value="">{words.mainModel}</option>
        {own.model && !isChoosable(connections, own.model) && <option value={encode(own.model)}>{words.away(modelLabel(own.model))}</option>}
        {choosable(connections).map(({ connection, models: list }) => (
          <optgroup key={connection.id} label={`${connection.name}, ${strings.chat.runsOn(connection.machine)}`}>
            {list.map(({ id }) => <option key={id} value={encode({ connectionId: connection.id, model: id })}>{nameAmong(id, connection.models)}</option>)}
          </optgroup>
        ))}
      </SelectField>
      <OwnModelAway />
      <SelectField label={words.ownEffort} help={words.ownEffortHelp} value={own.effort ?? ""} onChange={(value) => save({ effort: value === "" ? null : ReasoningEffort.parse(value) })}>
        <option value="">{words.usualEffort}</option>
        {ReasoningEffort.options.map((effort) => <option key={effort} value={effort}>{strings.chat.efforts[effort]}</option>)}
      </SelectField>
    </>
  );
}
