import type { Connection, ConnectionModel, ModelRef, ModelRoles } from "@newharness/protocol";
import { contextFacts } from "../state/context-length.ts";
import { models, nameAmong, sameModel } from "../state/models.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { MenuItem } from "../ui/popover.tsx";

export type Choice = { connection: Connection; models: ConnectionModel[] };

export const choosable = (connections: Connection[] | null): Choice[] =>
  (connections ?? []).filter((connection) => connection.enabled)
    .map((connection) => ({ connection, models: connection.models.filter((model) => model.purpose === "chat" && !model.hidden) }))
    .filter((choice) => choice.models.length > 0);

/** Whether a model can be chosen now. */
export const isChoosable = (connections: Connection[] | null, ref: ModelRef): boolean => choosable(connections).some(({ connection, models: list }) => list.some(({ id }) => sameModel(ref, { connectionId: connection.id, model: id })));

/**
 * What answers when nobody chose: the person's `own` for new chats while it can be chosen, then the main model, else the first that can chat.
 * The server decides it the same way.
 */
export function defaultModel(connections: Connection[] | null, roles: ModelRoles | null, own: ModelRef | null = null): ModelRef | null {
  if (own && isChoosable(connections, own)) return own;
  if (roles?.main) return roles.main;
  const first = choosable(connections)[0];
  return first?.models[0] ? { connectionId: first.connection.id, model: first.models[0].id } : null;
}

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
        const facts = [...contextFacts(model, model.contextByHand !== null || connection.custom.contextSize !== null), model.vision && strings.models.vision].filter(Boolean).join(", ");
        return <MenuItem key={model.id} checked={sameModel(selected, ref)} onSelect={() => onSelect(ref)}>{nameAmong(model.id, connection.models)}<small>{facts}</small></MenuItem>;
      })}
    </div>
  ));
}
