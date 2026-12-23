import { ReasoningEffort, type UserSettings } from "@newharness/protocol";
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
  const own = useStore(preferences, ({ settings }) => settings?.newChat);
  const connections = useStore(models, (state) => state.connections);
  if (!own || !connections) return null;
  const save = (change: Partial<UserSettings["newChat"]>): void => void attempt(() => updatePreferences({ newChat: { ...own, ...change } }));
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
