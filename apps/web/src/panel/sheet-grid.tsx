import { applyChanges, changeCell, type Column, evaluate, insertColumn, insertRow, parseSheet, removeColumn, removeRow, type Sheet, type TextChange, type Value, valueText } from "@newharness/documents";
import { type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { EditorChange, EditorHandle } from "../editor/text-editor.tsx";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import "../styles/sheet.css";
import { Button, IconButton } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { SelectField, TextField } from "../ui/field.tsx";
import { Icon } from "../ui/icons.tsx";
import { copyText, Notice } from "../ui/parts.tsx";
import { MenuItem, Popover } from "../ui/popover.tsx";
import { type Place, stepFor } from "./grid-keys.ts";
import { GridRow, isTick, type OpenCell } from "./grid-row.tsx";
import { type CellPlace, decimalSign, fieldFor, headingOf, inOrder, numberTyped, placeAfter, rowOfLine, type Sorting, undoing } from "./grid-text.ts";

const words = strings.items.grid;
/** What the reader of sheets takes in. */
const mostRows = 5_000;
const mostColumns = 60;
/** Rows drawn above and below those in view, so that scrolling meets no gap. */
const spare = 8;
const step = 4;
const mostUndone = 200;
const kinds = ["text", "number", "date", "yes/no", "choice"] as const satisfies Column["kind"][];

const today = (): string => { const now = new Date(); return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10); };
/** The name of a column in formulas, such as A or AB. */
const letters = (column: number): string => (column < 26 ? "" : letters(Math.floor(column / 26) - 1)) + String.fromCharCode(65 + (column % 26));
const rawOf = (sheet: Sheet, { row, column }: Place): string => sheet.rows[row]?.[column] ?? "";

/** Wide enough for what most cells hold, within bounds. */
function widthsOf({ columns }: Sheet, values: Value[][]): CSSProperties {
  const some = values.slice(0, 500);
  const widths = columns.map(({ name, kind }, column) => {
    const longest = some.reduce((most, row) => Math.max(most, valueText(row[column] ?? { kind: "empty" }).length), 0);
    const width = Math.min(Math.max(name.length + 7, longest + 3, kind === "date" ? 18 : 9), 36);
    // On a phone the first column stays in place, and any other has to fit beside it.
    return `min(${width}ch, ${column === 0 ? 40 : 55}vw)`;
  });
  return { "--sheet-columns": widths.join(" "), "--sheet-first": widths[0], "--sheet-width": `calc(var(--sheet-number) + ${widths.join(" + ")})` } as CSSProperties;
}

/**
 * A sheet as cells that are written in. Like the text editor it begins with `text` and then goes its own way; what comes from elsewhere is brought in with `handle`.
 * Cells hold text from anywhere, and are only ever put into the page as text.
 */
export function SheetGrid({ text: begin, label, readOnly = null, aside, handle, onChange, onEditAsText }: {
  text: string; label: string; /** Why nothing can be changed. */ readOnly?: string | null; /** Stands at the end of the bar. */ aside?: ReactNode;
  handle?: Ref<EditorHandle>; onChange: (change: EditorChange) => void; onEditAsText?: (() => void) | undefined;
}) {
  const [text, setText] = useState(begin);
  const now = useRef(begin);
  const [place, setPlace] = useState<CellPlace>({ sheet: 0, row: 0, column: 0 });
  const placeNow = useRef(place);
  const [cell, setCell] = useState<OpenCell | null>(null);
  const cellNow = useRef<OpenCell | null>(null);
  const [sorting, setSorting] = useState<Sorting | null>(null);
  const undos = useRef<{ changes: TextChange[]; place: CellPlace }[]>([]);
  const [canUndo, setCanUndo] = useState(false);
  const [newColumn, setNewColumn] = useState<number | null>(null);
  const [grid, setGrid] = useState<HTMLDivElement | null>(null);
  /** Whether the cell under the pointer had the focus already. Then a click opens it, and so does a double click on any cell. */
  const pressed = useRef(false);
  const wantsFocus = useRef(false);
  const [, setTurn] = useState(0);
  const isReadOnly = readOnly !== null;

  const { sheets, problems } = useMemo(() => parseSheet(text), [text]);
  const index = Math.min(place.sheet, Math.max(0, sheets.length - 1));
  const sheet = sheets[index];
  const values = useMemo(() => (sheet ? evaluate(sheet, { today: today() }) : []), [sheet]);
  const order = useMemo(() => inOrder(values, sorting), [values, sorting]);
  const widths = useMemo(() => (sheet ? widthsOf(sheet, values) : {}), [sheet, values]);
  const rows = sheet?.rows.length ?? 0;
  const columns = sheet?.columns ?? [];
  /** The cell with the focus, by its place in the text and by its place on the screen. */
  const active: Place = { row: Math.min(place.row, rows - 1), column: Math.min(place.column, Math.max(0, columns.length - 1)) };
  const at: Place = { row: active.row < 0 ? -1 : order.indexOf(active.row), column: active.column };

  function move(to: CellPlace, focus: boolean): void {
    placeNow.current = to;
    setPlace(to);
    if (!focus) return;
    wantsFocus.current = true;
    setTurn((turn) => turn + 1);
  }
  const moveTo = (to: Place, focus = true): void => move({ sheet: index, row: to.row, column: to.column }, focus);
  function open(next: OpenCell | null): void {
    cellNow.current = next;
    setCell(next);
  }

  function change(changes: TextChange[], isUndo = false): void {
    if (isReadOnly || !changes.length) return;
    if (!isUndo) undos.current = [...undos.current.slice(1 - mostUndone), { changes: undoing(now.current, changes), place: placeNow.current }];
    setCanUndo(undos.current.length > 0);
    now.current = applyChanges(now.current, changes);
    setText(now.current);
    onChange({ text: now.current, changes });
  }
  const write = (value: string): void => change([changeCell(now.current, placeNow.current, value)]);
  function undo(): void {
    const last = undos.current.pop();
    if (!last) return;
    change(last.changes, true);
    move(last.place, true);
  }

  /** Puts what is in the open cell into the text, and says whether that changed anything. The cell stays open. */
  function keep(isWanted = true): boolean {
    const current = cellNow.current;
    if (!current) return false;
    const { as, was, written, draft } = current;
    const value = !isWanted || draft === null || draft === was ? was : as === "number" ? numberTyped(draft, decimalSign()) : draft;
    if (value === written) return false;
    current.written = value;
    write(value);
    return true;
  }
  function finish(isWanted = true): void {
    if (!cellNow.current) return;
    keep(isWanted);
    open(null);
  }
  /** Saves what was chosen with the pointer, for which nobody presses Enter. */
  function settle(): void {
    finish();
    move(placeNow.current, true);
  }
  /** Opens the cell at once, because a phone shows its keyboard only for a field that gets the focus within the tap itself. */
  function edit({ isEmpty = false, byPointer = false, asText = false }): void {
    const { row, column } = active;
    const kind = columns[column];
    if (isReadOnly || !sheet || !kind || row < 0) return;
    const was = rawOf(sheet, active);
    const as = asText ? "text" : fieldFor(kind, was, values[row]?.[column] ?? { kind: "empty" });
    flushSync(() => open({ as, was, written: was, draft: null, isEmpty, byPointer }));
  }

  useImperativeHandle(handle, () => ({
    text: () => now.current,
    apply(changes) {
      if (!changes.length) return;
      const next = placeAfter(now.current, changes, placeNow.current);
      const sorted = sorting && placeAfter(now.current, changes, { sheet: placeNow.current.sheet, row: -1, column: sorting.column });
      now.current = applyChanges(now.current, changes);
      // What could be taken back no longer fits this text.
      undos.current = [];
      setCanUndo(false);
      setText(now.current);
      if (sorting) setSorting(sorted && { ...sorting, column: sorted.column });
      if (next) return move(next, false);
      const draft = cellNow.current?.draft;
      open(null);
      if (draft) showToast("error", words.rowGone, { label: strings.items.edit.copyText, run: () => void copyText(draft) });
    },
    reveal(line) {
      finish();
      setSorting(null);
      move({ ...rowOfLine(now.current, line), column: 0 }, true);
    },
    focus: () => move(placeNow.current, true),
  }));

  useLayoutEffect(() => {
    placeNow.current = { sheet: index, ...active };
    const target = grid?.querySelector<HTMLElement>('.sheet-target[tabindex="0"]');
    const focused = document.activeElement;
    // A row that moved must not leave the focus on the one that took its place.
    const isAstray = focused !== target && focused?.classList.contains("sheet-target") && grid?.contains(focused);
    if (target && !cell && (wantsFocus.current || isAstray)) {
      target.focus({ preventScroll: true });
      (target.closest(".sheet-cell") ?? target).scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    wantsFocus.current = false;
  });

  // What stands in an open cell is not lost with the page or the panel.
  const latest = useRef({ keep, finish, settle });
  useLayoutEffect(() => { latest.current = { keep, finish, settle }; });
  useLayoutEffect(() => () => void latest.current.keep(), []);
  // They stay the same, so that only rows that changed are drawn again.
  const onType = useCallback((draft: string | null): void => { if (cellNow.current) cellNow.current.draft = draft; }, []);
  const onLeave = useCallback((): void => latest.current.finish(), []);
  const onChoose = useCallback((): void => latest.current.settle(), []);
  const isOpen = cell !== null;
  useEffect(() => {
    if (!isOpen) return;
    const hidden = (): void => { if (document.visibilityState === "hidden") latest.current.keep(); };
    const leaving = (event: BeforeUnloadEvent): void => { if (latest.current.keep()) event.preventDefault(); };
    document.addEventListener("visibilitychange", hidden);
    addEventListener("beforeunload", leaving);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      removeEventListener("beforeunload", leaving);
    };
  }, [isOpen]);

  const view = useRowsInView(grid, order.length);

  const isTickAt = (cellAt: Place): boolean => sheet !== undefined && isTick(columns[cellAt.column], rawOf(sheet, cellAt), values[cellAt.row]?.[cellAt.column]);
  function onKeyDown(event: KeyboardEvent): void {
    const { key, shiftKey, ctrlKey, metaKey, altKey, nativeEvent: { isComposing } } = event;
    const taken = stepFor({ key, shiftKey, ctrlKey, metaKey, altKey, isComposing }, at, { rows: order.length, columns: columns.length, page: view.page }, { isEditing: cell !== null, kind: isTickAt(active) ? "yes/no" : "text", isReadOnly });
    if (!taken) return;
    // The key goes into the cell that opens.
    if (taken.do === "type") return edit({ isEmpty: true, asText: key === "=" });
    event.preventDefault();
    // Escape closes the cell and not the panel around it.
    event.stopPropagation();
    if (taken.do === "edit") return edit({});
    if (taken.do === "undo") return undo();
    if (taken.do === "clear") {
      if (sheet && rawOf(sheet, active) !== "") write("");
      return;
    }
    finish(taken.do !== "leave");
    moveTo(taken.do === "leave" ? active : { row: taken.to.row < 0 ? -1 : (order[taken.to.row] ?? -1), column: taken.to.column });
  }
  const placeUnder = (target: EventTarget): Place | null => {
    const found = (target as Element).closest<HTMLElement>("[data-column]");
    return found ? { row: Number(found.dataset["row"]), column: Number(found.dataset["column"]) } : null;
  };
  function onMouseDown(event: MouseEvent): void {
    const under = placeUnder(event.target);
    if (!under || event.button !== 0 || (event.target as Element).closest(".sheet-field")) return;
    pressed.current = (event.target as Element).closest(".sheet-cell") === (document.activeElement?.closest(".sheet-cell") ?? null);
    finish();
    moveTo(under);
  }

  const sort = (column: number): void => { finish(); setSorting(sorting?.column !== column ? { column, down: false } : sorting.down ? null : { column, down: true }); };
  const addRow = (row: number): void => {
    finish();
    change(insertRow(now.current, { sheet: index, row }));
    moveTo({ row, column: active.row < 0 ? 0 : active.column });
  };
  const isFull = rows >= mostRows ? words.mostRows(mostRows) : null;
  const isWide = columns.length >= mostColumns ? words.mostColumns(mostColumns) : null;
  const columnName = (column: number): string => columns[column]?.name || letters(column);
  const isUnreadable = columns.length === 0;
  const asText = onEditAsText && <Button small onClick={onEditAsText}>{strings.items.menu.asText}</Button>;
  return (
    <div className="sheet">
      {readOnly && <Notice tone="warn"><span role="status">{readOnly}</span></Notice>}
      {isUnreadable ? <Notice tone="error" action={asText}>{words.unreadable}</Notice>
        : problems.length > 0 && <Notice tone="warn" action={asText}>{problems.slice(0, 3).map((problem) => <p key={problem}>{problem}</p>)}</Notice>}
      <div className="sheet-bar">
        {!isReadOnly && !isUnreadable && (
          <>
            <Popover menu label={words.row(active.row + 2)} button={{ look: "quiet", small: true, children: <>{words.row(active.row + 2)}<Icon name="chevronDown" size={14} /></> }}>
              {(close) => (
                <>
                  {active.row >= 0 && <MenuItem icon="up" blocked={isFull} onSelect={() => { close(); addRow(active.row); }}>{words.rowAbove}</MenuItem>}
                  <MenuItem icon="down" blocked={isFull} onSelect={() => { close(); addRow(active.row + 1); }}>{words.rowBelow}</MenuItem>
                  {active.row >= 0 && <MenuItem icon="close" danger onSelect={() => { close(); finish(); change(removeRow(now.current, { sheet: index, row: active.row })); moveTo({ row: Math.min(active.row, rows - 2), column: active.column }); }}>{words.removeRow(active.row + 2)}</MenuItem>}
                </>
              )}
            </Popover>
            <Popover menu label={words.column(letters(active.column))} button={{ look: "quiet", small: true, children: <>{words.column(letters(active.column))}<Icon name="chevronDown" size={14} /></> }}>
              {(close) => (
                <>
                  <MenuItem icon="chevronLeft" blocked={isWide} onSelect={() => { close(); setNewColumn(active.column); }}>{words.columnBefore}</MenuItem>
                  <MenuItem icon="chevronRight" blocked={isWide} onSelect={() => { close(); setNewColumn(active.column + 1); }}>{words.columnAfter}</MenuItem>
                  <MenuItem icon="close" danger blocked={columns.length < 2 ? words.lastColumn : null} onSelect={() => { close(); finish(); setSorting(null); change(removeColumn(now.current, { sheet: index, column: active.column })); moveTo({ row: active.row, column: Math.min(active.column, columns.length - 2) }); }}>{words.removeColumn(columnName(active.column))}</MenuItem>
                </>
              )}
            </Popover>
            <IconButton small icon="rewind" label={words.undo} blocked={canUndo ? null : words.nothingToUndo} onClick={() => { finish(); undo(); }} />
          </>
        )}
        {aside}
      </div>
      <p className="sheet-sorted" role="status" hidden={!sorting}>{sorting && <>{words.sorted(columnName(sorting.column))}<Button small look="quiet" onClick={() => setSorting(null)}>{words.unsorted}</Button></>}</p>
      {isUnreadable ? <pre className="item-source" tabIndex={0} aria-label={label}>{text}</pre> : (
        <div
          ref={setGrid} className="sheet-scroll" role="grid" aria-label={label} aria-rowcount={order.length + 1} aria-colcount={columns.length} aria-readonly={isReadOnly || undefined} style={widths}
          onKeyDown={onKeyDown} onMouseDown={onMouseDown} onScroll={view.onScroll}
          onClick={(event) => { if (pressed.current && !cell && !(event.target as Element).closest(".sheet-tick, .sheet-name")) edit({ byPointer: true }); }}
          onChange={({ target }) => {
            const under = target instanceof HTMLInputElement && target.type === "checkbox" && !isReadOnly ? placeUnder(target) : null;
            if (!under) return;
            moveTo(under);
            write((target as HTMLInputElement).checked ? "yes" : "no");
          }}
          onCopy={(event) => {
            if (cell || active.row < 0 || !document.getSelection()?.isCollapsed) return;
            event.preventDefault();
            event.clipboardData.setData("text/plain", valueText(values[active.row]?.[active.column] ?? { kind: "empty" }));
          }}
        >
          <div className="sheet-head" role="rowgroup">
            <div className="sheet-row" role="row" aria-rowindex={1}>
              <span className="sheet-number" aria-hidden="true">1</span>
              {columns.map(({ name }, column) => {
                const isSorted = sorting?.column === column;
                return (
                  <div key={column} className="sheet-cell sheet-name" role="columnheader" aria-colindex={column + 1} aria-sort={isSorted ? (sorting.down ? "descending" : "ascending") : undefined} data-row={-1} data-column={column}>
                    <button type="button" className="sheet-target" tabIndex={at.row < 0 && at.column === column ? 0 : -1} title={words.sortHint(name || letters(column))} onClick={() => sort(column)}>
                      <span>{name || letters(column)}</span>{isSorted && <Icon name={sorting.down ? "down" : "up"} size={14} />}<small aria-hidden="true">{letters(column)}</small>
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
          <div className="sheet-body" role="rowgroup" style={{ height: `calc(${order.length} * var(--sheet-row))` }}>
            {view.rows(at.row).map((position) => {
              const row = order[position]!;
              const isActive = position === at.row;
              return (
                <GridRow
                  key={row} row={row} position={position} columns={columns} cells={sheet?.rows[row] ?? []} values={values[row] ?? []} isReadOnly={isReadOnly} active={isActive ? at.column : null} cell={isActive ? cell : null}
                  onType={onType} onLeave={onLeave} onChoose={onChoose}
                />
              );
            })}
          </div>
        </div>
      )}
      {(!isReadOnly || sheets.length > 1) && (
        <div className="sheet-foot">
          {!isReadOnly && !isUnreadable && <Button small look="quiet" icon="plus" blocked={isFull} onClick={() => addRow(rows)}>{words.addRow}</Button>}
          {sheets.length > 1 && (
            <div className="sheet-tabs" role="group" aria-label={words.sheets}>
              {sheets.map(({ name }, other) => <Button key={other} small look="quiet" aria-pressed={other === index} onClick={() => { finish(); setSorting(null); grid?.scrollTo(0, 0); move({ sheet: other, row: 0, column: 0 }, false); }}>{name}</Button>)}
            </div>
          )}
        </div>
      )}
      {newColumn !== null && (
        <ColumnDialog onClose={() => setNewColumn(null)} onAdd={(heading) => {
          setNewColumn(null);
          setSorting(null);
          change(insertColumn(now.current, { sheet: index, column: newColumn }, heading));
          moveTo({ row: active.row, column: newColumn });
        }} />
      )}
    </div>
  );
}

function ColumnDialog({ onAdd, onClose }: { onAdd: (heading: string) => void; onClose: () => void }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<Column["kind"]>("text");
  const [choices, setChoices] = useState("");
  const missing = !name.trim() || (kind === "choice" && !choices.replaceAll(",", "").trim());
  return (
    <Dialog title={words.newColumn} onClose={onClose}>
      <form onSubmit={(event) => { event.preventDefault(); if (!missing) onAdd(headingOf(name, kind, choices)); }}>
        <TextField label={words.name} value={name} onChange={setName} maxLength={200} autoFocus />
        <SelectField label={words.kind} value={kind} onChange={(chosen) => setKind(chosen as Column["kind"])}>
          {kinds.map((each) => <option key={each} value={each}>{words.kinds[each]}</option>)}
        </SelectField>
        {kind === "choice" && <TextField label={words.choices} help={words.choicesHelp} value={choices} onChange={setChoices} maxLength={2000} />}
        <div className="dialog-actions">
          <Button onClick={onClose}>{strings.cancel}</Button>
          <Button type="submit" look="primary" blocked={missing ? strings.passwords.required : null}>{words.add}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Which rows are drawn: those in view, some around them, and the one with the focus, which would otherwise be lost by scrolling. */
function useRowsInView(grid: HTMLElement | null, count: number) {
  const [size, setSize] = useState({ height: 600, row: 32 });
  const [first, setFirst] = useState(0);
  useLayoutEffect(() => {
    if (!grid) return undefined;
    const observer = new ResizeObserver(() => {
      const row = grid.querySelector(".sheet-row")?.getBoundingClientRect().height;
      if (row) setSize({ height: grid.clientHeight, row });
    });
    observer.observe(grid);
    return () => observer.disconnect();
  }, [grid]);
  const inView = Math.ceil(size.height / size.row);
  return {
    page: Math.max(1, inView - 3),
    onScroll: (): void => { if (grid) setFirst(Math.floor(grid.scrollTop / size.row / step) * step); },
    rows(focused: number): number[] {
      const from = Math.max(0, Math.min(first, count - inView) - spare);
      const to = Math.min(count, first + inView + step + spare);
      const drawn = Array.from({ length: Math.max(0, to - from) }, (_unused, at) => from + at);
      if (focused >= 0 && focused < from) drawn.unshift(focused);
      if (focused >= to && focused < count) drawn.push(focused);
      return drawn;
    },
  };
}
