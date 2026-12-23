import { type Column, evaluate, parseSheet, type Value } from "@newharness/documents";
import type { ExportInput } from "./run-export.ts";

export type ReadSheet = { name: string; columns: Column[]; /** What is written in the cells. */ rows: string[][]; values: Value[][] };

export const isFormula = (cell: string): boolean => cell.startsWith("=");
export const counted = (count: number, one: string, several: string): string[] => (count === 0 ? [] : [count === 1 ? `1 ${one}` : `${count.toLocaleString("en-US")} ${several}`]);

/** The sheets of an item. Each is calculated when it is asked for, so that not all results are held at once. `lost` names what is past the limits. */
export function readSheets({ content, today }: ExportInput): { names: string[]; sheets: Iterable<ReadSheet>; lost: string[] } {
  const { sheets, problems } = parseSheet(content);
  function* calculated(): Generator<ReadSheet> { for (const sheet of sheets) yield { ...sheet, values: evaluate(sheet, { today }) }; }
  return { names: sheets.map(({ name }) => name), sheets: calculated(), lost: problems.filter((problem) => /(?:^|": )Only the first [\d,]+ (?:rows|columns|sheets) are read\.$/.test(problem)) };
}

/** Names that differ, also for programs that take capital and small letters for the same. `written` makes a name with an addition such as " (2)". */
export function distinct(names: string[], written: (name: string, addition: string) => string, taken: string[] = []): string[] {
  const used = new Set(taken.map((name) => name.toLowerCase()));
  return names.map((name) => {
    let free = written(name, "");
    for (let next = 2; used.has(free.toLowerCase()); next++) free = written(name, ` (${next})`);
    used.add(free.toLowerCase());
    return free;
  });
}
