import { openItem, panel } from "../state/panel.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Icon } from "../ui/icons.tsx";

const words = strings.panel;

/** The result of the model's panel tool: opens the item at the version it made. */
export function PanelCard({ itemId, version, title }: { itemId: string; version: number | null; title: string }) {
  const item = useStore(panel, (state) => state.items.find((each) => each.id === itemId));
  const open = useStore(panel, (state) => state.shown === itemId);
  const name = item?.title || title || words.untitled;
  const facts = [item && words.types[item.type], version !== null && words.versionOnly(version)].filter(Boolean).join(", ");
  return (
    <button type="button" className={open ? "panel-card panel-card-open" : "panel-card"} onClick={() => openItem(itemId, version)}>
      <Icon name="panel" />
      <span><strong>{name}</strong><small>{facts}</small></span>
      <span className="panel-card-open-word">{strings.open}</span>
    </button>
  );
}
