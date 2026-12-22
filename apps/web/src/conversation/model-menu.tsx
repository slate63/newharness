import type { Connection, ConnectionModel, ModelRef } from "@newharness/protocol";
import { models, sameModel, shortModelName } from "../state/models.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { formatWindow } from "../ui/format.ts";
import { MenuItem } from "../ui/popover.tsx";

export type Choice = { connection: Connection; models: ConnectionModel[] };

export const choosable = (connections: Connection[] | null): Choice[] =>
  (connections ?? []).filter((connection) => connection.enabled)
    .map((connection) => ({ connection, models: connection.models.filter((model) => model.purpose === "chat" && !model.hidden) }))
    .filter((choice) => choice.models.length > 0);

/** The items of a model menu, grouped by connection, each group naming the machine that receives the text. */
export function ModelMenu({ selected, onSelect }: { selected: ModelRef | null; onSelect: (ref: ModelRef) => void }) {
  const connections = useStore(models, (state) => state.connections);
  const choices = choosable(connections);
  if (choices.length === 0) return <p className="empty">{strings.chat.noModels}</p>;
  return choices.map(({ connection, models: list }) => (
    <div key={connection.id} role="group" aria-label={`${connection.name}, ${strings.chat.runsOn(connection.machine)}`}>
      <p className="menu-group">{connection.name}<small>{connection.problem ?? strings.chat.runsOn(connection.machine)}</small></p>
      {list.map((model) => {
        const ref = { connectionId: connection.id, model: model.id };
        const facts = [
          model.contextSize && `${strings.models.window} ${formatWindow(model.contextSize)}`, model.vision && strings.models.vision,
          model.fit ? strings.models.fit[model.fit.label] : !model.measured && strings.models.fit["not measured"],
        ].filter(Boolean).join(", ");
        return <MenuItem key={model.id} checked={sameModel(selected, ref)} onSelect={() => onSelect(ref)}>{shortModelName(model.id)}<small>{facts}</small></MenuItem>;
      })}
    </div>
  ));
}
