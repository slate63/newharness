import type { PanelItem, Result } from "@newharness/protocol";
import { useEffect, useRef, useState } from "react";
import { Code } from "../code/code.tsx";
import { languageOfItem } from "../code/languages.ts";
import { attempt, call, explain } from "../state/calls.ts";
import { draftOf, isTooLong, itemEdits, longestEdited, textOf } from "../state/item-edits.ts";
import { openItem, panel, restoreVersion, showVersion } from "../state/panel.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button, IconButton } from "../ui/button.tsx";
import { formatWhen } from "../ui/format.ts";
import { Icon } from "../ui/icons.tsx";
import { ActionButton, CopyButton, CopyLaterButton, Loading, Notice } from "../ui/parts.tsx";
import { MenuItem, Popover } from "../ui/popover.tsx";
import { DownloadMenu } from "./download-menu.tsx";
import { DraftOffer, ItemEditor, PieceEditor } from "./item-editor.tsx";
import { ItemFrame, type Marking } from "./item-frame.tsx";
import { ItemMenu } from "./item-menu.tsx";
import { askAboutPart, MarkActions, useCanAsk } from "./mark-actions.tsx";
import type { Piece } from "./piece.ts";
import { PanelHead } from "./side-panel.tsx";

const words = strings.panel;
const editing = strings.items.edit;
/** How often the result is drawn anew while somebody types. */
const drawnEvery = 2_000;

export function ItemPanel({ conversationId }: { conversationId: string }) {
  const { items, shown, version } = useStore(panel);
  // An item that was deleted while somebody wrote in it stays until they have taken their text.
  const edited = useStore(itemEdits, (all) => (shown === null ? undefined : all[shown]));
  const item = items.find((each) => each.id === shown);
  if (!item && edited) return <Gone key={edited.item.id} item={edited.item} />;
  if (!item) return <><PanelHead><h2>{words.label}</h2></PanelHead><div className="panel-body"><p className="empty">{words.gone}</p></div></>;
  return <Item key={item.id} conversationId={conversationId} item={item} items={items} version={version} />;
}

function Gone({ item }: { item: PanelItem }) {
  return (
    <>
      <PanelHead><h2 title={item.title}>{item.title || words.untitled}</h2></PanelHead>
      <div className="item-bar"><span className="item-type">{words.types[item.type]}</span><span className="item-actions"><CopyButton text={textOf(item.id)} label={editing.copyText} /></span></div>
      <ItemEditor item={item} grid={item.type === "sheet" ? {} : undefined} />
    </>
  );
}

function Item({ conversationId, item, items, version }: { conversationId: string; item: PanelItem; items: PanelItem[]; version: number | null }) {
  const [source, setSource] = useState(false);
  const [reloads, setReloads] = useState(0);
  // Text that was left unsaved goes on in the editor.
  const isHeld = useStore(itemEdits, (all) => all[item.id] !== undefined);
  const [isEditing, setIsEditing] = useState(isHeld && item.type !== "sheet");
  const [hasDraft, setHasDraft] = useState(() => draftOf(item.id) !== null);
  const tooLong = useTooLong(item);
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
  const isOpen = isEditing && isNewest;
  const editBlock = !isNewest ? editing.earlier : hasDraft ? editing.chooseFirst : tooLong ? editing.tooLong : null;
  /** A sheet is written in as it stands, without pressing anything first. */
  const isGrid = type === "sheet" && !isOpen && !source && editBlock === null;
  const [piece, setPiece] = useState<(Piece & { key: number }) | null>(null);
  const [wantsPoint, setWantsPoint] = useState(false);
  /** The frame that was there when a passage was opened below it. It stays, or each saved version would lead back to the top. */
  const [kept, setKept] = useState<string | null>(null);
  const isDrawn = isNewest && !isOpen && !isGrid && !source;
  // Its place is known only as long as it is open.
  if (piece && !isDrawn) setPiece(null);
  if (wantsPoint && !isDrawn) setWantsPoint(false);
  if (kept !== null && !isDrawn) setKept(null);
  const edit = (): void => { setSource(false); setIsEditing(true); };
  const hasBlocks = type === "markdown" || type === "slides";
  const canAsk = useCanAsk(item);
  const canPoint = isDrawn && (hasBlocks || (type === "html" && canAsk));
  const isPointing = canPoint && wantsPoint;
  const endPointing = (): void => setWantsPoint(false);
  useEscape(isPointing, endPointing);
  const frameKey = (isNewest ? kept : null) ?? `${number}-${reloads}`;
  const marking = (canEdit: boolean): Marking => ({
    isPointing, onEnd: endPointing, onPointed: (part, hash) => askAboutPart(item, part, hash),
    ...(hasBlocks && { actions: (marked) => <MarkActions item={item} marked={marked} onAsked={endPointing} edit={canEdit ? { blocked: editBlock, open: (next) => { setKept(frameKey); setPiece({ ...next, key: (piece?.key ?? 0) + 1 }); endPointing(); } } : undefined} /> }),
  });
  const drawn = useAtMostEvery(current?.hash ?? "", drawnEvery);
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
          {isOpen ? <Button small look="quiet" icon="check" hint={editing.doneHint} onClick={() => setIsEditing(false)}>{editing.done}</Button> : (
            <>
              {type !== "sheet" && <Button small look="quiet" icon="edit" needsServer blocked={editBlock} onClick={edit}>{strings.edit}</Button>}
              {canPoint && <IconButton small icon="point" label={strings.items.marking.point} aria-pressed={isPointing} needsServer onClick={() => setWantsPoint(!isPointing)} />}
              <Button small look="quiet" aria-pressed={source} onClick={() => setSource(!source)}>{source ? words.showItem : words.showSource}</Button>
            </>
          )}
          <CopyLaterButton label={words.copy} load={async () => (isOpen || isGrid || piece ? textOf(id) : (await call("panel.content", params)).content)} />
          <DownloadMenu item={item} params={{ conversationId, id, ...(!isNewest && number !== undefined && { version: number }) }} />
          <IconButton small icon="retry" label={words.reload} needsServer onClick={() => { setKept(null); setReloads(reloads + 1); }} />
          <ItemMenu item={item} version={isNewest ? undefined : number} onEditAsText={type === "sheet" && !isOpen ? edit : undefined} editBlock={editBlock} onCleared={() => { setKept(null); setReloads(reloads + 1); }} />
        </span>
      </div>
      {!isNewest && number !== undefined && (
        <Notice action={<ActionButton small action={() => attempt(() => restoreVersion(conversationId, id, number))}>{words.restore}</ActionButton>}>{words.earlier(current ? formatWhen(current.at) : "")}</Notice>
      )}
      {hasDraft && isNewest && <DraftOffer item={item} onUse={() => { setHasDraft(false); if (type !== "sheet") edit(); }} onDone={() => setHasDraft(false)} />}
      {/* A new key gives every version a frame of its own, so nothing is left over from the one before. Beside the editor the one before stays until the next is drawn. */}
      {isOpen ? <ItemEditor item={item} result={<ItemFrame key={reloads} params={{ conversationId, id }} type={type} title={title} hash={drawn} marking={marking(false)} />} />
        : isGrid ? <ItemEditor key={reloads} item={item} grid={{ onEditAsText: edit }} />
        : source ? <Source key={`${number}-${reloads}`} params={params} hash={current?.hash} language={languageOfItem(item)} /> : (
          <>
            <ItemFrame key={frameKey} params={isNewest ? { conversationId, id } : params} type={type} title={title} hash={piece ? drawn : current?.hash} marking={isNewest ? marking(true) : undefined} />
            {piece && <PieceEditor key={piece.key} item={item} piece={piece} onDone={() => setPiece(null)} />}
          </>
        )}
    </>
  );
}

/** Escape ends something wherever the focus is, before it closes the panel. A frame has to say so itself. */
function useEscape(isOn: boolean, end: () => void): void {
  const ended = useRef(end);
  useEffect(() => { ended.current = end; });
  useEffect(() => {
    if (!isOn) return;
    const listen = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      event.stopPropagation();
      ended.current();
    };
    document.addEventListener("keydown", listen, { capture: true });
    return () => document.removeEventListener("keydown", listen, { capture: true });
  }, [isOn]);
}

/** The item's text, put into the page as text with colours and nothing else. */
function Source({ params, hash, language }: { params: { conversationId: string; id: string; version?: number }; /** The same version gets another one while the person goes on with it. */ hash: string | undefined; language: string }) {
  const [state, setState] = useState<{ content: Result<"panel.content"> | null; problem: string | null }>({ content: null, problem: null });
  const { conversationId, id, version } = params;
  useEffect(() => {
    let wanted = true;
    call("panel.content", { conversationId, id, ...(version !== undefined && { version }) }).then((content) => wanted && setState({ content, problem: null }), (error: unknown) => wanted && setState({ content: null, problem: explain(error) }));
    return () => {
      wanted = false;
    };
  }, [conversationId, id, version, hash]);
  if (state.problem) return <Notice tone="error">{state.problem}</Notice>;
  return state.content ? <pre className="item-source" tabIndex={0} aria-label={words.showSource}><code><Code text={state.content.content} language={language} /></code></pre> : <Loading />;
}

/** Its size says so for nearly every item. Only for one near the limit its characters are counted. */
function useTooLong(item: PanelItem): boolean {
  const [isLong, setIsLong] = useState(false);
  const isNear = item.bytes > longestEdited;
  const latest = useRef(item);
  useEffect(() => { latest.current = item; });
  useEffect(() => {
    if (!isNear) return;
    let isWanted = true;
    void attempt(() => isTooLong(latest.current), () => undefined).then((found) => { if (isWanted) setIsLong(found ?? false); });
    return () => { isWanted = false; };
  }, [isNear, item.id, item.bytes]);
  return isNear && isLong;
}

/** The newest value, but never a new one sooner than this after the last. */
function useAtMostEvery(value: string, milliseconds: number): string {
  const [shown, setShown] = useState(value);
  const last = useRef(0);
  useEffect(() => {
    if (value === shown) return;
    const timer = setTimeout(() => { last.current = Date.now(); setShown(value); }, Math.max(0, last.current + milliseconds - Date.now()));
    return () => clearTimeout(timer);
  }, [value, shown, milliseconds]);
  return shown;
}
