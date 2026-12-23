import { type Column, type Value, valueText } from "@newharness/documents";
import { memo, useLayoutEffect, useRef } from "react";
import { strings } from "../strings.ts";
import type { FieldKind } from "./grid-text.ts";

const words = strings.items.grid;
/** As much of a long cell as can be seen anyway. */
const mostShown = 300;

/** The cell that is being written in. `was` is what Escape brings back, `draft` is null until something is typed, and `written` is what the text holds by now. */
export type OpenCell = { as: FieldKind; was: string; written: string; draft: string | null; isEmpty: boolean; byPointer: boolean };
type Events = { onType: (draft: string | null) => void; onLeave: () => void; onChoose: () => void };

/** Whether a cell is shown as a tick. */
export const isTick = (column: Column | undefined, cell: string, value: Value | undefined): boolean => column?.kind === "yes/no" && value?.kind === "yes-no" && !cell.startsWith("=");

/** One row. `row` is its place in the text and `position` the one on the screen; `active` is the column with the focus, and `cell` what is written in there. */
export const GridRow = memo(function GridRow({ row, position, columns, cells, values, active, cell, isReadOnly, ...events }: {
  row: number; position: number; columns: Column[]; cells: string[]; values: Value[]; active: number | null; cell: OpenCell | null; isReadOnly: boolean;
} & Events) {
  return (
    <div className={cell ? "sheet-row sheet-row-open" : "sheet-row"} role="row" aria-rowindex={position + 2} style={{ top: `calc(${position} * var(--sheet-row))` }}>
      <span className="sheet-number" aria-hidden="true">{row + 2}</span>
      {columns.map((column, index) => {
        const raw = cells[index] ?? "";
        const value = values[index] ?? { kind: "empty" };
        const isActive = index === active;
        const place = { role: "gridcell", "aria-colindex": index + 1, "data-row": row, "data-column": index };
        const label = words.cell(column.name, row + 2);
        if (isActive && cell) return <div key={index} {...place} className="sheet-cell"><CellField cell={cell} column={column} label={label} {...events} /></div>;
        const tabIndex = isActive ? 0 : -1;
        if (isTick(column, raw, value)) {
          return (
            <div key={index} {...place} className="sheet-cell">
              <label className="sheet-tick"><input type="checkbox" className="sheet-target" tabIndex={tabIndex} aria-label={label} checked={value.kind === "yes-no" && value.yes} aria-disabled={isReadOnly || undefined} readOnly /></label>
            </div>
          );
        }
        const text = valueText(value);
        const look = value.kind === "error" ? " sheet-error" : value.kind === "number" ? " sheet-amount" : "";
        const hint = raw.startsWith("=") || raw.length > 20 ? raw.slice(0, 1_000) : undefined;
        return <div key={index} {...place} className={`sheet-cell sheet-target${look}`} tabIndex={tabIndex} title={hint}>{text.length > mostShown ? `${text.slice(0, mostShown)}…` : text}</div>;
      })}
    </div>
  );
});

function CellField({ cell: { as, was, draft, isEmpty, byPointer }, column: { choices }, label, onType, onLeave, onChoose }: { cell: OpenCell; column: Column; label: string } & Events) {
  const place = useRef<HTMLDivElement>(null);
  const isByPointer = useRef(byPointer);
  useLayoutEffect(() => {
    const field = place.current?.firstElementChild;
    if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement || field instanceof HTMLSelectElement)) return;
    field.focus({ preventScroll: true });
    if (field instanceof HTMLTextAreaElement) field.setSelectionRange(field.value.length, field.value.length);
    else if (field instanceof HTMLInputElement && field.type === "text") field.select();
    // One tap less. Not every browser has it, and some refuse.
    else if (isByPointer.current) try { field.showPicker(); } catch { /* The field opens it when it is pressed itself. */ }
  }, []);
  const start = draft ?? (isEmpty && (as === "text" || as === "number") ? "" : was);
  const shared = {
    className: "sheet-field", "aria-label": label,
    // A window that loses the focus gives it back to the same field.
    onBlur: ({ currentTarget }: { currentTarget: Element }) => { if (document.activeElement !== currentTarget) onLeave(); },
  };
  return (
    <div ref={place} className="sheet-place">
      {as === "choice" ? (
        <select {...shared} defaultValue={start} onKeyDown={() => { isByPointer.current = false; }} onPointerDown={() => { isByPointer.current = true; }} onChange={({ target }) => { onType(target.value); if (isByPointer.current) onChoose(); }}>
          {[...new Set(["", ...choices, was])].map((choice) => <option key={choice} value={choice}>{choice}</option>)}
        </select>
      ) : as === "date" ? <input {...shared} type="date" defaultValue={start.trim()} max="9999-12-31" onChange={({ target }) => onType(target.validity.badInput ? null : target.value)} />
        // The browser's own field for numbers shows neither a formula nor what is no number, and would lose both. Phones have no minus on their keyboard for numbers.
        : as === "number" ? <input {...shared} type="text" inputMode={/^[-=]/.test(start) ? "text" : "decimal"} autoComplete="off" defaultValue={start} onChange={({ target }) => onType(target.value)} />
          : <textarea {...shared} rows={1} defaultValue={start} onChange={({ target }) => onType(target.value)} />}
    </div>
  );
}
