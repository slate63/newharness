import type { PanelItem, Result } from "@newharness/protocol";
import { useEffect, useState } from "react";
import { Code } from "../code/code.tsx";
import { languageOfItem } from "../code/languages.ts";
import { saveTicket, useHostBlock } from "../host.ts";
import { attempt, call, explain } from "../state/calls.ts";
import { openItem, panel, restoreVersion, showVersion } from "../state/panel.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button, IconButton } from "../ui/button.tsx";
import { formatWhen } from "../ui/format.ts";
import { Icon } from "../ui/icons.tsx";
import { ActionButton, CopyLaterButton, Loading, Notice } from "../ui/parts.tsx";
import { MenuItem, Popover } from "../ui/popover.tsx";
import { ItemFrame } from "./item-frame.tsx";
import { PanelHead } from "./side-panel.tsx";

const words = strings.panel;

export function ItemPanel({ conversationId }: { conversationId: string }) {
  const { items, shown, version } = useStore(panel);
  const item = items.find((each) => each.id === shown);
  if (!item) return <><PanelHead><h2>{words.label}</h2></PanelHead><div className="panel-body"><p className="empty">{words.gone}</p></div></>;
  return <Item key={item.id} conversationId={conversationId} item={item} items={items} version={version} />;
}

function Item({ conversationId, item, items, version }: { conversationId: string; item: PanelItem; items: PanelItem[]; version: number | null }) {
  const [source, setSource] = useState(false);
  const [reloads, setReloads] = useState(0);
  const noSaving = useHostBlock("save-file");
  const { id, type, versions, language } = item;
  const title = item.title || words.untitled;
  const found = version === null ? -1 : versions.findIndex((each) => each.number === version);
  const index = found < 0 ? versions.length - 1 : found;
  const current = versions[index];
  const number = current?.number;
  const isNewest = index === versions.length - 1;
  const step = (offset: number) => () => {
    const next = versions[index + offset];
    if (next) showVersion(index + offset === versions.length - 1 ? null : next.number);
  };
  const params = { conversationId, id, ...(number !== undefined && { version: number }) };
  return (
    <>
      <PanelHead>
        {items.length > 1 ? (
          <h2>
            <Popover menu label={words.items} button={{ look: "quiet", small: true, className: "item-menu", "aria-label": words.choose(title), children: <><span className="picker-text">{title}</span><Icon name="chevronDown" size={14} /></> }}>
              {(close) => items.map((each) => <MenuItem key={each.id} checked={each.id === id} onSelect={() => { close(); openItem(each.id, null); }}>{each.title || words.untitled}<small>{words.types[each.type]}, {formatWhen(each.updatedAt)}</small></MenuItem>)}
            </Popover>
          </h2>
        ) : <h2 title={title}>{title}</h2>}
      </PanelHead>
      <div className="item-bar">
        <span className="item-type">{words.types[type]}{language && type === "code" && `, ${language}`}</span>
        {versions.length > 1 && (
          <span className="switcher" role="group" aria-label={words.versions}>
            <IconButton small icon="chevronLeft" label={words.older} blocked={index === 0 ? words.oldest : null} onClick={step(-1)} />
            <span role="status">{words.version(index + 1, versions.length)}</span>
            <IconButton small icon="chevronRight" label={words.newer} blocked={isNewest ? words.newest : null} onClick={step(1)} />
          </span>
        )}
        <span className="item-actions">
          <Button small look="quiet" aria-pressed={source} onClick={() => setSource(!source)}>{source ? words.showItem : words.showSource}</Button>
          <CopyLaterButton label={words.copy} load={async () => (await call("panel.content", params)).content} />
          <IconButton small icon="down" label={words.download} needsServer blocked={noSaving} onClick={() => void attempt(async () => saveTicket((await call("panel.download", params)).ticket))} />
          <IconButton small icon="retry" label={words.reload} needsServer onClick={() => setReloads(reloads + 1)} />
        </span>
      </div>
      {!isNewest && number !== undefined && (
        <Notice action={<ActionButton small action={() => attempt(() => restoreVersion(conversationId, id, number))}>{words.restore}</ActionButton>}>{words.earlier(current ? formatWhen(current.at) : "")}</Notice>
      )}
      {/* A new key gives every version a frame of its own, so nothing is left over from the one before. */}
      {source ? <Source key={`${number}-${reloads}`} params={params} language={languageOfItem(item)} /> : <ItemFrame key={`${number}-${reloads}`} params={params} type={type} title={title} />}
    </>
  );
}

/** The item's text, put into the page as text with colours and nothing else. */
function Source({ params, language }: { params: { conversationId: string; id: string; version?: number }; language: string }) {
  const [state, setState] = useState<{ content: Result<"panel.content"> | null; problem: string | null }>({ content: null, problem: null });
  const { conversationId, id, version } = params;
  useEffect(() => {
    let wanted = true;
    call("panel.content", { conversationId, id, ...(version !== undefined && { version }) }).then((content) => wanted && setState({ content, problem: null }), (error: unknown) => wanted && setState({ content: null, problem: explain(error) }));
    return () => {
      wanted = false;
    };
  }, [conversationId, id, version]);
  if (state.problem) return <Notice tone="error">{state.problem}</Notice>;
  return state.content ? <pre className="item-source" tabIndex={0} aria-label={words.showSource}><code><Code text={state.content.content} language={language} /></code></pre> : <Loading />;
}
