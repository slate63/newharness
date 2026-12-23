import type { Cell, Paragraph, Part, Run } from "./presentation-text.ts";

/** Everything here is in points, 72 to an inch. */
export type Box = { x: number; y: number; w: number; h: number };
/** `widths` and `heights` are those of the columns and rows of a table. */
export type Placed = { part: Part; box: Box; widths: number[]; heights: number[] };

export const slideSize = { w: 960, h: 540 };
export const titleBox: Box = { x: 50, y: 28, w: 860, h: 80 };
export const bodyBox: Box = { x: 50, y: 118, w: 860, h: 376 };
export const columnBoxes: [Box, Box] = [{ ...bodyBox, w: 418 }, { ...bodyBox, x: 492, w: 418 }];
export const firstTitleBox: Box = { x: 90, y: 140, w: 780, h: 140 };
export const subtitleBox: Box = { x: 90, y: 292, w: 780, h: 130 };

/** The first of each is what the layouts have. */
export const sizes = { body: [24, 22, 20, 18, 16, 14], title: [32, 28, 24, 20, 18, 16, 14], firstTitle: [44, 40, 36, 32, 28, 24, 20, 18, 16, 14], subtitle: [24] } as const;
const smallest = 14;
/** One step from the left, for a bullet and what stands behind it. */
export const step = 27;
export const spaceBefore = 6;
const lineHeight = 1.2, inset = { x: 7.2, y: 3.6 }, gap = 8, leastPicture = 130;

/** The size of a paragraph where the text of its slide has `size`. */
export const sizeOf = (size: number, level: number): number => Math.max(smallest, size - 2 * Math.min(level, 2));
export const tableSize = (size: number): number => Math.min(size, 18);

/** About how wide a sign is in Arial, for a size of 1. No font is at hand here, so it is rather too wide than too narrow. */
function widthOf(sign: string, { fixed, bold }: Run): number {
  const code = sign.codePointAt(0) ?? 0;
  if (code >= 0x1100 && (code < 0x1200 || code >= 0x2e80)) return 1;
  if (fixed) return 0.6;
  const width = /[ijl.,:;'|!/\\ftI ]/.test(sign) ? 0.28 : /[r()[\]"*-]/.test(sign) ? 0.38 : /[ckszvxyJ]/.test(sign) ? 0.5 : /[mwMW@%]/.test(sign) ? 0.92 : /\p{Lu}/u.test(sign) ? 0.71 : 0.56;
  return bold ? width * 1.08 : width;
}

/** How many lines a text takes, and how wide its longest line would be without an end. */
function linesOf(runs: Run[], room: number, size: number): { lines: number; longest: number } {
  let lines = 1, used = 0, word = 0, line = 0, longest = 0;
  for (const run of runs) {
    for (const sign of run.text) {
      if (sign === "\n") {
        lines++;
        used = word = line = 0;
        continue;
      }
      const width = widthOf(sign, run) * size;
      used += width;
      line += width;
      longest = Math.max(longest, line);
      if (sign === " ") {
        word = 0;
        continue;
      }
      word += width;
      if (used <= room) continue;
      lines++;
      // A word that is longer than a line is cut.
      if (word > room) word = width;
      used = word;
    }
  }
  return { lines, longest };
}

export function textHeight(paragraphs: Paragraph[], width: number, size: number): number {
  return paragraphs.reduce((sum, { runs, level, indent }) => {
    const own = sizeOf(size, level);
    return sum + linesOf(runs, Math.max(width - 2 * inset.x - indent * step, 40), own).lines * own * lineHeight + spaceBefore;
  }, 2 * inset.y);
}

/** Columns share the width by what stands in them. */
function measureTable(rows: Cell[][], width: number, size: number): { widths: number[]; heights: number[] } {
  const wanted = (rows[0] ?? []).map((_, column) => {
    const longest = rows.reduce((most, cells) => Math.max(most, linesOf(cells[column]?.runs ?? [], Number.POSITIVE_INFINITY, size).longest), 0);
    return Math.min(Math.max(longest + 2 * inset.x, 50), 450);
  });
  const all = wanted.reduce((sum, each) => sum + each, 0);
  const widths = wanted.map((each) => (each / all) * width);
  const heights = rows.map((cells) => {
    const lines = cells.reduce((most, { runs }, column) => Math.max(most, linesOf(runs, Math.max((widths[column] ?? 0) - 2 * inset.x, 10), size).lines), 1);
    return lines * size * lineHeight + 2 * inset.y;
  });
  return { widths, heights };
}

export type Fitted = { placed: Placed[]; height: number; fits: boolean };

/** Puts parts below each other. Pictures get what the others leave. A text that is alone gets all of the area when it may `fill` it. */
export function stack(parts: Part[], area: Box, size: number, fill = true): Fitted {
  const measured = parts.map((part) => {
    if (part.kind === "text") return { part, widths: [], heights: [], height: textHeight(part.paragraphs, area.w, size) };
    if (part.kind === "picture") return { part, widths: [], heights: [], height: 0 };
    const table = measureTable(part.rows, area.w, tableSize(size));
    return { part, ...table, height: table.heights.reduce((sum, each) => sum + each, 0) };
  });
  const pictures = parts.filter(({ kind }) => kind === "picture").length;
  const others = measured.reduce((sum, { height }) => sum + height, gap * Math.max(parts.length - 1, 0));
  const share = pictures ? Math.max((area.h - others) / pictures, leastPicture) : 0;
  let y = area.y;
  const placed = measured.map(({ part, widths, heights, height }): Placed => {
    let box: Box = { ...area, y, h: height };
    if (part.kind === "picture") {
      // One of its points takes three quarters of a point at most, so a small one is not blown up.
      const scale = Math.min(area.w / part.width, share / part.height, 0.75);
      const w = Math.max(part.width * scale, 1), h = Math.max(part.height * scale, 1);
      box = { x: area.x + (area.w - w) / 2, y, w, h };
    } else if (fill && parts.length === 1 && part.kind === "text") box = area;
    y += box.h + gap;
    return { part, box, widths, heights };
  });
  return { placed, height: Math.max(y - gap - area.y, 0), fits: others + pictures * share <= area.h + 0.5 };
}

/** The largest size at which everything has room, or the smallest. */
export function fit<T extends { fits: boolean }>(choices: readonly [number, ...number[]], at: (size: number) => T): T & { size: number } {
  let size = choices[0], tried = at(size);
  for (const next of choices.slice(1)) {
    if (tried.fits) break;
    size = next;
    tried = at(size);
  }
  return { ...tried, size };
}
